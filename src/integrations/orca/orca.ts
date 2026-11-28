// Orca itself: what agents do to Orca through its CLI. Worktrees they create or remove, terminals
// they send to, messages to other agents, plugins they load, automations, browser tabs and apps
// they drive. Keys are `orca:Orca/<area>/<name>`, so it all sits on one "◈ Orca" island. Like the
// other integrations it works from the command text, reading at most a plugin's manifest.
import type { Op, Touch } from '../../protocol'
import { commandSegments } from '../../extract'
import { joinPath, part, type Flags } from '../args'
import type { Env, Found, Integration, ToolCall } from '../types'

const ROOT = 'orca:Orca'

// Flags that never take a value; every other `--flag` takes the next word, as Orca's CLI does.
const BOOLEAN_FLAGS = new Set(['--json', '--focus', '--help', '-h', '--approve', '--all', '--force', '-f', '-y', '--yes', '--watch', '--no-focus', '--quiet'])

function parse(args: string[]): { pos: string[]; flags: Flags } {
  const flags: Flags = new Map()
  const pos: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') break
    if (a.length > 1 && a.startsWith('-')) {
      const eq = a.indexOf('=')
      const [k, v] =
        eq > 1 ? [a.slice(0, eq), a.slice(eq + 1)] : !BOOLEAN_FLAGS.has(a) && i + 1 < args.length && !args[i + 1].startsWith('-') ? [a, args[++i]] : [a, '']
      ;(flags.get(k) ?? flags.set(k, []).get(k)!).push(v)
    } else pos.push(a)
  }
  return { pos, flags }
}

/** `path:C:/x/worktrees/fix-bug` -> fix-bug, `orca_session_id:bce615f6-…` -> bce615f6. */
export function cleanName(value: string): string {
  let s = value.trim().replace(/^(path|id|name|branch|orca_session_id|session|terminal|handle|page|worktree|task|msg|repo):/i, '')
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).host
    } catch {
      return s.slice(0, 40)
    }
  }
  if (/[\\/]/.test(s)) s = s.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ?? s
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s)) s = s.slice(0, 8)
  return s.slice(0, 40)
}

interface Area {
  area: string
  /** verb -> what it does to the thing it names */
  verbs: Record<string, Op>
  /** Flags that name the thing, most telling first. */
  names: string[]
  /** Else the first word after the verb names it. */
  positional?: boolean
}

const AREAS: Record<string, Area> = {
  worktree: {
    area: 'worktrees',
    verbs: { create: 'write', rm: 'delete', remove: 'delete', set: 'edit', activate: 'edit', show: 'read', current: 'read', list: 'search', ps: 'search' },
    names: ['--worktree', '--name', '--branch'],
    positional: true
  },
  terminal: {
    area: 'terminals',
    verbs: {
      create: 'write',
      send: 'edit',
      rename: 'edit',
      'set-pane-title': 'edit',
      close: 'delete',
      kill: 'delete',
      read: 'read',
      show: 'read',
      wait: 'read',
      list: 'search'
    },
    names: ['--terminal', '--title', '--name']
  },
  agent: {
    area: 'agents',
    verbs: { launch: 'write', read: 'read', show: 'read', list: 'search', installed: 'search' },
    names: ['--session', '--id', '--name', '--agent'],
    positional: true
  },
  automations: {
    area: 'automations',
    verbs: { create: 'write', edit: 'edit', run: 'edit', remove: 'delete', show: 'read', runs: 'read', list: 'search' },
    names: ['--id', '--name', '--automation'],
    positional: true
  },
  repo: {
    area: 'repos',
    verbs: { add: 'write', set: 'edit', hide: 'edit', unhide: 'edit', 'set-base-ref': 'edit', show: 'read', list: 'search', 'search-refs': 'search' },
    names: ['--repo', '--path', '--name'],
    positional: true
  },
  project: {
    area: 'projects',
    verbs: {
      'setup-existing-folder': 'write',
      'setup-clone': 'write',
      'setup-create': 'write',
      'setup-update': 'edit',
      'setup-delete': 'delete',
      list: 'search',
      setups: 'search'
    },
    names: ['--project', '--name']
  },
  tab: {
    area: 'browser',
    verbs: { create: 'write', close: 'delete', switch: 'edit', show: 'read', current: 'read', annotations: 'read', list: 'search' },
    names: ['--url', '--page']
  },
  computer: {
    area: 'apps',
    verbs: {
      'launch-app': 'write',
      click: 'edit',
      scroll: 'edit',
      drag: 'edit',
      'type-text': 'edit',
      'press-key': 'edit',
      hotkey: 'edit',
      'paste-text': 'edit',
      'set-value': 'edit',
      'perform-secondary-action': 'edit',
      'get-app-state': 'read',
      'list-windows': 'read',
      wait: 'read',
      'list-apps': 'search'
    },
    names: ['--app', '--bundle-id', '--name']
  }
}

