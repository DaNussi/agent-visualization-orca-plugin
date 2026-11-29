// Wires the scene to Orca: live tool calls from the worker, agent status, workspace focus,
// Gource-style replay of the recorded history, and a demo feed.
import { Scene } from './scene.js'
import { TOOL_KINDS, registerIntegrations, resourceLevels } from './palette.js'
import { runLabel } from './render.js'
import { DemoFeed } from './demo.js'
import { setupGuide } from './guide.js'
import { Settings, setupSettingsMenu } from './settings.js'

const inOrca = typeof window.orca !== 'undefined'
const $ = (id) => document.getElementById(id)
const canvas = $('c')
const ctx = canvas.getContext('2d')

const scene = new Scene()
// The plugin's options (Orca's Settings and the ⚙ menu); read before anything is drawn.
const settings = new Settings(window.orca?.settings)
const settingsReady = settings.load().then(() => {
  scene.effects = settings.get('effects')
  scene.folderSize = settings.get('folderSize')
})
const state = {
  mode: 'live', // live | replay | demo
  scope: 'all', // all | focused | project:<name> | worktree:<project › worktree>
  focus: null, // { workspaceId, terminals: Set, name, ws, root }
  workspaces: [],
  projects: new Map(), // project name -> its worktree names seen, for the scope menu
  history: [],
  byId: new Map(), // activity id -> activity
  rev: 0, // activity.since cursor
  meta: new Map(), // terminalId -> { title, state }
  sessions: new Map(), // sessionId -> { title, running }
  skeleton: new Map(), // root -> file list
  replay: { events: [], idx: 0, t0: 0, t1: 0, now: 0, playing: true, speed: 16 }
}

const demo = new DemoFeed({
  onStart: (a) => state.mode === 'demo' && show(a),
  onEnd: (e) => state.mode === 'demo' && scene.end(e.id, e.t),
  onStatus: (id, st, title) => {
    const m = state.meta.get(id) ?? {}
    state.meta.set(id, { title: title ?? m.title, state: st })
    if (state.mode === 'demo') scene.setAgentState(id, st, title && cleanTitle(title))
  }
})

// ---------- helpers ----------

const isAbs = (p) => p.startsWith('/') || /^[A-Za-z]:\//.test(p)

function cleanTitle(title) {
  if (!title) return ''
  return title.replace(/^[^\p{L}\p{N}]+/u, '').trim()
}

function agentKey(a) {
  const base = a.terminalId ?? a.sessionId
  if (base) return a.subagent ? `${base}/${a.subagent}` : base
  return `${a.agent}:${a.workspaceId ?? a.ws}`
}

/** The agent that started a subagent (its terminal or session), else null. */
function parentKey(a) {
  return a.subagent ? (a.terminalId ?? a.sessionId ?? null) : null
}

const GENERIC_TITLE = /^(claude( code)?|codex|gemini|opencode|aider|cursor|amp|agent|bash|zsh|sh|pwsh|powershell|cmd|terminal|shell)( \d+)?$/i
const ordinals = new Map() // agent key -> "Claude 2" style fallback names

/** A readable name: the terminal's title or task, the session's title, else "<Kind> <n>". */
function agentName(a) {
  const kind = a.agent ? a.agent[0].toUpperCase() + a.agent.slice(1) : 'Agent'
  const title = cleanTitle(state.meta.get(a.terminalId)?.title)
  if (title && !GENERIC_TITLE.test(title)) return a.subagent ? `${title} ↳ subagent` : title
  const session = cleanTitle(state.sessions.get(a.sessionId)?.title)
  if (session && !GENERIC_TITLE.test(session)) {
    const short = session.length > 48 ? session.slice(0, 47) + '…' : session
    return a.subagent ? `${short} ↳ subagent` : short
  }
  const key = agentKey(a)
  if (!ordinals.has(key)) {
    const n = [...ordinals.values()].filter((v) => v.startsWith(kind + ' ')).length + 1
    ordinals.set(key, `${kind} ${n}`)
  }
  return ordinals.get(key)
}

/** The workspace an agent works in, as "project › workspace" when Orca knows the project. */
function agentWorkspace(a) {
  if (a.ws) return a.ws
  const w = state.workspaces.find((x) => x.id === a.workspaceId)
  return w?.name ?? ''
}

// Workspaces are named "project › worktree" by the worker; one without " › " is a project of
// its own (a plain folder, or a repo's main checkout, whose worktree is named like the project).
const SEP = ' › '
const projectOf = (ws) => (ws.includes(SEP) ? ws.slice(0, ws.indexOf(SEP)) : ws) || 'other'
const worktreeOf = (ws) => (ws.includes(SEP) ? ws.slice(ws.indexOf(SEP) + SEP.length) : ws) || 'other'

/** The project (and worktree, when one is picked) the scope menu narrows the view to, else null. */
function scopeTarget(scope = state.scope) {
  if (scope.startsWith('project:')) return { project: scope.slice(8) }
  if (scope.startsWith('worktree:')) {
    const ws = scope.slice(9)
    return { project: projectOf(ws), worktree: worktreeOf(ws), ws }
  }
  return null
}

function belongs(a) {
  if (state.mode === 'demo') return true
  const target = scopeTarget()
  if (target) return target.ws ? agentWorkspace(a) === target.ws : projectOf(agentWorkspace(a)) === target.project
  if (state.scope === 'all' || !state.focus) return true
  const f = state.focus
  if (f.workspaceId && a.workspaceId === f.workspaceId) return true
  if (a.terminalId && f.terminals.has(a.terminalId)) return true
  return !!(f.root && a.root && a.root.toLowerCase() === f.root.toLowerCase())
}

/** A project's top-level key. A '/' in its name must not become a folder level: use a look-alike. */
const projectKey = (project) => project.replaceAll('/', '∕')

/**
 * Scene keys: the project, then the path relative to the worktree, so the worktrees of a project
 * share one graph and the same file in two worktrees is one node.
 */
