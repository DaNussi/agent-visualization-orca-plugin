// Collects every tool call agents make and works out which files each one touches, from two
// sources: Orca's agent.tool.before / .after hooks (agents in Orca terminals) and the agents' own
// transcripts on disk (Orca chat sessions and anything else; see transcripts.ts). It only observes:
// hook handlers record synchronously and return nothing, so no agent ever waits on this plugin.
import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol'
import type { Activity, ActivityEnd, Op, OpenResult, SessionInfo, WorkspaceInfo } from './protocol'
import { extract, guessWorkspace, normalizePath, resolveRoot, STRENGTH } from './extract'
import { findResources, integrationInfo, type Env } from './integrations'
import { TranscriptTailer } from './transcripts'
import { createPopout, type Address } from './popout'

const HISTORY_KEY = 'history.v1'
const POPOUT_KEY = 'popout.v1'
const HISTORY_MAX = 12_000
const SAVED_MAX = 2500
const PAGE = 1500
const FLUSH_MS = 250
const SAVE_MS = 3000
const SCAN_MS = 900
const WORKSPACE_TTL_MS = 30_000
const SESSIONS_TTL_MS = 20_000
const TREE_MAX = 4000
const WINDOWS = (globalThis as { process?: { platform?: string } }).process?.platform === 'win32'

type RawCall = {
  phase: 'start' | 'end'
  t: number
  agent: string
  workspaceId: string | null
  terminalId?: string
  sessionId?: string
  subagent?: string
  cwd?: string
  tool: string
  input: unknown
  callId?: string
  src: 'hook' | 'transcript'
}

/** Where transcripts are read from; tests point it elsewhere or turn it off. */
export const config: { transcripts: boolean; gitignore: boolean; roots?: { claude: string[]; codex: string }; env?: Env } = {
  transcripts: true,
  gitignore: true
}

let stopTimer: (() => void) | null = null
let stopPopout: (() => void) | null = null

export function deactivate(): void {
  stopTimer?.()
  stopTimer = null
  stopPopout?.()
  stopPopout = null
}