// Browser commands that sit at the top level (`orca goto --url …`, `orca click --element @e3`).
const BROWSER_ACTIONS: Record<string, Op> = {
  goto: 'edit',
  click: 'edit',
  fill: 'edit',
  type: 'edit',
  select: 'edit',
  hover: 'edit',
  keypress: 'edit',
  scroll: 'edit',
  back: 'edit',
  reload: 'edit',
  check: 'edit',
  uncheck: 'edit',
  focus: 'edit',
  clear: 'edit',
  drag: 'edit',
  upload: 'edit',
  snapshot: 'read',
  screenshot: 'read',
  eval: 'read',
  wait: 'read'
}

const PLUGIN_VERBS: Record<string, Op> = {
  install: 'write',
  create: 'write',
  uninstall: 'delete',
  update: 'edit',
  enable: 'edit',
  disable: 'edit',
  restart: 'edit',
  logs: 'read',
  shot: 'read',
  inspect: 'read',
  test: 'read',
  check: 'read',
  validate: 'read',
  open: 'read',
  types: 'read',
  'release-entry': 'read',
  list: 'search',
  catalog: 'search'
}
const PLUGIN_DEV_VERBS: Record<string, Op> = {
  load: 'edit',
  reload: 'edit',
  watch: 'edit',
  unload: 'delete',
  request: 'read',
  emit: 'read',
  hook: 'read',
  inspect: 'read'
}

// orchestration <verb>: [area, op, flags that name it]
const ORCHESTRATION: Record<string, [string, Op, string[]]> = {
  send: ['agents', 'write', ['--to']],
  ask: ['agents', 'write', ['--to']],
  reply: ['messages', 'write', ['--id']],
  check: ['messages', 'search', []],
  inbox: ['messages', 'search', []],
  'task-create': ['tasks', 'write', ['--title', '--name', '--id']],
  'task-update': ['tasks', 'edit', ['--task', '--id']],
  'task-list': ['tasks', 'search', []],
  dispatch: ['tasks', 'edit', ['--task', '--id']],
  'dispatch-show': ['tasks', 'read', ['--task', '--id']],
  'worker-start': ['agents', 'write', ['--name', '--task', '--agent']],
  'worker-stop': ['agents', 'delete', ['--dispatch', '--worker', '--id']],
  'worker-abandon': ['agents', 'delete', ['--dispatch', '--worker', '--id']],
  'worker-read': ['agents', 'read', ['--dispatch', '--worker', '--id']],
  'worker-show': ['agents', 'read', ['--dispatch', '--worker', '--id']],
  'worker-list': ['agents', 'search', []],
  deny: ['agents', 'edit', ['--dispatch', '--worker', '--id']],
  'gate-create': ['gates', 'write', ['--title', '--task', '--id']],
  'gate-resolve': ['gates', 'edit', ['--gate', '--id']],
  'gate-list': ['gates', 'search', []],
  'run-create': ['runs', 'write', ['--name', '--title']],
  'run-show': ['runs', 'read', ['--run', '--id']],
  'run-list': ['runs', 'search', []]
}

const first = (flags: Flags, names: string[]) => {
  for (const n of names) {
    const v = flags.get(n)?.find(Boolean)
    if (v) return v
  }
  return undefined
}