function keysFor(a) {
  const prefix = projectKey(projectOf(agentWorkspace(a)))
  const keys = []
  for (const raw of a.files) {
    let rel = raw
    if (isAbs(rel) || rel.startsWith('../')) {
      const parts = rel.split('/').filter((p) => p && p !== '..')
      rel = `‹outside›/${parts.slice(-2).join('/')}`
    }
    keys.push(rel === '.' || rel === '' ? prefix : `${prefix}/${rel}`)
  }
  // Things outside the repo (cluster objects): their keys already name their own island.
  for (const r of shownResources(a)) keys.push(r.key)
  return keys
}

/** A call's resources the options let through (Kubernetes on, its cluster not hidden). */
function shownResources(a) {
  return a.resources?.length ? a.resources.filter((r) => settings.shows(r.key)) : []
}

/** The call as the scene takes it: one op per target, files first, then resources. */
function withResourceOps(a) {
  const resources = shownResources(a)
  if (!resources.length) return a
  return { ...a, ops: [...a.files.map((_, i) => a.ops?.[i] ?? a.op), ...resources.map((r) => r.op)] }
}

/** The Kubernetes clusters calls touched, with how many calls each: for the ⚙ menu. */
const demoClusters = new Map()
function clusterName(key) {
  const slash = key.indexOf('/')
  return key.slice(4, slash < 0 ? undefined : slash)
}
function noteClusters(a, counts) {
  const names = new Set((a.resources ?? []).filter((r) => r.key.startsWith('k8s:')).map((r) => clusterName(r.key)))
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
}
function clusterCounts() {
  if (state.mode === 'demo') return [...demoClusters]
  const counts = new Map()
  for (const a of state.history) noteClusters(a, counts)
  return [...counts]
}

// Where each agent's conversation lives, for "open chat": its terminal, session and workspace.
const chatRefs = new Map() // agent key -> { terminalId?, sessionId?, workspaceId? }
function rememberChat(a) {
  const ref = chatRefs.get(agentKey(a)) ?? {}
  if (a.terminalId) ref.terminalId = a.terminalId
  if (a.sessionId) ref.sessionId = a.sessionId
  if (a.workspaceId) ref.workspaceId = a.workspaceId
  chatRefs.set(agentKey(a), ref)
}

function show(a, instant = false) {
  if (state.mode === 'demo' && !instant) noteClusters(a, demoClusters)
  if (!belongs(a)) return
  rememberChat(a)
  skeletonForNewProject(a)
  const ws = agentWorkspace(a)
  scene.apply(withResourceOps(a), {
    agentKey: agentKey(a),
    agentInfo: { name: agentName(a), ws, worktree: worktreeOf(ws), parent: parentKey(a) },
    targets: keysFor(a),
    instant
  })
  const st = state.meta.get(a.terminalId)?.state
  if (st) scene.setAgentState(agentKey(a), st)
}

async function request(name, input) {
  try {
    return await window.orca.plugin.request(name, input ?? {})
  } catch (error) {
    console.warn(`[agent-swarm] ${name} failed: ${error?.code ?? ''} ${error?.message ?? error}`)
    return null
  }
}

async function skeletonFor(root) {
  if (!root || !inOrca) return []
  if (!state.skeleton.has(root)) {
    const res = await request('tree.get', { root })
    state.skeleton.set(root, res?.files ?? [])
  }
  return state.skeleton.get(root)
}

// ---------- building the scene for each mode ----------

const SKELETON_PER_PROJECT = 2500
const SKELETON_TOTAL = 10_000
/** Skeleton files drawn in this build, per project key (a project is in it once its fetch started). */
const skeletonDrawn = new Map()

/** A project's main checkout (or else its first worktree), as [[root, ws]], or [] when unknown. */
function mainRoot(project) {
  const ws = state.workspaces.filter((w) => w.path && projectOf(w.name) === project)
  const main = ws.find((w) => w.name === project) ?? ws.find((w) => /^(main|master)$/.test(worktreeOf(w.name))) ?? ws[0]
  return main ? [[main.path, main.name]] : []
}

/** Fetch the repositories in parallel and add their files, within the caps. False once a newer build started. */
async function drawSkeleton(roots, seq) {
  for (const [, ws] of roots) {
    const prefix = projectKey(projectOf(ws || 'other'))
    if (!skeletonDrawn.has(prefix)) skeletonDrawn.set(prefix, 0)
  }
  const lists = await Promise.all(roots.map(([root]) => skeletonFor(root).catch(() => [])))
  if (seq !== buildSeq) return false
  let total = [...skeletonDrawn.values()].reduce((n, v) => n + v, 0)
  const keys = []
  roots.forEach(([, ws], i) => {
    const prefix = projectKey(projectOf(ws || 'other'))
    let n = skeletonDrawn.get(prefix) ?? 0
    for (const f of lists[i]) {
      if (n >= SKELETON_PER_PROJECT || total >= SKELETON_TOTAL) break
      keys.push(`${prefix}/${f}`)
      n++
      total++
    }
    skeletonDrawn.set(prefix, n)
  })
  scene.addSkeleton(keys)
  return true
}

/** With "Everywhere", a project an agent just started on gets its repository too. */
function skeletonForNewProject(a) {
  if (state.mode === 'demo' || settings.get('untouchedFiles') !== 'all' || scopeTarget() || state.scope === 'focused') return
  const project = projectOf(agentWorkspace(a))
  if (skeletonDrawn.has(projectKey(project))) return
  const roots = mainRoot(project)
  if (roots.length) void drawSkeleton(roots, buildSeq)
}

let buildSeq = 0

