// Tails coding-agent transcripts on disk, so agents Orca's tool hooks never see still show up:
// Orca chat sessions, agents started outside Orca, and work done before the plugin was enabled.
// Only tool names, tool inputs, timestamps, cwd and session ids are taken; message text is ignored.

export interface TranscriptCall {
  phase: 'start' | 'end'
  t: number
  id: string
  agent: 'claude' | 'codex'
  sessionId: string
  /** Subagent transcript: its own agent, linked to the parent session. */
  subagent?: string
  tool?: string
  input?: unknown
  cwd?: string
}

type Ctx = { sessionId: string; subagent?: string; cwd?: string; agent: 'claude' | 'codex' }

const time = (iso: unknown): number => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : Date.now()
}

/** One line of a Claude Code transcript (`~/.claude/projects/<dir>/<session>.jsonl`). */
export function parseClaudeLine(line: string, ctx: Ctx): TranscriptCall[] {
  if (!line.includes('"tool_use') && !line.includes('"tool_result')) return []
  let entry: any
  try {
    entry = JSON.parse(line)
  } catch {
    return []
  }
  // Tool calls live in assistant and user messages. Other entries (`api-request-blob`) repeat
  // earlier calls without a cwd, so they would show up again, unplaced.
  if (entry?.type !== 'assistant' && entry?.type !== 'user') return []
  const content = entry?.message?.content
  if (!Array.isArray(content)) return []
  const t = time(entry.timestamp)
  const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId : ctx.sessionId
  if (typeof entry.cwd === 'string') ctx.cwd = entry.cwd
  const out: TranscriptCall[] = []
  for (const block of content) {
    if (block?.type === 'tool_use' && typeof block.id === 'string') {
      out.push({
        phase: 'start',
        t,
        id: block.id,
        agent: 'claude',
        sessionId,
        subagent: ctx.subagent,
        tool: String(block.name ?? 'tool'),
        input: block.input ?? {},
        cwd: ctx.cwd
      })
    } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
      out.push({ phase: 'end', t, id: block.tool_use_id, agent: 'claude', sessionId, subagent: ctx.subagent })
    }
  }
  return out
}