export default function activate(orca: OrcaWorkerApi): void {
  let history: Activity[] = []
  const byId = new Map<string, Activity>()
  let historyLoaded: Promise<void> | null = null
  const queue: RawCall[] = []
  const open = new Map<string, Activity>()
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let flushing: Promise<void> = Promise.resolve()
  let seq = 0
  let rev = 0

  let workspaces: WorkspaceInfo[] = []
  let workspacesAt = 0
  let workspacesPending: Promise<WorkspaceInfo[]> | null = null

  let sessions = new Map<string, SessionInfo>()
  let sessionsAt = 0

  const tailer = new TranscriptTailer({ backfillMs: 24 * 3600_000, backfillBytes: 8 * 1024 * 1024, roots: config.roots }, (m) => orca.log(m))
  let lastScan = 0
  let scanning: Promise<void> | null = null

  function remember(a: Activity): void {
    a.rev = ++rev
    byId.set(a.id, a)
    const last = history[history.length - 1]
    history.push(a)
    if (last && a.t < last.t) history.sort((x, y) => x.t - y.t)
    if (history.length > HISTORY_MAX) {
      for (const old of history.splice(0, history.length - HISTORY_MAX)) byId.delete(old.id)
    }
  }

  function loadHistory(): Promise<void> {
    historyLoaded ??= (async () => {
      try {
        const stored = await orca.storage.get(HISTORY_KEY)
        if (Array.isArray(stored)) for (const a of stored as unknown as Activity[]) if (!byId.has(a.id)) remember(a)
      } catch (error) {
        orca.log(`history load failed: ${String(error)}`)
      }
    })()
    return historyLoaded
  }

  async function listWorkspaces(force = false): Promise<WorkspaceInfo[]> {
    if (!force && Date.now() - workspacesAt < WORKSPACE_TTL_MS) return workspaces
    workspacesPending ??= (async () => {
      try {
        const res = await orca.host.call('workspace.list', {})
        workspaces = res.workspaces.map((w) => ({
          id: w.id,
          // "homelab › improvements" reads better than a bare branch name.
          name: w.project && w.project !== w.name ? `${w.project} › ${w.name}` : w.name,
          path: normalizePath(w.path, WINDOWS)
        }))
        workspacesAt = Date.now()
      } catch (error) {
        orca.log(`workspace.list failed: ${String(error)}`)
        workspacesAt = Date.now() - WORKSPACE_TTL_MS + 5000
      } finally {
        workspacesPending = null
      }
      return workspaces
    })()
    return workspacesPending
  }

  /** Session titles and running flags from Orca's Agent Session History (history:read). */
  async function listSessions(): Promise<Map<string, SessionInfo>> {
    if (Date.now() - sessionsAt < SESSIONS_TTL_MS) return sessions
    sessionsAt = Date.now()
    try {
      const res = await orca.host.call('agent.listSessions', { limit: 200 })
      const next = new Map<string, SessionInfo>()
      for (const s of res.sessions) next.set(s.sessionId, { title: s.title, running: s.running, ...(s.workspaceId ? { workspaceId: s.workspaceId } : {}) })
      sessions = next
    } catch (error) {
      orca.log(`agent.listSessions unavailable: ${String((error as { code?: string })?.code ?? error)}`)
    }
    return sessions
  }

  function scheduleFlush(): void {
    flushTimer ??= setTimeout(() => {
      flushTimer = null
      flushing = flushing.then(flush, flush)
    }, FLUSH_MS)
  }

  function scheduleSave(): void {
    saveTimer ??= setTimeout(() => {
      saveTimer = null
      // Transcript calls are read again from disk; only hook-only calls need saving.
      const saved = history.filter((a) => a.src !== 'transcript').slice(-SAVED_MAX)
      void orca.storage.set(HISTORY_KEY, saved as never).catch((e: unknown) => orca.log(`save failed: ${String(e)}`))
    }, SAVE_MS)
  }

  async function toActivity(call: RawCall): Promise<Activity> {
    const { op, paths, ops, detail, background, command } = extract(call.tool, call.input, { windows: WINDOWS })
    let list = await listWorkspaces()
    let home: WorkspaceInfo | null = call.workspaceId ? (list.find((w) => w.id === call.workspaceId) ?? null) : null
    if (call.workspaceId && !home) {
      list = await listWorkspaces(true)
      home = list.find((w) => w.id === call.workspaceId) ?? null
    }
    // No workspace id (transcripts): the agent's working directory decides.
    if (!home && call.cwd) {
      const cwd = normalizePath(call.cwd, WINDOWS)
      const r = resolveRoot(cwd, list, null)
      if (r.root) home = list.find((w) => w.path === r.root) ?? null
      else {
        // A folder Orca doesn't list (a removed worktree, say) joins the project it sits next to.
        const guess = guessWorkspace(cwd, list)
        home = { id: '', name: guess?.name ?? (cwd.split('/').pop() || cwd), path: guess?.path ?? cwd }
      }
    }
    let root = home?.path ?? ''
    let ws = home?.name ?? ''
    // Integrations: what a command touched outside the repo (cluster objects), and the files it
    // read on the way (manifests), each with its own op.
    const cwd = call.cwd || root ? normalizePath(call.cwd || root, WINDOWS) : ''
    const found = command
      ? await findResources({ tool: call.tool, input: call.input, command, cwd }, config.env ?? (await localEnv()), (id, e) =>
          orca.log(`integration ${id} failed: ${String(e)}`)
        )
      : { resources: [], files: [] }
    const all = [...paths.map((p, i) => ({ key: p, op: ops?.[i] ?? op })), ...found.files]
    const files: string[] = []
    const pathOps: Op[] = []
    for (const { key: p, op: how } of all) {
      const r = resolveRoot(p, list, home)
      if (!root && r.root) {
        root = r.root
        ws = r.ws
      }
      // Keep files relative to the call's own root; anything elsewhere stays absolute.
      let file: string
      if (r.root === root) file = r.rel
      else if (root && p.toLowerCase().startsWith(root.toLowerCase() + '/')) file = p.slice(root.length + 1)
      else file = r.root ? `${r.root}/${r.rel}` : r.rel
      // The same file named twice (relative by the command, absolute by an integration): keep the stronger op.
      const at = files.indexOf(file)
      if (at < 0) {
        files.push(file)
        pathOps.push(how)
      } else if (STRENGTH[how] > STRENGTH[pathOps[at]]) pathOps[at] = how
    }
    // The call as a whole takes the strongest way it touched anything: `kubectl apply -f` reads a
    // manifest but edits the cluster.
    const callOp = [...pathOps, ...found.resources.map((r) => r.op)].reduce<Op>((best, o) => (STRENGTH[o] > STRENGTH[best] ? o : best), op)
    return {
      id: call.callId ?? `${call.t}-${++seq}`,
      t: call.t,
      agent: call.agent,
      ...(call.terminalId ? { terminalId: call.terminalId } : {}),
      ...(call.sessionId ? { sessionId: call.sessionId } : {}),
      ...(call.subagent ? { subagent: call.subagent } : {}),
      workspaceId: call.workspaceId ?? (home?.id || null),
      root,
      ws,
      tool: call.tool,
      op: callOp,
      files,
      ...(pathOps.some((o) => o !== callOp) ? { ops: pathOps } : {}),
      ...(found.resources.length ? { resources: found.resources } : {}),
      src: call.src,
      ...(detail ? { detail } : {}),
      ...(background ? { bg: true } : {})
    }
  }

  function pendingKey(call: { terminalId?: string; agent: string; tool: string }): string {
    return `${call.terminalId ?? call.agent}|${call.tool}`
  }

  /** root -> path -> ignored by the repo's .gitignore rules */
  const ignoreCache = new Map<string, Map<string, boolean>>()

  /** Remove paths the workspace's .gitignore excludes (and anything inside .git/). */
  async function dropIgnored(activities: readonly Activity[]): Promise<void> {
    if (!config.gitignore) return
    const unknown = new Map<string, Set<string>>()
    for (const a of activities) {
      if (!a.root) continue
      const cache = ignoreCache.get(a.root) ?? new Map<string, boolean>()
      ignoreCache.set(a.root, cache)
      for (const f of a.files) if (checkable(f) && !cache.has(f)) (unknown.get(a.root) ?? unknown.set(a.root, new Set()).get(a.root)!).add(f)
    }
    for (const [root, paths] of unknown) {
      const list = [...paths]
      const ignored = await gitIgnored(root, list)
      const cache = ignoreCache.get(root)!
      if (cache.size > 50_000) cache.clear()
      for (const p of list) cache.set(p, ignored.has(p))
    }
    for (const a of activities) {
      const cache = a.root ? ignoreCache.get(a.root) : undefined
      const keep = a.files.map((f) => !/(^|\/)\.git(\/|$)/.test(f) && !(cache && cache.get(f)))
      a.files = a.files.filter((_, i) => keep[i])
      // Per-file ops stay lined up with the files that are left.
      if (a.ops) a.ops = a.ops.filter((_, i) => keep[i])
    }
  }

  async function flush(): Promise<void> {
    if (!queue.length) return
    const batch = queue.splice(0)
    await loadHistory()
    const start: Activity[] = []
    const end: ActivityEnd[] = []
    // Build every new call first, so gitignored paths are checked in one go per workspace.
    const built = new Map<RawCall, Activity>()
    for (const call of batch) {
      if (call.phase !== 'start' || (call.callId && byId.has(call.callId))) continue
      try {
        built.set(call, await toActivity(call))
      } catch (error) {
        orca.log(`could not record ${call.tool}: ${String(error)}`)
      }
    }
    await dropIgnored([...built.values()])
    for (const call of batch) {
      try {
        if (call.phase === 'start') {
          // The same call can arrive from a hook and from its transcript: keep the first.
          if (call.callId && byId.has(call.callId)) continue
          const activity = built.get(call)
          if (!activity) continue
          open.set(call.callId ?? pendingKey(call), activity)
          remember(activity)
          start.push(activity)
        } else {
          const key = call.callId && open.has(call.callId) ? call.callId : pendingKey(call)
          let activity = open.get(key) ?? (call.callId ? byId.get(call.callId) : undefined)
          if (activity?.end !== undefined) continue
          if (!activity) {
            if (call.src === 'transcript') continue // its start is older than the backfill
            // An end without a start (the agent only reports finished calls): show it now.
            activity = await toActivity(call)
            await dropIgnored([activity])
            activity.t = Math.min(activity.t, call.t - 300)
            remember(activity)
            start.push(activity)
          }
          open.delete(key)
          activity.end = call.t
          activity.rev = ++rev
          end.push({ id: activity.id, t: call.t })
        }
      } catch (error) {
        orca.log(`could not record ${call.tool}: ${String(error)}`)
      }
    }
    // Calls that never reported an end stop counting as open after ten minutes.
    const stale = Date.now() - 600_000
    for (const [key, a] of open) if (a.t < stale) open.delete(key)
    if (start.length || end.length) {
      try {
        // Small live batches only: a big transcript backfill is fetched with activity.since.
        if (start.length + end.length < 400) orca.panels.post('activity.batch', { start, end })
      } catch (error) {
        orca.log(`post failed: ${String(error)}`)
      }
      if (batch.some((c) => c.src === 'hook')) scheduleSave()
    }
  }

  /** Read new transcript lines into the queue (throttled), then record them. */
  function scanTranscripts(): Promise<void> {
    if (scanning) return scanning
    if (Date.now() - lastScan < SCAN_MS) return flushing
    lastScan = Date.now()
    scanning = (async () => {
      try {
        for (const c of config.transcripts ? await tailer.scan() : []) {
          queue.push({
            phase: c.phase,
            t: c.t,
            agent: c.agent,
            workspaceId: null,
            sessionId: c.sessionId,
            subagent: c.subagent,
            cwd: c.cwd,
            tool: c.tool ?? '',
            input: c.input,
            callId: c.id,
            src: 'transcript'
          })
        }
      } catch (error) {
        orca.log(`transcript scan failed: ${String(error)}`)
      }
      flushing = flushing.then(flush, flush)
      await flushing
    })().finally(() => {
      scanning = null
    })
    return scanning
  }

  // Keep reading transcripts while the worker runs; open panels also drive it by polling.
  const timer = setInterval(() => void scanTranscripts(), 1500)
  ;(timer as { unref?: () => void }).unref?.()
  stopTimer = () => clearInterval(timer)

  orca.hooks.on('agent.tool.before', (event) => {
    queue.push({
      phase: 'start',
      t: Date.now(),
      agent: event.agent,
      workspaceId: event.workspaceId,
      terminalId: event.terminalId,
      tool: event.tool,
      input: event.input,
      callId: event.callId,
      src: 'hook'
    })
    scheduleFlush()
    // Returning nothing passes the call on unchanged.
  })

  orca.hooks.on('agent.tool.after', (event) => {
    queue.push({
      phase: 'end',
      t: Date.now(),
      agent: event.agent,
      workspaceId: event.workspaceId,
      terminalId: event.terminalId,
      tool: event.tool,
      input: event.input,
      callId: event.callId,
      src: 'hook'
    })
    scheduleFlush()
  })

  async function sessionsFor(events: readonly Activity[]): Promise<Record<string, SessionInfo>> {
    const all = await listSessions()
    const out: Record<string, SessionInfo> = {}
    for (const a of events) if (a.sessionId && all.has(a.sessionId)) out[a.sessionId] = all.get(a.sessionId)!
    return out
  }

  // Every panel request is also served to the popout window, so both answer the same way.
  const served = new Map<string, (input: any) => unknown>()
  const handle = ((name: string, handler: (input: any) => unknown) => {
    served.set(name, handler)
    return orca.panels.handle(name as never, handler as never)
  }) as typeof orca.panels.handle

  handle('activity.history', async ({ limit }) => {
    await loadHistory()
    await scanTranscripts()
    const n = Math.max(1, Math.min(limit ?? 500, PAGE))
    const events = history.slice(-n)
    return { events, now: Date.now(), rev, sessions: await sessionsFor(events) }
  })

  handle('activity.since', async ({ rev: since }) => {
    await loadHistory()
    await scanTranscripts()
    // Answers are capped at 1 MiB: hand out at most PAGE calls, oldest change first, and a
    // cursor to continue from (`more` says another page is waiting).
    const changed = since >= rev ? [] : history.filter((a) => (a.rev ?? 0) > since).sort((x, y) => (x.rev ?? 0) - (y.rev ?? 0))
    const events = changed.slice(0, PAGE)
    const more = changed.length > PAGE
    const recent = history.filter((a) => a.t > Date.now() - 6 * 3600_000)
    return { events, now: Date.now(), rev: more ? (events[events.length - 1].rev ?? rev) : rev, more, sessions: await sessionsFor(recent) }
  })

  handle('activity.clear', async () => {
    await loadHistory()
    history = []
    byId.clear()
    open.clear()
    await orca.storage.set(HISTORY_KEY, [])
    return { ok: true as const }
  })

  handle('integrations.list', async () => ({ integrations: integrationInfo() }))

  // The plugin's options, for the pop-out window, which has no Orca frame to read them from.
  const SETTING_KEYS = new Set(['untouchedFiles', 'effects', 'folderSize', 'kubernetes', 'hiddenClusters', 'orca'])
  handle('settings.read', async () => {
    const values: Record<string, JsonValue> = {}
    for (const key of SETTING_KEYS) values[key] = (await orca.settings.get(key)) ?? null
    return { values }
  })
  handle('settings.write', async ({ key, value }) => {
    if (!SETTING_KEYS.has(key)) throw Object.assign(new Error(`no setting ${key}`), { code: 'not_permitted' })
    await orca.settings.set(key, value)
    return { ok: true as const }
  })

  handle('workspaces.get', async () => ({ workspaces: await listWorkspaces(true) }))

  handle('tree.get', async ({ root }) => listTree(root))

  handle('agent.open', async ({ terminalId, sessionId, workspaceId }) => openAgent(terminalId, sessionId, workspaceId))

  // The window has no Orca frame, so the host calls the panel makes itself are made from here.
  const HOST_CALLS = new Set(['agents.list', 'workspace.readContext'])
  const popout = createPopout(
    panelDir(),
    served,
    async (method, params) => {
      if (!HOST_CALLS.has(method)) throw Object.assign(new Error(`host call ${method} is not served`), { code: 'not_permitted' })
      return orca.host.call(method as 'agents.list', (params ?? {}) as never)
    },
    {
      load: async () => (await orca.storage.get(POPOUT_KEY)) as Address | null,
      save: async (address) => void (await orca.storage.set(POPOUT_KEY, address))
    }
  )
  stopPopout = () => popout.close()
  void popout.resume()
  orca.panels.handle('window.popout', async () => ({ url: await popout.url() }))

  /**
   * Show an agent's conversation. Terminal agents get their pane focused. A session known only by
   * id is looked up among the agents Orca lists (the session's own workspace first) to find its
   * terminal. Orca chat sessions have no terminal and no API to open their chat, so their workspace
   * is shown instead.
   */
  async function openAgent(terminalId?: string, sessionId?: string, workspaceId?: string): Promise<OpenResult> {
    const why = (error: unknown) => String((error as { code?: string })?.code ?? error)
    const session = sessionId ? (await listSessions()).get(sessionId) : undefined
    const home = workspaceId || session?.workspaceId
    if (!terminalId && sessionId) {
      const places = [...new Set([home, ...(await listWorkspaces()).map((w) => w.id)].filter((id): id is string => !!id))]
      for (const id of places) {
        try {
          const { agents } = await orca.host.call('agents.list', { workspaceId: id })
          const hit = agents.find((a) => a.sessionId === sessionId && a.terminalId)
          if (hit?.terminalId) {
            terminalId = hit.terminalId
            break
          }
        } catch {
          // A workspace that went away, or one on a host that can't be asked: try the next.
        }
      }
    }
    let reason = ''
    if (terminalId) {
      try {
        const { focused } = await orca.host.call('terminal.focus', { terminalId })
        if (focused) return { shown: 'terminal' }
        reason = 'Orca did not move to the terminal'
      } catch (error) {
        reason = why(error)
        orca.log(`terminal.focus failed: ${reason}`)
      }
    }
    if (home) {
      try {
        await orca.host.call('workspace.open', { workspaceId: home })
        return { shown: 'workspace', ...(reason ? { reason } : {}) }
      } catch (error) {
        reason = why(error)
        orca.log(`workspace.open failed: ${reason}`)
      }
    }
    return { shown: 'none', reason: reason || 'no terminal or workspace is known for this agent' }
  }
}