async function rebuild() {
  const seq = ++buildSeq
  scene.reset()
  ordinals.clear()
  scene.now = Date.now()
  if (state.mode === 'demo') {
    registerIntegrations(demo.integrations)
    if (settings.get('untouchedFiles') !== 'off') for (const [project, files] of demo.projects) scene.addSkeleton(files.map((f) => `${project}/${f}`))
    demo.start()
    return updateEmpty()
  }
  demo.stop()
  // The repository skeleton, dim: for a single workspace or worktree, the worktrees of one
  // project (merged by relative path, so a few worktrees cost little more than one) or, with
  // "Everywhere", every project agents worked in.
  const mode = settings.get('untouchedFiles')
  const target = scopeTarget()
  let roots = []
  if (mode === 'off') roots = []
  else if (state.scope === 'focused' && state.focus?.root) roots = [[state.focus.root, state.focus.ws]]
  else if (target)
    roots = state.workspaces
      .filter((w) => w.path && (target.ws ? w.name === target.ws : projectOf(w.name) === target.project))
      .slice(0, 4)
      .map((w) => [w.path, w.name])
  else if (mode === 'all') roots = [...new Set(state.history.filter(belongs).map((a) => projectOf(agentWorkspace(a))))].flatMap(mainRoot)
  skeletonDrawn.clear()
  if (!(await drawSkeleton(roots, seq))) return
  if (state.mode === 'live') {
    // Recent history appears already touched, so the tree reflects the last hour's work.
    const since = Date.now() - 60 * 60_000
    for (const a of state.history) if (a.t >= since) show(a, true)
  } else startReplay()
  updateEmpty()
}

function startReplay() {
  const r = state.replay
  r.events = state.history.filter(belongs).sort((a, b) => a.t - b.t)
  r.idx = 0
  if (!r.events.length) {
    r.t0 = r.t1 = r.now = Date.now()
    return
  }
  r.t0 = r.events[0].t - 600
  r.t1 = Math.max(...r.events.map((e) => e.end ?? e.t)) + 1500
  r.now = r.t0
  r.playing = true
  $('play').textContent = '❚❚'
  scene.now = r.now
}

function seekReplay(frac) {
  const r = state.replay
  if (!r.events.length) return
  const target = r.t0 + (r.t1 - r.t0) * frac
  const skeleton = [...scene.files.values()].filter((f) => f.touches === 0).map((f) => f.key)
  scene.reset()
  scene.addSkeleton(skeleton)
  scene.now = target
  r.idx = 0
  while (r.idx < r.events.length && r.events[r.idx].t <= target) {
    const e = r.events[r.idx++]
    show(e, (e.end ?? e.t + 1200) < target - 1500)
  }
  r.now = target
}

function tickReplay(dt) {
  const r = state.replay
  if (!r.events.length || !r.playing) return
  r.now += dt * 1000 * r.speed
  // Skip quiet stretches, as Gource does, so long pauses between agent turns don't drag.
  const next = r.events[r.idx]
  if (next && scene.beams.length === 0 && next.t - r.now > 1200) r.now = next.t - 400
  while (r.idx < r.events.length && r.events[r.idx].t <= r.now) show(r.events[r.idx++])
  if (r.now >= r.t1) {
    r.now = r.t1
    r.playing = false
    $('play').textContent = '▶'
  }
}

// ---------- Orca wiring ----------

async function readFocus(context) {
  if (!context) {
    state.focus = null
    return
  }
  const ws = state.workspaces.find((w) => w.id === context.workspaceId)
  let root = ws?.path ?? ''
  if (!root) {
    const terminals = new Set(context.terminals.map((t) => t.id))
    const hit = [...state.history].reverse().find((a) => a.root && (a.workspaceId === context.workspaceId || terminals.has(a.terminalId)))
    root = hit?.root ?? ''
  }
  state.focus = {
    workspaceId: context.workspaceId ?? null,
    terminals: new Set(context.terminals.map((t) => t.id)),
    name: context.displayName,
    ws: ws?.name ?? context.displayName ?? '',
    root
  }
  for (const t of context.terminals) {
    if (t.title) state.meta.set(t.id, { ...(state.meta.get(t.id) ?? {}), title: t.title })
  }
  try {
    const res = await window.orca.host.call('agents.list', {})
    for (const ag of res.agents) {
      if (!ag.terminalId) continue
      state.meta.set(ag.terminalId, { title: ag.task?.title || ag.title || state.meta.get(ag.terminalId)?.title, state: ag.state })
      scene.setAgentState(ag.terminalId, ag.state)
    }
  } catch (error) {
    console.warn('[agent-swarm] agents.list failed', error?.code ?? error)
  }
}

const LIVE_ANIMATE_MS = 20_000
const HISTORY_KEEP = 12_000

/** Add calls from the worker (new ones, or known ones that have since finished). */
function ingest(events) {
  let sort = false
  for (const e of events) {
    const known = state.byId.get(e.id)
    if (known) {
      if (e.end !== undefined && known.end === undefined) {
        known.end = e.end
        if (state.mode === 'live') scene.end(e.id, e.end)
      }
      continue
    }
    if (e.t === undefined) continue // an end for a call this panel never saw
    const last = state.history[state.history.length - 1]
    if (last && e.t < last.t) sort = true
    state.history.push(e)
    state.byId.set(e.id, e)
    noteProject(agentWorkspace(e))
    // Calls older than a few seconds (a transcript backfill) mark the tree without animating.
    if (state.mode === 'live') show(e, e.t < Date.now() - LIVE_ANIMATE_MS)
  }
  if (sort) state.history.sort((a, b) => a.t - b.t)
  if (state.history.length > HISTORY_KEEP) {
    for (const old of state.history.splice(0, state.history.length - HISTORY_KEEP)) state.byId.delete(old.id)
  }
}

function takeSessions(sessions) {
  for (const [id, s] of Object.entries(sessions ?? {})) state.sessions.set(id, s)
}

/** Agents without a terminal (chat sessions) get their state from session history + activity. */
function refreshSessionStates() {
  if (state.mode === 'demo') return
  const now = Date.now()
  for (const a of scene.agents.values()) {
    if (state.meta.has(a.key)) continue // a terminal agent: Orca reports its status
    const sessionId = a.key.split('/')[0]
    const s = state.sessions.get(sessionId)
    const recent = now - a.lastActive < 90_000
    const next = recent ? 'working' : s?.running ? 'waiting' : 'done'
    if (state.mode === 'live') scene.setAgentState(a.key, next)
    const name = s?.title && cleanTitle(s.title)
    if (name && !GENERIC_TITLE.test(name) && (!a.name || /^\w+ \d+$/.test(a.name))) {
      a.name = name.length > 48 ? name.slice(0, 47) + '…' : name
      if (a.key.includes('/')) a.name += ' ↳ subagent'
    }
  }
}