/** One line of a Codex CLI rollout (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`). */
export function parseCodexLine(line: string, ctx: Ctx): TranscriptCall[] {
  let entry: any
  try {
    entry = JSON.parse(line)
  } catch {
    return []
  }
  const p = entry?.payload
  if (!p) return []
  const t = time(entry.timestamp)
  if (entry.type === 'session_meta') {
    if (typeof p.id === 'string') ctx.sessionId = p.id
    if (typeof p.cwd === 'string') ctx.cwd = p.cwd
    return []
  }
  if (entry.type === 'turn_context' && typeof p.cwd === 'string') {
    ctx.cwd = p.cwd
    return []
  }
  if (entry.type !== 'response_item') return []
  if ((p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') && p.call_id) {
    let input: unknown = p.input ?? p.action ?? {}
    if (typeof p.arguments === 'string') {
      try {
        input = JSON.parse(p.arguments)
      } catch {
        input = { input: p.arguments }
      }
    }
    return [
      {
        phase: 'start',
        t,
        id: String(p.call_id),
        agent: 'codex',
        sessionId: ctx.sessionId,
        tool: String(p.name ?? (p.type === 'local_shell_call' ? 'shell' : 'tool')),
        input,
        cwd: ctx.cwd
      }
    ]
  }
  if ((p.type === 'function_call_output' || p.type === 'custom_tool_call_output') && p.call_id) {
    return [{ phase: 'end', t, id: String(p.call_id), agent: 'codex', sessionId: ctx.sessionId }]
  }
  return []
}

type Tracked = { offset: number; partial: string; ctx: Ctx; mtime: number }

export interface TailerOptions {
  /** Look this far back on first sight of a file. */
  backfillMs: number
  /** Read at most this much of an existing file's end on first sight. */
  backfillBytes: number
  /** Override where transcripts are looked for (tests). */
  roots?: { claude: string[]; codex: string }
}

/** Finds transcript files and returns tool calls appended since the last scan. */
export class TranscriptTailer {
  private files = new Map<string, Tracked>()
  private lastDiscover = 0
  private fs: any = null
  private path: any = null
  private os: any = null
  private claudeRoots: string[] = []
  private codexRoot = ''
  private started = Date.now()

  constructor(
    private readonly opts: TailerOptions,
    private readonly log: (m: string) => void = () => {}
  ) {}

  private async init(): Promise<boolean> {
    if (this.fs) return true
    try {
      this.fs = await import('node:fs')
      this.path = await import('node:path')
      this.os = await import('node:os')
    } catch (error) {
      this.log(`transcripts unavailable: ${String(error)}`)
      return false
    }
    const home: string = this.os.homedir()
    const env = (globalThis as any).process?.env ?? {}
    const platform = (globalThis as any).process?.platform
    const roots = new Set<string>([this.path.join(env.CLAUDE_CONFIG_DIR || this.path.join(home, '.claude'), 'projects')])
    const appData =
      platform === 'win32'
        ? env.APPDATA || this.path.join(home, 'AppData', 'Roaming')
        : platform === 'darwin'
          ? this.path.join(home, 'Library', 'Application Support')
          : env.XDG_CONFIG_HOME || this.path.join(home, '.config')
    // Orca keeps a Claude config home per managed account: <appData>/orca/claude-profiles/<id>/home.
    for (const name of ['orca', 'Orca']) {
      const profiles = this.path.join(appData, name, 'claude-profiles')
      for (const id of this.readdir(profiles)) roots.add(this.path.join(profiles, id, 'home', 'projects'))
    }
    this.claudeRoots = this.opts.roots?.claude ?? [...roots]
    this.codexRoot = this.opts.roots?.codex ?? this.path.join(env.CODEX_HOME || this.path.join(home, '.codex'), 'sessions')
    return true
  }

  private readdir(dir: string): string[] {
    try {
      return this.fs.readdirSync(dir)
    } catch {
      return []
    }
  }

  private consider(file: string, agent: 'claude' | 'codex', now: number, subagent?: string): void {
    if (this.files.has(file)) return
    let st: any
    try {
      st = this.fs.statSync(file)
    } catch {
      return
    }
    if (!st.isFile() || st.mtimeMs < now - this.opts.backfillMs) return
    const base = this.path.basename(file, '.jsonl')
    const sessionId = subagent ? this.path.basename(this.path.dirname(this.path.dirname(file))) : base
    this.files.set(file, {
      offset: Math.max(0, st.size - this.opts.backfillBytes),
      partial: '',
      ctx: { sessionId, subagent, agent },
      mtime: 0
    })
  }

  private discover(now: number): void {
    for (const root of this.claudeRoots) {
      for (const project of this.readdir(root)) {
        const dir = this.path.join(root, project)
        for (const name of this.readdir(dir)) {
          if (name.endsWith('.jsonl')) this.consider(this.path.join(dir, name), 'claude', now)
          else if (/^[0-9a-f-]{36}$/i.test(name)) {
            const subs = this.path.join(dir, name, 'subagents')
            for (const s of this.readdir(subs)) {
              if (s.endsWith('.jsonl')) this.consider(this.path.join(subs, s), 'claude', now, s.replace(/\.jsonl$/, ''))
            }
          }
        }
      }
    }
    // Codex: only the day folders the backfill window can reach.
    for (let d = 0; d * 86_400_000 <= this.opts.backfillMs + 86_400_000; d++) {
      const day = new Date(now - d * 86_400_000)
      const dir = this.path.join(this.codexRoot, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'))
      for (const name of this.readdir(dir)) if (name.endsWith('.jsonl')) this.consider(this.path.join(dir, name), 'codex', now)
    }
  }

  /** New tool calls since the last scan, oldest first. */
  async scan(): Promise<TranscriptCall[]> {
    if (!(await this.init())) return []
    const now = Date.now()
    if (now - this.lastDiscover > 4000) {
      this.lastDiscover = now
      this.discover(now)
    }
    const out: TranscriptCall[] = []
    const cutoff = this.started - this.opts.backfillMs
    for (const [file, tr] of this.files) {
      let st: any
      try {
        st = this.fs.statSync(file)
      } catch {
        this.files.delete(file)
        continue
      }
      if (st.size < tr.offset) tr.offset = 0 // rewritten
      if (st.size === tr.offset) {
        if (st.mtimeMs < now - this.opts.backfillMs) this.files.delete(file)
        continue
      }
      const firstRead = tr.mtime === 0
      const length = Math.min(st.size - tr.offset, 16 * 1024 * 1024)
      let text = ''
      try {
        const fd = this.fs.openSync(file, 'r')
        try {
          const buf = new Uint8Array(length)
          const read = this.fs.readSync(fd, buf, 0, length, tr.offset)
          text = new TextDecoder().decode(buf.subarray(0, read))
          tr.offset += read
        } finally {
          this.fs.closeSync(fd)
        }
      } catch (error) {
        this.log(`read ${file}: ${String(error)}`)
        continue
      }
      tr.mtime = st.mtimeMs
      const lines = (tr.partial + text).split('\n')
      tr.partial = lines.pop() ?? ''
      // Starting mid-file: the first line is a fragment.
      if (firstRead && tr.offset - length > 0) lines.shift()
      const parse = tr.ctx.agent === 'codex' ? parseCodexLine : parseClaudeLine
      for (const line of lines) {
        if (!line) continue
        for (const call of parse(line, tr.ctx)) if (call.t >= cutoff) out.push(call)
      }
    }
    return out.sort((a, b) => a.t - b.t)
  }
}