/** A plugin as named on the command line: an id (`local.agent-visualization`) or its folder. */
async function pluginName(target: string | undefined, cwd: string, env: Env, files: Touch[]): Promise<string | undefined> {
  if (!target) return undefined
  if (target === '.' || /[\\/]/.test(target)) {
    const manifest = joinPath(cwd, `${target}/orca-plugin.json`)
    const text = await env.readText(manifest)
    const id = text ? /"id"\s*:\s*"([^"]+)"/.exec(text)?.[1] : undefined
    if (id) {
      files.push({ key: manifest, op: 'read' })
      return id
    }
    return cleanName(target === '.' ? cwd : target)
  }
  return target.replace(/^local\./, '')
}

/** What one `orca …` command touched. */
async function orcaCommand(args: string[], call: ToolCall, env: Env): Promise<Found> {
  const { pos, flags } = parse(args)
  const [command, verb] = pos
  const resources: Touch[] = []
  const files: Touch[] = []
  const touch = (area: string, name: string | undefined, op: Op) => {
    // A listing, or a change to something unnamed, touches the area itself.
    if (!name || op === 'search') resources.push({ key: `${ROOT}/${area}`, op: 'search' })
    else resources.push({ key: `${ROOT}/${area}/${part(cleanName(name))}`, op })
  }
  // `--help` asks about the CLI, not about anything in Orca.
  if (!command || flags.has('--help') || flags.has('-h') || verb === 'help') return { resources, files }

  if (command === 'file' && verb) {
    // `orca file open src/a.ts`: Orca opens a file for the person to look at.
    for (const p of pos.slice(2)) files.push({ key: joinPath(call.cwd, p), op: 'read' })
    return { resources, files }
  }
  if (command === 'plugin') {
    const dev = verb === 'dev'
    const sub = dev ? pos[2] : verb
    const op = (dev ? PLUGIN_DEV_VERBS : PLUGIN_VERBS)[sub ?? '']
    if (!op) return { resources, files }
    const target = dev ? pos[3] : pos[2]
    touch('plugins', await pluginName(target, call.cwd, env, files), op)
    return { resources, files }
  }
  if (command === 'orchestration') {
    const rule = ORCHESTRATION[verb ?? '']
    if (rule) touch(rule[0], first(flags, rule[2]), rule[1])
    return { resources, files }
  }
  if (BROWSER_ACTIONS[command]) {
    const url = first(flags, ['--url'])
    touch('browser', url ?? first(flags, ['--page']) ?? 'active tab', BROWSER_ACTIONS[command])
    return { resources, files }
  }
  const area = AREAS[command]
  const op = area?.verbs[verb ?? '']
  if (!area || !op) return { resources, files }
  touch(area.area, first(flags, area.names) ?? (area.positional ? pos[2] : undefined), op)
  return { resources, files }
}

export async function orcaTouches(call: ToolCall, env: Env): Promise<Found> {
  const resources: Touch[] = []
  const files: Touch[] = []
  for (const tokens of commandSegments(call.command ?? '')) {
    const cmd = (tokens[0] ?? '')
      .replace(/^.*[/\\]/, '')
      .replace(/\.(exe|cmd)$/i, '')
      .toLowerCase()
    if (cmd !== 'orca') continue
    const found = await orcaCommand(tokens.slice(1), call, env)
    resources.push(...found.resources)
    files.push(...found.files)
  }
  return { resources, files }
}

export const orca: Integration = {
  info: {
    scheme: 'orca',
    label: 'Orca',
    icon: '◈',
    color: '#c084fc',
    levels: ['', 'area', 'name'],
    kinds: {
      worktrees: '#2dd4bf',
      terminals: '#a3e635',
      agents: '#f9a8d4',
      messages: '#fda4af',
      tasks: '#fde68a',
      gates: '#fbbf24',
      runs: '#fcd34d',
      plugins: '#c4b5fd',
      automations: '#f59e0b',
      repos: '#94a3b8',
      projects: '#cbd5e1',
      browser: '#7dd3fc',
      apps: '#fca5a5'
    }
  },
  matches: (call) => !!call.command && /(^|[\s;&|(/\\])orca(\.exe|\.cmd)?(\s|$)/i.test(call.command),
  extract: orcaTouches
}