/** Fetch everything that changed since the cursor, page by page. */
async function pull() {
  for (let page = 0; page < 20; page++) {
    const res = await request('activity.since', { rev: state.rev })
    if (!res) return
    takeSessions(res.sessions)
    state.rev = res.rev
    ingest(res.events)
    if (!res.more) break
  }
  refreshSessionStates()
  updateEmpty()
}

async function connect() {
  // Before any history arrives, so resource islands get their titles and colours.
  registerIntegrations((await request('integrations.list', {}))?.integrations)
  const wss = await request('workspaces.get', {})
  state.workspaces = wss?.workspaces ?? []
  for (const w of state.workspaces) noteProject(w.name)
  let context = null
  try {
    context = await window.orca.host.call('workspace.readContext', {})
  } catch {}
  await readFocus(context)
  const live = state.mode
  state.mode = 'loading' // load the backlog without drawing it call by call
  await pull()
  state.mode = live

  // Poll: picks up transcript activity (and keeps the worker reading transcripts).
  let polling = false
  setInterval(async () => {
    if (polling) return
    polling = true
    try {
      await pull()
    } finally {
      polling = false
    }
  }, 1000)

  window.orca.plugin.on('activity.batch', ({ start, end }) => {
    ingest(start)
    ingest(end.map((e) => ({ id: e.id, end: e.t })))
    updateEmpty()
  })

  window.orca.on('agent.status.changed', (p) => {
    if (!p.terminalId) return
    const prev = state.meta.get(p.terminalId) ?? {}
    state.meta.set(p.terminalId, { title: p.title || prev.title, state: p.state })
    const title = cleanTitle(p.title)
    if (state.mode !== 'demo') scene.setAgentState(p.terminalId, p.state, title && !GENERIC_TITLE.test(title) ? title : undefined)
  })

  window.orca.on('workspace.changed', async ({ context: next }) => {
    const before = state.focus?.workspaceId
    if (next?.workspaceId && !state.workspaces.some((w) => w.id === next.workspaceId)) {
      state.workspaces = (await request('workspaces.get', {}))?.workspaces ?? state.workspaces
      for (const w of state.workspaces) noteProject(w.name)
    }
    await readFocus(next)
    if (state.scope === 'focused' && state.mode !== 'demo' && before !== state.focus?.workspaceId) void rebuild()
  })
}

// ---------- HUD ----------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/**
 * The agent row's last cell: what it is running right now with a spinner and the time so far,
 * else its last action.
 */
function actCell(a) {
  const { running, shown } = scene.activity(a)
  if (!shown || !running.includes(shown)) return `<span class="act">${esc(a.action)}</span>`
  const color = shown.kind?.color ?? 'var(--orca-foreground, #ddd)'
  // The row is rebuilt as the time ticks; a negative delay keeps the spinner turning smoothly.
  const delay = -Math.round(performance.now() % 800)
  return `<span class="act running" style="--rc:${color};--spin-delay:${delay}ms">${esc(runLabel(shown, scene.now, running.length - 1))}</span>`
}

/** Set an element's HTML only when it changed, so rows keep their hover state and tooltips. */
function setHtml(el, html) {
  if (el.dataset.html === html) return
  el.dataset.html = html
  el.innerHTML = html
}

// File-type counts for the legend, recounted only when files were added or the scene was rebuilt.
let typeCounts = { files: null, size: -1, touched: 0, types: [] }
function countTypes() {
  if (typeCounts.files === scene.files && typeCounts.size === scene.files.size && typeCounts.touchedAt === scene.touchedVersion) return typeCounts
  let touched = 0
  const types = new Map() // label -> { color, n }
  for (const f of scene.files.values()) {
    if (f.touches) touched++
    const t = types.get(f.type) ?? { color: f.color, n: 0 }
    t.n++
    types.set(f.type, t)
  }
  typeCounts = { files: scene.files, size: scene.files.size, touchedAt: scene.touchedVersion, touched, types: [...types].sort((a, b) => b[1].n - a[1].n) }
  return typeCounts
}

function updateHud() {
  measureInsets()
  const agents = [...scene.agents.values()].filter((a) => scene.agentVisible(a)).sort((a, b) => b.lastActive - a.lastActive)
  const width = canvas.clientWidth
  const max = canvas.clientHeight < 300 ? 2 : width < 260 ? 3 : 5
  const followed = scene.following
  const rows = agents.slice(0, max)
  // The followed agent always has a row, so it can be clicked off again.
  if (followed && !rows.includes(followed)) rows[rows.length - 1] = followed
  setHtml(
    $('agents'),
    rows
      .map(
        (a) =>
          `<div class="agent${a === followed ? ' followed' : ''}" data-key="${esc(a.key)}" style="--ac:${a.color}" title="${a === followed ? 'Stop following' : 'Follow this agent'}">` +
          `<span class="swatch" style="background:${a.color}"></span><span class="name">${esc(scene.labelFor(a))}</span>` +
          `<span class="state ${a.state}">${esc(a.state)}</span>${actCell(a)}` +
          (canOpenChat(a) ? `<button class="open" data-open="${esc(a.key)}" title="Open this agent's chat">Open ↗</button>` : '') +
          `</div>`
      )
      .join('')
  )
  const chip = $('following')
  chip.style.display = followed ? '' : 'none'
  if (followed) {
    chip.style.setProperty('--ac', followed.color)
    $('following-name').textContent = scene.labelFor(followed, 'name') + (scene.follow.key === followed.key ? '' : ' · auto')
  }
  $('followActive').classList.toggle('on', scene.follow.auto)
  const { touched, types } = countTypes()
  const top = types.slice(0, width < 300 ? 5 : 8)
  setHtml($('types'), top.map(([label, t]) => `<span style="--c:${t.color}">${esc(label)}</span>`).join(''))
  const r = state.replay
  $('stats').textContent = scene.files.size
    ? `${touched} / ${scene.files.size} files touched` + (state.mode === 'replay' && r.events.length ? ` · ${r.idx}/${r.events.length} calls` : '')
    : ''
  if (state.mode === 'replay') {
    const span = r.t1 - r.t0 || 1
    if (!scrubbing) $('scrub').value = String(Math.round(((r.now - r.t0) / span) * 1000))
    $('time').textContent = r.events.length ? formatTime(r.now) : 'no history yet'
  }
}