/** A path git can be asked about: relative, inside the workspace, no `..`. */
function checkable(p: string): boolean {
  return !!p && p !== '.' && !p.startsWith('/') && !/^[A-Za-z]:\//.test(p) && !p.split('/').includes('..') && !p.startsWith('‹')
}

/** Which of `paths` (relative to `root`) git ignores. Empty when `root` is not a local repo. */
async function gitIgnored(root: string, paths: string[]): Promise<Set<string>> {
  if (!paths.length) return new Set()
  try {
    const fs: any = await import('node:fs')
    const cp: any = await import('node:child_process')
    if (!fs.existsSync(root)) return new Set()
    return await new Promise<Set<string>>((resolve) => {
      let out = ''
      let done = false
      const finish = (set: Set<string>) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(set)
      }
      // Tracked files are never reported, even if a pattern matches them: what we want.
      const child = cp.spawn('git', ['check-ignore', '--stdin', '-z'], { cwd: root, windowsHide: true })
      const timer = setTimeout(() => {
        child.kill()
        finish(new Set())
      }, 8000)
      child.stdout.on('data', (d: unknown) => (out += String(d)))
      child.on('error', () => finish(new Set()))
      // Exit 0: some ignored, 1: none, 128: not a repo or a bad path (treat as none).
      child.on('close', () => finish(new Set(out.split('\0').filter(Boolean))))
      child.stdin.on('error', () => {})
      child.stdin.end(paths.join('\0') + '\0')
    })
  } catch {
    return new Set()
  }
}

