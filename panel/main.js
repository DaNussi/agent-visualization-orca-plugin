// Wires the scene to Orca: live tool calls from the worker, agent status, workspace focus,
// Gource-style replay of the recorded history, and a demo feed.
import { Scene } from './scene.js'
import { DemoFeed } from './demo.js'

const inOrca = typeof window.orca !== 'undefined'
const $ = (id) => document.getElementById(id)
const canvas = $('c')
const ctx = canvas.getContext('2d')

const scene = new Scene()
const state = {
  mode: 'live', // live | replay | demo
  scope: 'all', // focused | all
  focus: null, // { workspaceId, terminals: Set, name, root }
  workspaces: [],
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
  if (a.terminalId) return a.terminalId
  if (a.sessionId) return a.subagent ? `${a.sessionId}/${a.subagent}` : a.sessionId
  return `${a.agent}:${a.workspaceId ?? a.ws}`
}

const GENERIC_TITLE = /^(claude( code)?|codex|gemini|opencode|aider|cursor|amp|agent|bash|zsh|sh|pwsh|powershell|cmd|terminal|shell)( \d+)?$/i
const ordinals = new Map() // agent key -> "Claude 2" style fallback names

/** A readable name: the terminal's title or task, the session's title, else "<Kind> <n>". */
function agentName(a) {
  const kind = a.agent ? a.agent[0].toUpperCase() + a.agent.slice(1) : 'Agent'
  const title = cleanTitle(state.meta.get(a.terminalId)?.title)
  if (title && !GENERIC_TITLE.test(title)) return title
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

function belongs(a) {
  if (state.mode === 'demo') return true
  if (state.scope === 'all' || !state.focus) return true
  const f = state.focus
  if (f.workspaceId && a.workspaceId === f.workspaceId) return true
  if (a.terminalId && f.terminals.has(a.terminalId)) return true
  return !!(f.root && a.root && a.root.toLowerCase() === f.root.toLowerCase())
}

function keysFor(a) {
  // A branch name's '/' (feature/x) must not become a folder level: use a look-alike.
  const prefix = state.mode !== 'demo' && (state.scope === 'all' || !state.focus) ? (a.ws || 'other').replaceAll('/', '∕') : ''
  const keys = []
  for (const raw of a.files) {
    let rel = raw
    if (isAbs(rel) || rel.startsWith('../')) {
      const parts = rel.split('/').filter((p) => p && p !== '..')
      rel = `‹outside›/${parts.slice(-2).join('/')}`
    }
    if (rel === '.' || rel === '') keys.push(prefix)
    else keys.push(prefix ? `${prefix}/${rel}` : rel)
  }
  return keys
}

function show(a, instant = false) {
  if (!belongs(a)) return
  scene.apply(a, { agentKey: agentKey(a), agentInfo: { name: agentName(a), ws: agentWorkspace(a) }, targets: keysFor(a), instant })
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

let buildSeq = 0

async function rebuild() {
  const seq = ++buildSeq
  scene.reset()
  ordinals.clear()
  scene.now = Date.now()
  if (state.mode === 'demo') {
    scene.addSkeleton(demo.repo)
    demo.start()
    return updateEmpty()
  }
  demo.stop()
  if (state.scope === 'focused' && state.focus?.root) {
    const files = await skeletonFor(state.focus.root)
    if (seq !== buildSeq) return
    scene.addSkeleton(files.slice(0, 2500))
  }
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
  const wss = await request('workspaces.get', {})
  state.workspaces = wss?.workspaces ?? []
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
    }
    await readFocus(next)
    if (state.scope === 'focused' && state.mode !== 'demo' && before !== state.focus?.workspaceId) void rebuild()
  })
}