function formatTime(ms) {
  const d = new Date(ms)
  const sameDay = d.toDateString() === new Date().toDateString()
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return sameDay ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

function updateEmpty() {
  const hasAny = scene.agents.size > 0
  const el = $('empty')
  if (state.mode === 'replay' && !state.replay.events.length) {
    el.querySelector('div').innerHTML = '<b>Nothing to replay yet.</b><br />Replay covers the last 24 hours of agent tool calls.'
    el.classList.add('show')
  } else if (state.mode === 'live' && !hasAny) {
    const elsewhere = state.scope !== 'all' && state.history.some((a) => a.t > Date.now() - 3600_000)
    const t = scopeTarget()
    const where = !t ? 'this workspace' : t.ws ? `worktree ${esc(t.worktree)} of ${esc(t.project)}` : `project ${esc(t.project)}`
    el.querySelector('div').innerHTML = elsewhere
      ? `<b>No agent activity in ${where}.</b><br />Agents are working elsewhere: choose <b>All projects</b> to see them.`
      : '<b>Waiting for agents…</b><br />Agents appear here as soon as they read or edit files: Orca chats, terminal agents, and Claude Code or Codex sessions on this machine.<br /><br />Press <b>Demo</b> to see what it looks like.'
    el.classList.add('show')
  } else el.classList.remove('show')
}

// ---------- controls ----------

for (const btn of $('mode').querySelectorAll('button')) {
  btn.addEventListener('click', () => setMode(btn.dataset.mode))
}

function setMode(mode) {
  state.mode = mode
  for (const b of $('mode').querySelectorAll('button')) b.classList.toggle('on', b.dataset.mode === mode)
  $('replay').classList.toggle('show', mode === 'replay')
  $('scope').style.display = mode === 'demo' ? 'none' : ''
  scene.camera.manualUntil = 0
  void rebuild()
}

$('scope').addEventListener('change', (e) => {
  state.scope = e.target.value
  try {
    localStorage.setItem('agent-swarm.scope', state.scope)
  } catch {}
  void rebuild()
})
try {
  const saved = localStorage.getItem('agent-swarm.scope')
  if (saved === 'focused' || saved === 'all' || saved?.startsWith('project:') || saved?.startsWith('worktree:')) state.scope = saved
} catch {}

/** A project and worktree to offer in the scope menu (from workspaces and from activity). */
function noteProject(ws) {
  if (!ws) return
  const p = projectOf(ws)
  const wts = state.projects.get(p) ?? new Set()
  if (state.projects.has(p) && wts.has(ws)) return
  state.projects.set(p, wts.add(ws))
  refreshScopeOptions()
}

/**
 * All projects / This workspace, then a group per Orca project: the whole project (every
 * worktree, merged into one graph), and each of its worktrees on its own. A plain folder (one
 * workspace named like its project) has just the project entry.
 */
function refreshScopeOptions() {
  const projects = new Map([...state.projects].map(([p, wts]) => [p, new Set(wts)]))
  const target = scopeTarget()
  if (target) {
    const wts = projects.get(target.project) ?? new Set()
    if (target.ws) wts.add(target.ws)
    projects.set(target.project, wts)
  }
  const groups = [...projects]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, all]) => {
      const wts = [...all].filter((ws) => ws.includes(SEP)).sort((a, b) => worktreeOf(a).localeCompare(worktreeOf(b)))
      const whole = wts.length > 1 ? `all ${wts.length} worktrees` : wts.length ? '1 worktree' : 'folder'
      const options =
        `<option value="project:${esc(p)}">◆ ${esc(p)} · ${whole}</option>` +
        wts.map((ws) => `<option value="worktree:${esc(ws)}">⑂ ${esc(worktreeOf(ws))} (${esc(p)})</option>`).join('')
      return `<optgroup label="${esc(p)}">${options}</optgroup>`
    })
  const sel = $('scope')
  setHtml(sel, '<option value="all">All projects</option><option value="focused">This workspace</option>' + groups.join(''))
  sel.value = state.scope
  sel.title = target
    ? target.ws
      ? `Worktree ${target.worktree} of project ${target.project}`
      : `Project ${target.project}, all worktrees`
    : 'Which projects and worktrees to show'
}
refreshScopeOptions()

// ---------- following an agent ----------

/** Follow an agent (by key), or stop with null. The pick is remembered across reloads. */
function setFollow(key) {
  scene.setFollow(key)
  try {
    if (key) localStorage.setItem('agent-swarm.follow', key)
    else localStorage.removeItem('agent-swarm.follow')
  } catch {}
  updateHud()
}

function toggleFollow(key) {
  // Clicking the agent being followed stops following it (an automatic pick becomes a pinned one).
  setFollow(scene.follow.key === key ? null : key)
}

function setFollowActive(on) {
  scene.follow.auto = on
  scene.follow.pausedUntil = 0
  try {
    localStorage.setItem('agent-swarm.followActive', on ? '1' : '0')
  } catch {}
  updateHud()
}

/** Stop following altogether (the chip's ✕, Esc). */
function stopFollowing() {
  setFollow(null)
  if (scene.follow.auto) setFollowActive(false)
  scene.camera.manualUntil = 0
}

