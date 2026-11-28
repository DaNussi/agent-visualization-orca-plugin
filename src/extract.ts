// Pure helpers: work out which files a tool call touches and how. No Orca APIs here.
import type { Op } from './protocol'

export interface Extracted {
  op: Op
  /** Paths as the agent wrote them (absolute or relative), '/'-separated. */
  paths: string[]
  detail?: string
  /** Per path, how it is touched, when that differs between paths (a command that reads one
   * file and writes another); otherwise every path is touched as `op`. */
  ops?: Op[]
  /** The command was started in the background (it keeps running after the call returns). */
  background?: boolean
  /** The full shell command, when the call ran one: integrations read it. */
  command?: string
}

// Keys that describe a non-file tool call in a few words, most telling first: a subagent's task,
// a fetched URL, a web search, a search pattern, a prompt.
const DETAIL_KEYS = ['description', 'url', 'query', 'pattern', 'prompt', 'subject', 'name']

/** A short description of a call from its input, for tools that aren't shell commands. */
function describe(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const o = input as Record<string, unknown>
  for (const k of DETAIL_KEYS) {
    const v = o[k]
    if (typeof v === 'string' && v.trim()) return v.replace(/\s+/g, ' ').trim().slice(0, 80)
  }
  return undefined
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

const PATH_KEYS = new Set([
  'file_path',
  'filepath',
  'filePath',
  'path',
  'notebook_path',
  'target_file',
  'targetFile',
  'file',
  'filename',
  'fileName',
  'dir_path',
  'directory',
  'relative_workspace_path',
  'absolute_path'
])
const PATH_LIST_KEYS = new Set(['paths', 'files', 'file_paths', 'filePaths', 'targets'])
const COMMAND_KEYS = ['command', 'cmd', 'script', 'commandLine']

/** Classify a tool by its name. */
export function opForTool(tool: string): Op {
  const t = tool.toLowerCase()
  if (/(^|[^a-z])(rm|delete|remove|unlink)/.test(t)) return 'delete'
  if (/(multiedit|edit|replace|patch|update|str_replace|notebookedit)/.test(t)) return 'edit'
  if (/(write|create|save|new_file)/.test(t)) return 'write'
  if (/(read|view|cat|open|fetch_file|get_file)/.test(t)) return 'read'
  if (/(grep|glob|search|find|^ls$|list|codebase)/.test(t)) return 'search'
  if (/(bash|shell|exec|command|terminal|powershell|run)/.test(t)) return 'exec'
  return 'other'
}

export function normalizePath(p: string, windows = false): string {
  let s = p
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\\/g, '/')
  if (s.startsWith('file://')) s = decodeURIComponent(s.slice(7)).replace(/^\/([A-Za-z]:)/, '$1')
  // Git Bash style /c/Users -> C:/Users
  const gitBash = windows ? /^\/([a-zA-Z])\/(.*)$/.exec(s) : null
  if (gitBash) s = `${gitBash[1].toUpperCase()}:/${gitBash[2]}`
  if (/^[a-z]:\//.test(s)) s = s[0].toUpperCase() + s.slice(1)
  s = s.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1')
  if (s.startsWith('./')) s = s.slice(2)
  return s
}

function looksLikePath(token: string): boolean {
  if (!token || token.length > 400 || token.length < 2) return false
  if (token.startsWith('-') || token.startsWith('$') || /^\d+([,.]\d+)*[a-z]?$/i.test(token)) return false
  if (/[*?{}<>|;&`()[\]^+$,]/.test(token) || /^[a-z]+:\/\//i.test(token) || token.includes('=')) return false
  if (token === '.' || token === '..' || token === '/dev/null' || /\\[sdwbSDWB.]/.test(token)) return false
  // A slash, or a lowercase extension ("a.ts", not "Endpoint.SUBJECT" or "v1.2").
  return /[/\\]/.test(token) ? !/^\/[^/]*$/.test(token) || /\.[a-z0-9]{1,8}$/.test(token) : /\.[a-z][a-z0-9]{0,7}$/.test(token)
}

/** Commands whose first positional argument is a pattern or script, not a file. */
const PATTERN_FIRST = new Set(['grep', 'rg', 'egrep', 'fgrep', 'ag', 'awk', 'sed', 'select-string', 'sls', 'jq'])

function positional(cmd: string, args: string[]): string[] {
  const out: string[] = []
  let skippedPattern = !PATTERN_FIRST.has(cmd)
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('-')) {
      // -e PATTERN / -f FILE / --regexp PATTERN: the pattern is given, so files start right away.
      if (/^(-e|--regexp|-f|--file|-pattern)$/i.test(a)) {
        skippedPattern = true
        i++
      }
      continue
    }
    if (!skippedPattern) {
      skippedPattern = true
      continue
    }
    out.push(a)
  }
  return out
}

const READ_CMDS = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'bat',
  'sed',
  'awk',
  'grep',
  'rg',
  'wc',
  'diff',
  'type',
  'get-content',
  'gc',
  'select-string',
  'sls',
  'nl',
  'jq',
  'file',
  'stat',
  'node',
  'python',
  'python3'
])
const SEARCH_CMDS = new Set(['ls', 'find', 'tree', 'dir', 'get-childitem', 'gci', 'fd'])
const DELETE_CMDS = new Set(['rm', 'del', 'rmdir', 'remove-item', 'unlink', 'erase'])
const WRITE_CMDS = new Set(['touch', 'mkdir', 'cp', 'mv', 'tee', 'new-item', 'set-content', 'out-file', 'copy-item', 'move-item'])

function tokenize(segment: string): string[] {
  const tokens: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(segment))) tokens.push(m[1] ?? m[2] ?? m[3])
  return tokens
}

// How strongly an op changes a file: a path touched several ways keeps the strongest.
export const STRENGTH: Record<Op, number> = { delete: 5, write: 4, edit: 3, read: 2, search: 1, exec: 0, other: 0 }

/**
 * A command line split into its simple commands (at `&&`, `||`, `;`, `|` and newlines), each as
 * tokens with redirects and leading `sudo` / `env` / `VAR=x` removed. Heredoc bodies are dropped.
 */
export function commandSegments(command: string): string[][] {
  const body = command.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\1\b/g, '')
  const out: string[][] = []
  for (const raw of body.split(/&&|\|\||;|\||\n/)) {
    // `2>&1` first (its target is a stream, not a word), then `> file`, `>> file`, `< file`.
    const tokens = tokenize(raw.replace(/\d?[<>]&\d?/g, '').replace(/\d?[<>]{1,2}\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g, ''))
    let i = 0
    while (i < tokens.length && /^(sudo|env|time|nohup|\w+=\S*)$/.test(tokens[i])) i++
    if (i < tokens.length) out.push(tokens.slice(i))
  }
  return out
}

/** Best-effort file extraction from a shell command line, with how each path is touched. */
export function fromCommand(command: string): { op: Op; paths: string[]; ops: Op[] } {
  const reads: string[] = []
  const writes: string[] = []
  const edits: string[] = []
  const deletes: string[] = []
  const searches: string[] = []
  // Heredoc bodies are content, not arguments.
  const body = command.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\1\b/g, '')
  for (const raw of body.split(/&&|\|\||;|\||\n/)) {
    const segment = raw.trim()
    if (!segment) continue
    for (const m of segment.matchAll(/(?:^|\s)\d?(>{1,2})\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
      const target = m[2].replace(/^['"]|['"]$/g, '')
      // "> file" replaces it, ">> file" appends to it.
      if (looksLikePath(target) && !target.startsWith('&')) (m[1] === '>>' ? edits : writes).push(target)
    }
    // "< file" feeds it to the command.
    for (const m of segment.matchAll(/(?:^|\s)<\s*("[^"]+"|'[^']+'|[^\s;&|<]+)/g)) {
      const source = m[1].replace(/^['"]|['"]$/g, '')
      if (looksLikePath(source)) reads.push(source)
    }
    const tokens = tokenize(segment.replace(/\d?>{1,2}\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g, ''))
    let i = 0
    while (i < tokens.length && /^(sudo|env|time|nohup|\w+=\S*)$/.test(tokens[i])) i++
    if (tokens[i] === 'cd') continue
    const cmd = (tokens[i] ?? '')
      .toLowerCase()
      .replace(/^.*[/\\]/, '')
      .replace(/\.exe$/, '')
    // After a search's pattern, a bare word ("backend") is a folder to search.
    const bareOk = PATTERN_FIRST.has(cmd) || SEARCH_CMDS.has(cmd)
    const args = positional(cmd, tokens.slice(i + 1)).filter((a) => looksLikePath(a) || (bareOk && /^[A-Za-z_][\w.-]*$/.test(a)))
    const inPlace = (cmd === 'sed' || cmd === 'perl') && tokens.slice(i + 1).some((t) => /^-\w*i/.test(t) || t === '--in-place')
    if (inPlace) edits.push(...args)
    else if (DELETE_CMDS.has(cmd)) deletes.push(...args)
    else if (WRITE_CMDS.has(cmd)) {
      if ((cmd === 'cp' || cmd === 'mv' || cmd === 'copy-item' || cmd === 'move-item') && args.length > 1) {
        reads.push(...args.slice(0, -1))
        writes.push(args[args.length - 1])
        if (cmd.startsWith('m')) deletes.push(...args.slice(0, -1))
      } else writes.push(...args)
    } else if (SEARCH_CMDS.has(cmd)) searches.push(...args)
    else if (READ_CMDS.has(cmd)) reads.push(...args)
    else if (cmd === 'git' || cmd === 'npm' || cmd === 'npx' || cmd === 'pnpm' || cmd === 'yarn') continue
    else reads.push(...args.filter((a) => /\.[A-Za-z0-9]{1,8}$/.test(a)))
  }
  // One entry per path, keeping the strongest way it was touched (a moved file is deleted, etc.).
  const byPath = new Map<string, Op>()
  const add = (list: string[], op: Op) => {
    for (const p of list) if (STRENGTH[op] > STRENGTH[byPath.get(p) ?? 'other']) byPath.set(p, op)
  }
  add(writes, 'write')
  add(deletes, 'delete')
  add(edits, 'edit')
  add(reads, 'read')
  add(searches, 'search')
  const paths = [...byPath.keys()]
  const ops = [...byPath.values()]
  const op = ops.reduce<Op>((best, o) => (STRENGTH[o] > STRENGTH[best] ? o : best), 'exec')
  return { op, paths, ops }
}

/** Files named by a Codex / unified apply_patch body. */
export function fromPatch(text: string): { op: Op; paths: string[] } | null {
  const paths: string[] = []
  let op: Op = 'edit'
  for (const m of text.matchAll(/^\*\*\* (Update|Add|Delete) File: (.+)$/gm)) {
    paths.push(m[2].trim())
    if (m[1] === 'Add' && op === 'edit') op = 'write'
    if (m[1] === 'Delete') op = 'delete'
  }
  for (const m of text.matchAll(/^\*\*\* Move to: (.+)$/gm)) paths.push(m[1].trim())
  if (!paths.length) {
    for (const m of text.matchAll(/^\+\+\+ (?:b\/)?(.+)$/gm)) if (m[1] !== '/dev/null') paths.push(m[1].trim())
  }
  return paths.length ? { op, paths } : null
}

function collect(value: Json, out: { paths: string[]; strings: string[]; commands: string[] }, depth: number): void {
  if (depth > 4 || value === null) return
  if (typeof value === 'string') {
    out.strings.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const v of value) collect(v, out, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  for (const [key, v] of Object.entries(value)) {
    if (PATH_KEYS.has(key) && typeof v === 'string') out.paths.push(v)
    else if (PATH_LIST_KEYS.has(key) && Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'string') out.paths.push(item)
        else if (item && typeof item === 'object' && !Array.isArray(item)) collect(item, out, depth + 1)
      }
    } else if (COMMAND_KEYS.includes(key)) {
      if (typeof v === 'string') out.commands.push(v)
      else if (Array.isArray(v)) {
        const parts = v.filter((x): x is string => typeof x === 'string')
        // ["bash", "-lc", "real command"] -> the real command
        out.commands.push(parts.length >= 3 && /^-\w*c$/.test(parts[1]) ? parts.slice(2).join(' ') : parts.join(' '))
      }
    } else collect(v, out, depth + 1)
  }
}

/** Which files a tool call touches, and how. */
export function extract(tool: string, input: unknown, options: { windows?: boolean } = {}): Extracted {
  const out = { paths: [] as string[], strings: [] as string[], commands: [] as string[] }
  if (typeof input === 'string') out.strings.push(input)
  else collect((input ?? null) as Json, out, 0)

  let op = opForTool(tool)
  const paths: string[] = [...out.paths]
  const pathOps = new Map<string, Op>() // per path, when a command says how each is touched
  let detail: string | undefined
  const command = out.commands.length ? out.commands.join(' && ') : undefined

  for (const s of out.strings) {
    if (s.includes('*** Begin Patch') || /^\*\*\* (Update|Add|Delete) File:/m.test(s) || /^\+\+\+ /m.test(s)) {
      const patch = fromPatch(s)
      if (patch) {
        paths.push(...patch.paths)
        op = patch.op
      }
    }
  }
  if (command) {
    detail = command.replace(/\s+/g, ' ').slice(0, 80)
    const fromCmd = fromCommand(command)
    if (op === 'exec' || op === 'other' || !paths.length) {
      paths.push(...fromCmd.paths)
      fromCmd.paths.forEach((p, i) => pathOps.set(p, fromCmd.ops[i]))
      if (op === 'exec' || op === 'other') op = fromCmd.op
    }
  }
  const seen = new Set<string>()
  const unique: string[] = []
  const ops: Op[] = []
  for (const p of paths) {
    const n = normalizePath(p, options.windows)
    if (n && !seen.has(n)) {
      seen.add(n)
      unique.push(n)
      ops.push(pathOps.get(p) ?? op)
    }
  }
  const mixed = ops.slice(0, 24).some((o) => o !== op)
  if (!unique.length && op !== 'exec' && op !== 'search' && op !== 'other' && !detail) op = 'other'
  detail ??= describe(input)
  const background = typeof input === 'object' && input !== null && (input as Record<string, unknown>).run_in_background === true
  return {
    op,
    paths: unique.slice(0, 24),
    detail,
    ...(mixed ? { ops: ops.slice(0, 24) } : {}),
    ...(background ? { background } : {}),
    ...(command ? { command } : {})
  }
}

/** Is `p` absolute (POSIX, Windows drive or UNC)? */
export function isAbsolute(p: string): boolean {
  return p.startsWith('/') || /^[A-Za-z]:\//.test(p) || p.startsWith('//')
}

/** Resolve `p` against the longest matching workspace root. */
export function resolveRoot(
  p: string,
  roots: readonly { path: string; name: string }[],
  fallbackRoot: { path: string; name: string } | null
): { root: string; ws: string; rel: string } {
  if (isAbsolute(p)) {
    const lower = p.toLowerCase()
    let best: { path: string; name: string } | null = null
    for (const r of roots) {
      const rp = r.path.toLowerCase()
      if ((lower === rp || lower.startsWith(rp + '/')) && (!best || r.path.length > best.path.length)) best = r
    }
    if (best) return { root: best.path, ws: best.name, rel: p.slice(best.path.length + 1) || '.' }
    return { root: '', ws: '', rel: p }
  }
  if (fallbackRoot) return { root: fallbackRoot.path, ws: fallbackRoot.name, rel: p }
  return { root: '', ws: '', rel: p }
}

/**
 * A workspace for a folder Orca doesn't list, usually a worktree that has since been removed:
 * the folder (or the nearest of its parents) whose siblings are worktrees of one project joins
 * that project, named "project › folder". Folders next to several projects' worktrees stay unplaced.
 */
export function guessWorkspace(dir: string, known: readonly { path: string; name: string }[]): { path: string; name: string } | null {
  const SEP = ' › '
  const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/')).toLowerCase()
  const byParent = new Map<string, { projects: Set<string>; count: number }>()
  for (const w of known) {
    const project = w.name.includes(SEP) ? w.name.slice(0, w.name.indexOf(SEP)) : w.name
    const parent = parentOf(w.path)
    const seen = byParent.get(parent) ?? { projects: new Set(), count: 0 }
    seen.projects.add(project)
    seen.count++
    byParent.set(parent, seen)
  }
  for (let at = dir.replace(/\/+$/, ''); at.lastIndexOf('/') > 0; at = at.slice(0, at.lastIndexOf('/'))) {
    const parent = parentOf(at)
    const seen = byParent.get(parent)
    if (seen?.projects.size !== 1) continue
    const [project] = seen.projects
    // A folder of worktrees: several of the project's, or one named after it. Not just any
    // folder that happens to hold the project's main checkout.
    if (seen.count < 2 && parent.slice(parent.lastIndexOf('/') + 1) !== project.toLowerCase()) continue
    return { path: at, name: `${project}${SEP}${at.slice(at.lastIndexOf('/') + 1)}` }
  }
  return null
}
