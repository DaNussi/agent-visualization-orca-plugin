// Colours and file types shared by the scene and its renderer.

export const OP_COLORS = {
  read: '#4ea1ff',
  edit: '#ffb020',
  write: '#3ddc84',
  delete: '#ff5c5c',
  search: '#b07cff',
  exec: '#8a93a6',
  other: '#8a93a6'
}

const AGENT_HUES = [188, 322, 42, 138, 268, 12, 88, 220, 300, 160]

export function hash(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

// File types, coloured roughly as code hosts colour languages so they read at a glance.
const TYPES = [
  ['TypeScript', '#3d8fe0', ['ts', 'tsx', 'mts', 'cts']],
  ['JavaScript', '#f1d84b', ['js', 'jsx', 'mjs', 'cjs']],
  ['Python', '#4b8bbe', ['py', 'pyi', 'ipynb']],
  ['Go', '#00add8', ['go', 'mod', 'sum']],
  ['Rust', '#dea584', ['rs']],
  ['Java', '#d2864a', ['java', 'gradle']],
  ['Kotlin', '#a97bff', ['kt', 'kts']],
  ['C#', '#3aa856', ['cs', 'csproj', 'sln']],
  ['C/C++', '#f34b7d', ['c', 'h', 'cc', 'cpp', 'hpp', 'cxx']],
  ['Ruby', '#e0473d', ['rb', 'erb']],
  ['PHP', '#7a86c4', ['php']],
  ['Swift', '#f05138', ['swift']],
  ['HTML', '#e8663d', ['html', 'htm', 'vue', 'svelte', 'astro']],
  ['CSS', '#a074e8', ['css', 'scss', 'sass', 'less']],
  ['Shell', '#89e051', ['sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'bat', 'cmd']],
  ['YAML', '#e8555f', ['yaml', 'yml']],
  ['JSON', '#c9c94b', ['json', 'jsonc', 'json5']],
  ['Config', '#b08b5c', ['toml', 'ini', 'cfg', 'conf', 'env', 'properties', 'xml', 'tf', 'hcl', 'nix', 'cue']],
  ['SQL', '#e3a03a', ['sql', 'prisma']],
  ['Docs', '#9aa4b2', ['md', 'mdx', 'txt', 'rst', 'adoc', 'org']],
  ['Images', '#ff8fc8', ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico']],
  ['Lockfiles', '#6b7380', ['lock']]
]
const BY_EXT = new Map()
for (const [label, color, exts] of TYPES) for (const e of exts) BY_EXT.set(e, { label, color })
const BY_NAME = new Map([
  ['dockerfile', { label: 'Config', color: '#b08b5c' }],
  ['makefile', { label: 'Shell', color: '#89e051' }],
  ['package-lock.json', { label: 'Lockfiles', color: '#6b7380' }],
  ['.gitignore', { label: 'Config', color: '#b08b5c' }]
])

/** The file's type label and colour; unknown extensions get a muted colour of their own. */
export function fileType(name) {
  const lower = name.toLowerCase()
  const named = BY_NAME.get(lower)
  if (named) return named
  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot + 1) : ''
  return BY_EXT.get(ext) ?? { label: ext ? `.${ext}` : 'other', color: `hsl(${hash(ext) % 360} 22% 58%)` }
}

export function agentColor(index) {
  return `hsl(${AGENT_HUES[index % AGENT_HUES.length]} 90% 62%)`
}

// Worktree colours, per project in the order its worktrees show up. Kept apart from the agent
// hues' saturation so a worktree ring doesn't read as an agent.
export const WORKTREE_COLORS = ['#2dd4bf', '#f472b6', '#facc15', '#818cf8', '#a3e635', '#fb923c', '#38bdf8', '#e879f9']

// Tools that run something rather than touch files: shown as satellites around their agent while
// they run. File tools (read, edit, search...) already show as beams to the files.
export const TOOL_KINDS = {
  shell: { label: 'shell', color: '#5eead4', icon: '❯' },
  web: { label: 'web', color: '#7dd3fc', icon: '⊕' },
  agent: { label: 'subagent', color: '#f9a8d4', icon: '◎' },
  mcp: { label: 'MCP', color: '#bef264', icon: '⬡' }
}

/** The kind of process a tool runs (see TOOL_KINDS), or null for a file tool. */
export function toolKind(tool) {
  const t = String(tool).toLowerCase()
  if (/^mcp_/.test(t)) return TOOL_KINDS.mcp
  if (/^(task|agent)$|subagent|spawn_agent/.test(t)) return TOOL_KINDS.agent
  if (/^web|web_?(fetch|search)|http_?request|browser|fetch_?url/.test(t)) return TOOL_KINDS.web
  if (/bash|shell|exec|command|terminal|powershell|^run/.test(t)) return TOOL_KINDS.shell
  return null
}

/** A tool's name for people: "mcp__github__create_pr" -> "github · create_pr". */
export function toolLabel(tool) {
  const m = /^mcp__([^_].*?)__(.+)$/.exec(String(tool))
  return m ? `${m[1]} · ${m[2]}` : String(tool)
}

// Integrations (Kubernetes, ...): how the things they report look. The worker sends this as plain
// data (`integrations.list`); resource keys start with the integration's scheme, e.g.
// `k8s:homelab/prod/Deployment/api`.
const INTEGRATIONS = new Map()

export function registerIntegrations(list) {
  for (const i of list ?? []) if (i && typeof i.scheme === 'string') INTEGRATIONS.set(i.scheme, i)
}

/** The integration a scene key belongs to, or null for a file. */
export function integrationOf(key) {
  const colon = key.indexOf(':')
  const slash = key.indexOf('/')
  if (colon <= 0 || (slash >= 0 && slash < colon)) return null
  return INTEGRATIONS.get(key.slice(0, colon)) ?? null
}

/** A resource's kind (the level above its name), labelled and coloured like a file type. */
export function resourceType(integration, key) {
  const parts = key.split('/')
  const kind = parts[parts.length - 2] ?? 'other'
  return { label: `${integration.icon} ${kind}`, color: integration.kinds?.[kind] ?? `hsl(${hash(kind) % 360} 45% 66%)` }
}

/** A resource's levels for people: [['cluster', 'homelab'], ['namespace', 'prod'], ...]. */
export function resourceLevels(integration, key) {
  const parts = key.slice(integration.scheme.length + 1).split('/')
  return parts.map((value, i) => [integration.levels?.[i] ?? '', value])
}