try {
  scene.follow.auto = localStorage.getItem('agent-swarm.followActive') === '1'
  scene.follow.key = localStorage.getItem('agent-swarm.follow') || null
} catch {}
$('followActive').addEventListener('click', () => setFollowActive(!scene.follow.auto))
$('following').addEventListener('click', stopFollowing)
// Rows are rebuilt a few times a second, so act on pointerdown rather than click.
$('agents').addEventListener('pointerdown', (e) => {
  const open = e.target.closest('.open')
  if (open) {
    e.stopPropagation()
    void openChat(open.dataset.open)
    return
  }
  const row = e.target.closest('.agent')
  if (row) toggleFollow(row.dataset.key)
})

/** The chat of a subagent is its parent's: the same terminal or session. */
function chatRef(key) {
  const a = scene.agents.get(key)
  return chatRefs.get(key) ?? (a?.parent ? chatRefs.get(a.parent) : undefined)
}

function canOpenChat(a) {
  const ref = chatRef(a.key)
  return inOrca && !!(ref && (ref.terminalId || ref.sessionId || ref.workspaceId))
}

let toastTimer = 0
function toast(text) {
  const el = $('toast')
  el.textContent = text
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 4500)
}

/**
 * Bring an agent's conversation to the front in Orca: its terminal when it runs in one, else the
 * workspace it works in (Orca's chat sessions can't be focused one by one).
 */
async function openChat(key) {
  const ref = chatRef(key)
  const a = scene.agents.get(key)
  if (!ref || !a) return
  try {
    const res = await window.orca.plugin.request('agent.open', ref)
    const name = scene.labelFor(a, 'name')
    if (res.shown === 'terminal') toast(`Opened ${name}`)
    else if (res.shown === 'workspace') toast(`Opened ${name}'s workspace. Its chat is in that workspace's sessions.`)
    else if (res.reason === 'capability_denied') toast('To jump to agents, approve the "workspace:write" permission for Agentscope in Orca.')
    else toast(`Couldn't open ${name}: ${res.reason ?? 'unknown reason'}`)
  } catch (error) {
    toast(`Couldn't open the chat: ${error?.code ?? error?.message ?? error}`)
  }
}
setupGuide({ button: $('guideBtn'), overlay: $('guide'), body: $('guideBody'), close: $('guideClose') })
setupSettingsMenu({ button: $('settingsBtn'), menu: $('settingsMenu'), settings, clusters: clusterCounts })
settings.onChange((key, value) => {
  if (key === 'effects') {
    scene.effects = value
    needDraw = true
  } else if (key === 'folderSize') scene.setFolderSize(value)
  else void rebuild()
})

// ---------- pop out ----------
// Orca can't pop a panel out, so the worker serves this page on 127.0.0.1 (src/popout.ts) and the
// button opens it in the default browser, with Orca's current theme colours in the address.
const popoutBtn = $('popout')
if (inOrca && !window.orca.popout && window.orca.shell) {
  popoutBtn.hidden = false
  let popoutUrl = null
  const fetchUrl = () =>
    (popoutUrl ??= window.orca.plugin
      .request('window.popout', {})
      .then((r) => r.url)
      .catch((error) => {
        popoutUrl = null
        throw error
      }))
  // Ask early, so the click opens the window right away while it still counts as a click.
  for (const ev of ['pointerenter', 'focus']) popoutBtn.addEventListener(ev, () => void fetchUrl().catch(() => {}))
  popoutBtn.addEventListener('click', async () => {
    try {
      const res = await window.orca.shell.openExternal(`${await fetchUrl()}#${themeHash()}`)
      if (!res.opened && res.reason !== 'cancelled') toast("Couldn't open the window: Orca has to be visible to confirm it.")
    } catch (error) {
      toast(`Couldn't open a window: ${error?.code ?? error?.message ?? error}`)
    }
  })
}

/** Orca's theme variables, for the popped-out window, which has no Orca frame to set them. */
function themeHash() {
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const vars = {}
  for (const name of cs) if (name.startsWith('--orca-')) vars[name] = cs.getPropertyValue(name).trim()
  const mode = root.classList.contains('dark') ? 'dark' : root.classList.contains('light') ? 'light' : ''
  return 'theme=' + encodeURIComponent(JSON.stringify({ mode, vars }))
}

if (window.orca?.popout) {
  try {
    const { mode, vars } = JSON.parse(decodeURIComponent(new URLSearchParams(location.hash.slice(1)).get('theme') ?? ''))
    for (const [name, value] of Object.entries(vars)) if (name.startsWith('--orca-')) document.documentElement.style.setProperty(name, value)
    if (mode) document.documentElement.classList.add(mode)
  } catch {}
  history.replaceState(null, '', location.pathname)
}

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  scene.wtPin = null
  stopFollowing()
})
function setLabelMode(mode) {
  scene.labelMode = mode
  $('label').value = mode
  try {
    localStorage.setItem('agent-swarm.label', mode)
  } catch {}
}
try {
  const saved = localStorage.getItem('agent-swarm.label')
  if (saved === 'name' || saved === 'workspace' || saved === 'both') setLabelMode(saved)
} catch {}
$('label').addEventListener('change', (e) => setLabelMode(e.target.value))
$('kinds').innerHTML = Object.values(TOOL_KINDS)
  .map((k) => `<span style="--c:${k.color}">${esc(k.label)}</span>`)
  .join('')
function setLayoutMode(mode) {
  scene.setLayoutMode(mode)
  $('layout').value = mode
  try {
    localStorage.setItem('agent-swarm.layout', mode)
  } catch {}
}
try {
  const saved = localStorage.getItem('agent-swarm.layout')
  if (saved === 'graph' || saved === 'tree') setLayoutMode(saved)
} catch {}
$('layout').value = scene.layoutMode
$('layout').addEventListener('change', (e) => {
  setLayoutMode(e.target.value)
  scene.camera.manualUntil = 0
})
/** Back to framing everything: stops following, and holds "follow active" off for a while. */
function fitAll() {
  if (scene.follow.key) setFollow(null)
  if (scene.follow.auto) scene.follow.pausedUntil = performance.now() + 30_000
  scene.camera.manualUntil = 0
}
$('fit').addEventListener('click', fitAll)
$('play').addEventListener('click', () => {
  const r = state.replay
  if (!r.playing && r.now >= r.t1) seekReplay(0)
  r.playing = !r.playing
  $('play').textContent = r.playing ? '❚❚' : '▶'
})
$('speed').addEventListener('change', (e) => (state.replay.speed = Number(e.target.value)))
let scrubbing = false
$('scrub').addEventListener('input', (e) => {
  scrubbing = true
  seekReplay(Number(e.target.value) / 1000)
})
$('scrub').addEventListener('change', () => (scrubbing = false))