// ---------- HUD ----------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function updateHud() {
  const agents = [...scene.agents.values()].filter((a) => scene.agentVisible(a)).sort((a, b) => b.lastActive - a.lastActive)
  const width = canvas.clientWidth
  const max = canvas.clientHeight < 300 ? 2 : width < 260 ? 3 : 5
  $('agents').innerHTML = agents
    .slice(0, max)
    .map(
      (a) =>
        `<div class="agent"><span class="swatch" style="background:${a.color}"></span><span class="name">${esc(scene.labelFor(a))}</span>` +
        `<span class="state ${a.state}">${esc(a.state)}</span><span class="act">${esc(a.action)}</span></div>`
    )
    .join('')
  let touched = 0
  const types = new Map() // label -> { color, n }
  for (const f of scene.files.values()) {
    if (f.touches) touched++
    const t = types.get(f.type) ?? { color: f.color, n: 0 }
    t.n++
    types.set(f.type, t)
  }
  const top = [...types].sort((a, b) => b[1].n - a[1].n).slice(0, width < 300 ? 5 : 8)
  $('types').innerHTML = top.map(([label, t]) => `<span style="--c:${t.color}">${esc(label)}</span>`).join('')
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
    const elsewhere = state.scope === 'focused' && state.history.some((a) => a.t > Date.now() - 3600_000)
    el.querySelector('div').innerHTML = elsewhere
      ? '<b>No agent activity in this workspace.</b><br />Agents are working in other workspaces: choose <b>All workspaces</b> to see them.'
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
  if (saved === 'focused' || saved === 'all') state.scope = saved
} catch {}
$('scope').value = state.scope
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
$('fit').addEventListener('click', () => (scene.camera.manualUntil = 0))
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

// Pan and zoom; in the graph view, drag a file or folder to pull it around.
let drag = null
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId)
  canvas.classList.add('dragging')
  const rect = canvas.getBoundingClientRect()
  const hit = scene.layoutMode === 'graph' ? scene.pick(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height) : null
  if (hit && hit.kind !== 'agent') {
    drag = { node: hit.node }
    scene.grab(hit.node)
    scene.hover = hit
    // Hold the camera still while a node is being dragged.
    scene.camera.manualUntil = performance.now() + 30_000
    return
  }
  drag = { x: e.clientX, y: e.clientY }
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
    const cam = scene.camera
    cam.x -= (e.clientX - drag.x) / cam.scale
    cam.y -= (e.clientY - drag.y) / cam.scale
    cam.manualUntil = performance.now() + 30_000
    drag = { x: e.clientX, y: e.clientY }
    $('tip').style.display = 'none'
    return
  }
  hover(e)
})
canvas.addEventListener('pointerup', () => {
  if (drag?.node) scene.release(drag.node)
  drag = null
  canvas.classList.remove('dragging')
})
canvas.addEventListener('pointerleave', () => {
  $('tip').style.display = 'none'
  if (!drag) scene.hover = null
})
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    const cam = scene.camera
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
canvas.addEventListener('dblclick', () => (scene.camera.manualUntil = 0))

function hover(e) {
  const rect = canvas.getBoundingClientRect()
  const sx = e.clientX - rect.left
  const sy = e.clientY - rect.top
  const hit = scene.pick(sx, sy, rect.width, rect.height)
  scene.hover = hit
  canvas.style.cursor = hit && hit.kind !== 'agent' && scene.layoutMode === 'graph' ? 'pointer' : ''
  const tip = $('tip')
  if (!hit) {
    tip.style.display = 'none'
    return
  }
  if (hit.kind === 'dir') {
    const d = hit.node
    tip.innerHTML = `${esc(d.key)}/<br /><span class="sub">${d.files.length} file${d.files.length === 1 ? '' : 's'} · ${d.children.length} folder${d.children.length === 1 ? '' : 's'}</span>`
  } else if (hit.kind === 'file') {
    const f = hit.node
    tip.innerHTML = `${esc(f.key)}<br /><span class="sub">${esc(f.type)} · ${f.touches ? `${f.touches} touch${f.touches > 1 ? 'es' : ''} · last ${esc(f.lastOp)} ${ago(f.lastTouch)}` : 'not touched'}</span>`
  } else {
    const a = hit.node
    const ws = a.ws ? `<br /><span class="sub">workspace: ${esc(a.ws)}</span>` : ''
    tip.innerHTML = `${esc(scene.labelFor(a, 'name'))} <span class="sub">(${esc(a.kind)})</span>${ws}<br /><span class="sub">${esc(a.state)} · ${esc(a.action || 'idle')}</span>`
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

let width = 0
let height = 0
function resize() {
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
  scene.updateCamera(width, height, dt)
  scene.draw(ctx, width, height, theme)
  if (t - hudAt > 250) {
    hudAt = t
    updateHud()
  }
  requestAnimationFrame(frame)
}

// ---------- start ----------

if (inOrca) {
  updateEmpty()
  window.orca.on('theme', () => (theme = readTheme()))
  connect()
    .catch((error) => console.error('[agent-swarm] connect failed', error))
    .finally(() => void rebuild())
} else {
  // Opened as a plain page (no Orca): show the demo.
  setMode('demo')
}
requestAnimationFrame(frame)