/** The workspace's files: `git ls-files`, else a bounded directory walk. Local folders only. */
async function listTree(root: string): Promise<{ files: string[]; truncated: boolean; error?: string }> {
  if (!root) return { files: [], truncated: false, error: 'no root' }
  try {
    // Node built-ins, loaded lazily so a host without them only loses the tree skeleton.
    const fs: any = await import('node:fs')
    const cp: any = await import('node:child_process')
    if (!fs.existsSync(root)) return { files: [], truncated: false, error: 'not on this machine' }
    const git = await new Promise<string | null>((resolve) => {
      cp.execFile(
        'git',
        ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 8000, windowsHide: true },
        (error: unknown, stdout: string) => resolve(error ? null : stdout)
      )
    })
    if (git !== null) {
      const all = git.split('\0').filter(Boolean)
      return { files: all.slice(0, TREE_MAX), truncated: all.length > TREE_MAX }
    }
    const path: any = await import('node:path')
    const files: string[] = []
    const skip = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'target', '.venv', '__pycache__'])
    const walk = (dir: string, rel: string, depth: number): void => {
      if (files.length >= TREE_MAX || depth > 8) return
      let entries: any[] = []
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (files.length >= TREE_MAX) return
        if (e.name.startsWith('.') && e.name !== '.github') continue
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) {
          if (!skip.has(e.name)) walk(path.join(dir, e.name), r, depth + 1)
        } else files.push(r)
      }
    }
    walk(root, '', 0)
    return { files, truncated: files.length >= TREE_MAX }
  } catch (error) {
    return { files: [], truncated: false, error: String(error) }
  }
}

/** panel/, next to this file's folder. */
function panelDir(): string {
  const url = new URL('../panel/', import.meta.url)
  return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1')
}

/** Local file access for integrations: small text files and folder listings, nothing else. */
let envPromise: Promise<Env> | null = null
function localEnv(): Promise<Env> {
  envPromise ??= (async () => {
    const fs: any = await import('node:fs')
    const os: any = await import('node:os')
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    return {
      home: String(os.homedir()).replace(/\\/g, '/'),
      env: proc?.env ?? {},
      async readText(path: string) {
        try {
          const st = await fs.promises.stat(path)
          if (!st.isFile() || st.size > 256 * 1024) return null
          return String(await fs.promises.readFile(path, 'utf8'))
        } catch {
          return null
        }
      },
      async list(dir: string) {
        try {
          const entries = await fs.promises.readdir(dir, { withFileTypes: true })
          return entries.slice(0, 500).map((e: any) => (e.isDirectory() ? `${e.name}/` : String(e.name)))
        } catch {
          return null
        }
      }
    }
  })()
  return envPromise
}