// Pan and zoom; in the graph view, drag a file or folder to pull it around. Click an agent to
// follow it, a worktree in a project's legend to keep it highlighted.
let drag = null
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId)
  canvas.classList.add('dragging')
  const rect = canvas.getBoundingClientRect()
  const sx = e.clientX - rect.left
  const sy = e.clientY - rect.top
  const start = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY }
  const legend = scene.pickLegend(sx, sy)
  if (legend) {
    drag = { ...start, legend }
    return
  }
  const hit = scene.pick(sx, sy, rect.width, rect.height)
  if (hit?.kind === 'agent') {
    drag = { ...start, agent: hit.node }
    return
  }
  if (hit && scene.layoutMode === 'graph') {
    drag = { node: hit.node }
    scene.grab(hit.node)
    scene.hover = hit
    // Hold the camera still while a node is being dragged.
    scene.camera.manualUntil = performance.now() + 30_000
    return
  }
  drag = start
})
canvas.addEventListener('pointermove', (e) => {
  if (drag?.node) {
    const rect = canvas.getBoundingClientRect()
    const p = scene.toWorld(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height)
    scene.dragTo(drag.node, p.x, p.y)
    scene.camera.manualUntil = performance.now() + 30_000
    $('tip').style.display = 'none'
    return
  }
  if (drag) {
    // A few pixels of slack, so a click on an agent or legend isn't taken for a pan.
    if (!drag.panning && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return
    if (!drag.panning) {
      drag.panning = true
      // Taking the camera stops following a clicked agent; "follow active" waits a while.
      if (scene.follow.key) setFollow(null)
      scene.camera.vx = scene.camera.vy = scene.camera.vs = 0
    }
    const cam = scene.camera
    cam.x -= (e.clientX - drag.x) / cam.scale
    cam.y -= (e.clientY - drag.y) / cam.scale
    cam.manualUntil = performance.now() + 30_000
    drag.x = e.clientX
    drag.y = e.clientY
    $('tip').style.display = 'none'
    return
  }
  hover(e)
})
canvas.addEventListener('pointerup', () => {
  if (drag?.node) scene.release(drag.node)
  else if (drag && !drag.panning) {
    if (drag.agent) toggleFollow(drag.agent.key)
    else if (drag.legend) {
      const l = drag.legend
      const same = scene.wtPin && scene.wtPin.island === l.island && scene.wtPin.name === l.name
      scene.wtPin = same ? null : l
    }
  }
  drag = null
  canvas.classList.remove('dragging')
})
canvas.addEventListener('pointerleave', () => {
  $('tip').style.display = 'none'
  scene.wtHover = null
  if (!drag) scene.hover = null
})
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    const cam = scene.camera
    if (scene.following) {
      // Zooming while following keeps following, closer or further out.
      const k = Math.exp(-e.deltaY * 0.0015)
      cam.followZoom = Math.max(0.2, Math.min(6, cam.followZoom * k))
      cam.scale = Math.max(0.005, Math.min(8, cam.scale * k))
      return
    }
    const rect = canvas.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    const before = scene.toWorld(sx, sy, rect.width, rect.height)
    cam.scale = Math.max(0.005, Math.min(8, cam.scale * Math.exp(-e.deltaY * 0.0015)))
    const after = scene.toWorld(sx, sy, rect.width, rect.height)
    cam.x += before.x - after.x
    cam.y += before.y - after.y
    cam.manualUntil = performance.now() + 30_000
  },
  { passive: false }
)
// Double-click an agent to open its chat; anywhere else fits the view.
canvas.addEventListener('dblclick', (e) => {
  const rect = canvas.getBoundingClientRect()
  const hit = scene.pick(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height)
  if (hit?.kind !== 'agent') return fitAll()
  // The two clicks toggled following off again: keep following the agent being opened.
  setFollow(hit.node.key)
  void openChat(hit.node.key)
})

function hover(e) {
  const rect = canvas.getBoundingClientRect()
  const sx = e.clientX - rect.left
  const sy = e.clientY - rect.top
  const legend = scene.pickLegend(sx, sy)
  scene.wtHover = legend
  const hit = legend ? null : scene.pick(sx, sy, rect.width, rect.height)
  scene.hover = hit
  canvas.style.cursor = legend || hit?.kind === 'agent' || (hit && scene.layoutMode === 'graph') ? 'pointer' : ''
  const tip = $('tip')
  if (!hit && !legend) {
    tip.style.display = 'none'
    return
  }
  if (legend) {
    let n = 0
    for (const f of scene.files.values()) if (f.island === legend.island && f.wts?.has(legend.name)) n++
    tip.innerHTML = `${esc(legend.island.name)} › ${esc(legend.name)}<br /><span class="sub">worktree · ${n} file${n === 1 ? '' : 's'} touched · click to keep highlighted</span>`
  } else if (hit.kind === 'dir') {
    const d = hit.node
    tip.innerHTML = `${esc(d.key)}/<br /><span class="sub">${d.files.length} file${d.files.length === 1 ? '' : 's'} · ${d.children.length} folder${d.children.length === 1 ? '' : 's'}</span>`
  } else if (hit.kind === 'file') {
    const f = hit.node
    const wts = f.wts ? `<br /><span class="sub">worktree${f.wts.size > 1 ? 's' : ''}: ${esc([...f.wts].join(', '))}</span>` : ''
    const how = [f.reads ? `read ${f.reads}×` : '', f.changes ? `changed ${f.changes}×` : '', f.deleted ? 'deleted' : ''].filter(Boolean).join(' · ')
    // A resource reads as "⎈ Deployment api", with where it lives underneath.
    const levels = f.resource && resourceLevels(f.resource, f.key)
    const head = levels
      ? `${esc(f.type)} ${esc(f.name)}<br /><span class="sub">${esc(
          levels
            .slice(0, -2)
            .map(([level, value]) => `${level} ${value}`)
            .join(' · ')
        )}</span>`
      : esc(f.key)
    tip.innerHTML = `${head}<br /><span class="sub">${esc(f.type)} · ${f.touches ? `${how || `${f.touches} touch${f.touches > 1 ? 'es' : ''}`} · last ${esc(f.lastOp)} ${ago(f.lastTouch)}` : 'not touched'}</span>${wts}`
  } else {
    const a = hit.node
    const ws = a.ws ? `<br /><span class="sub">workspace: ${esc(a.ws)}</span>` : ''
    const act = (scene.following === a ? 'click to stop following' : 'click to follow') + (canOpenChat(a) ? ', double-click to open its chat' : '')
    const { running } = scene.activity(a)
    const runs = running.map((c) => `<br /><span class="sub run" style="--c:${c.kind?.color ?? 'currentColor'}">${esc(runLabel(c, scene.now))}</span>`).join('')
    tip.innerHTML = `${esc(scene.labelFor(a, 'name'))} <span class="sub">(${esc(a.kind)}${a.parent ? ', subagent' : ''})</span>${ws}<br /><span class="sub">${esc(a.state)} · ${running.length ? `running ${running.length}` : esc(a.action || 'idle')} · ${act}</span>${runs}`
  }
  tip.style.display = 'block'
  const x = Math.min(sx + 12, rect.width - tip.offsetWidth - 4)
  const y = sy + 14 + tip.offsetHeight > rect.height ? sy - tip.offsetHeight - 8 : sy + 14
  tip.style.left = `${Math.max(4, x)}px`
  tip.style.top = `${y}px`
}

function ago(t) {
  const s = Math.max(0, Math.round((scene.now - t) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  return `${Math.round(s / 3600)}h ago`
}

// ---------- theme + render loop ----------

let theme = readTheme()
function readTheme() {
  const cs = getComputedStyle(document.documentElement)
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback
  const bg = v('--orca-background', '#101114')
  const dark = document.documentElement.classList.contains('dark') || (!document.documentElement.classList.contains('light') && luminance(bg) < 0.4)
  return {
    bg,
    fg: v('--orca-foreground', dark ? '#e6e6e6' : '#1a1a1a'),
    muted: v('--orca-muted-foreground', dark ? '#9aa0a6' : '#5f6368'),
    edge: dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.16)',
    font: v('--orca-font-sans', 'system-ui, -apple-system, Segoe UI, sans-serif'),
    dark
  }
}
function luminance(color) {
  const probe = document.createElement('canvas').getContext('2d')
  probe.fillStyle = color
  const hex = probe.fillStyle
  if (!hex.startsWith('#')) return 0
  const n = parseInt(hex.slice(1), 16)
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
}

// Stepping is cheap once the scene is at rest; drawing is not. Only redraw while something moves,
// fades or glides, or after input, new data, a resize or a theme change: an idle panel left open
// all day then costs next to nothing.
let needDraw = true
const wake = () => (needDraw = true)
for (const type of ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'change', 'click']) {
  document.addEventListener(type, wake, { capture: true, passive: true })
}

let width = 0
let height = 0
/** What covers the canvas, for the camera's fit: the toolbar and agent list above, the legends below. */
function measureInsets() {
  const box = canvas.getBoundingClientRect()
  const below = (id) => Math.max(0, $(id)?.getBoundingClientRect().bottom - box.top || 0)
  const above = (sel) => {
    const el = document.querySelector(sel)
    const r = el?.getBoundingClientRect()
    return r && r.height ? Math.max(0, box.bottom - r.top) : 0
  }
  // A long agent list may cover a third of the view at most; below that the view stays usable.
  const top = Math.min(Math.max(below('agents'), document.querySelector('.bar')?.getBoundingClientRect().bottom - box.top || 0), box.height * 0.33)
  const bottom = Math.min(Math.max(above('.legend'), above('#types'), above('#stats')), box.height * 0.2)
  scene.viewInsets = { top, bottom }
}

function resize() {
  needDraw = true
  const dpr = window.devicePixelRatio || 1
  width = canvas.clientWidth
  height = canvas.clientHeight
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}
new ResizeObserver(resize).observe(canvas)
resize()

let last = performance.now()
let hudAt = 0
function frame(t) {
  const dt = Math.min(0.5, (t - last) / 1000)
  last = t
  if (state.mode === 'replay') tickReplay(dt)
  const now = state.mode === 'replay' ? state.replay.now : Date.now()
  scene.step(dt, now)
  const cam = scene.camera
  const before = cam.x + cam.y * 1e-3 + cam.scale * 1e3
  scene.updateCamera(width, height, dt)
  const camMoved = Math.abs(cam.x + cam.y * 1e-3 + cam.scale * 1e3 - before) > 1e-4
  if (needDraw || scene.busy || scene.dirty || camMoved) {
    needDraw = false
    scene.dirty = false
    scene.draw(ctx, width, height, theme)
  }
  if (t - hudAt > 250) {
    hudAt = t
    updateHud()
  }
  requestAnimationFrame(frame)
}

// ---------- start ----------

if (inOrca) {
  updateEmpty()
  window.orca.on('theme', () => {
    theme = readTheme()
    needDraw = true
  })
  settingsReady
    .then(connect)
    .catch((error) => console.error('[agent-swarm] connect failed', error))
    .finally(() => void rebuild())
} else {
  // Opened as a plain page (no Orca): show the demo.
  void settingsReady.then(() => setMode('demo'))
}
requestAnimationFrame(frame)
