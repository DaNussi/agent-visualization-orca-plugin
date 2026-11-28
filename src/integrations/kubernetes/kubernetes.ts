// Kubernetes: which objects a `kubectl` or `helm` command reads or changes, keyed
// `k8s:<context>/<namespace>/<Kind>/<name>`. Works from the command text alone, plus local files:
// the kubeconfig (for the current context and its namespace) and the manifests a command applies.
// It never talks to a cluster.
import type { Op, Touch } from '../../protocol'
import { commandSegments } from '../../extract'
import { flag, flagAll, has, joinPath, parseArgs, part } from '../args'
import type { Env, Found, Integration, ToolCall } from '../types'

/** The namespace level of cluster-wide objects, and of listings across all namespaces. */
export const CLUSTER = '(cluster)'
export const ALL_NAMESPACES = '(all namespaces)'

// Built-in kinds: canonical name, the names kubectl accepts for it, cluster-wide or not.
const KINDS: [string, string[], boolean?][] = [
  ['Pod', ['po', 'pods']],
  ['Deployment', ['deploy', 'deployments']],
  ['ReplicaSet', ['rs', 'replicasets']],
  ['StatefulSet', ['sts', 'statefulsets']],
  ['DaemonSet', ['ds', 'daemonsets']],
  ['Job', ['jobs']],
  ['CronJob', ['cj', 'cronjobs']],
  ['Service', ['svc', 'services']],
  ['Ingress', ['ing', 'ingresses']],
  ['ConfigMap', ['cm', 'configmaps']],
  ['Secret', ['secrets']],
  ['ServiceAccount', ['sa', 'serviceaccounts']],
  ['PersistentVolumeClaim', ['pvc', 'persistentvolumeclaims']],
  ['HorizontalPodAutoscaler', ['hpa', 'horizontalpodautoscalers']],
  ['NetworkPolicy', ['netpol', 'networkpolicies']],
  ['PodDisruptionBudget', ['pdb', 'poddisruptionbudgets']],
  ['Endpoints', ['ep']],
  ['Event', ['ev', 'events']],
  ['Role', ['roles']],
  ['RoleBinding', ['rolebindings']],
  ['ResourceQuota', ['quota', 'resourcequotas']],
  ['LimitRange', ['limits', 'limitranges']],
  ['Namespace', ['ns', 'namespaces'], true],
  ['Node', ['no', 'nodes'], true],
  ['PersistentVolume', ['pv', 'persistentvolumes'], true],
  ['StorageClass', ['sc', 'storageclasses'], true],
  ['ClusterRole', ['clusterroles'], true],
  ['ClusterRoleBinding', ['clusterrolebindings'], true],
  ['CustomResourceDefinition', ['crd', 'crds', 'customresourcedefinitions'], true],
  ['IngressClass', ['ingressclasses'], true],
  ['PriorityClass', ['pc', 'priorityclasses'], true]
]
const KIND_BY_NAME = new Map<string, string>()
const CLUSTER_KINDS = new Set<string>()
for (const [kind, names, cluster] of KINDS) {
  KIND_BY_NAME.set(kind.toLowerCase(), kind)
  for (const n of names) KIND_BY_NAME.set(n, kind)
  if (cluster) CLUSTER_KINDS.add(kind)
}

/** `po`, `pods`, `deployment.apps` -> Pod, Pod, Deployment; custom resources by their name. */
export function kindOf(word: string): string {
  const lower = word.toLowerCase()
  const base = lower.split('.')[0]
  const known = KIND_BY_NAME.get(lower) ?? KIND_BY_NAME.get(base)
  if (known) return known
  // certificates.cert-manager.io -> Certificate, ingressroutes -> Ingressroute
  let singular = word.split('.')[0]
  if (/ies$/i.test(singular)) singular = singular.slice(0, -3) + 'y'
  else if (/(ss|x|ch|sh)es$/i.test(singular)) singular = singular.slice(0, -2)
  else if (/[^s]s$/i.test(singular)) singular = singular.slice(0, -1)
  return singular ? singular[0].toUpperCase() + singular.slice(1) : word
}

// --- kubeconfig -------------------------------------------------------------------------------

/** The current context, and each context's default namespace. A small reader, not a YAML parser. */
export function parseKubeconfig(text: string): { current?: string; namespaces: Map<string, string> } {
  const unquote = (s?: string) => s?.replace(/^["']|["']$/g, '')
  const current = unquote(/^current-context:[ \t]*(\S+)/m.exec(text)?.[1])
  const namespaces = new Map<string, string>()
  const start = /^contexts:[ \t]*\r?\n/m.exec(text)
  if (start) {
    const rest = text.slice(start.index + start[0].length)
    const end = /^[^\s-]/m.exec(rest) // list items may start at column 0
    const section = end ? rest.slice(0, end.index) : rest
    for (const block of section.split(/^[ \t]*- /m)) {
      const name = unquote(/(?:^|\n)[ \t]*name:[ \t]*(\S+)/.exec(block)?.[1])
      const ns = unquote(/namespace:[ \t]*(\S+)/.exec(block)?.[1])
      if (name && ns) namespaces.set(name, ns)
    }
  }
  return { current, namespaces: namespaces }
}

type Kubeconfig = { current?: string; namespaces: Map<string, string> }
const configCache = new Map<string, { at: number; value: Kubeconfig }>()

async function kubeconfig(env: Env, explicit?: string): Promise<Kubeconfig> {
  const raw = explicit ?? env.env.KUBECONFIG
  const paths = raw ? raw.split(raw.includes(';') || /^[A-Za-z]:[\\/]/.test(raw) ? ';' : ':').filter(Boolean) : [`${env.home}/.kube/config`]
  const merged: Kubeconfig = { namespaces: new Map() }
  for (const p of paths.map((s) => s.replace(/\\/g, '/'))) {
    let hit = configCache.get(p)
    if (!hit || Date.now() - hit.at > 5000) {
      const text = await env.readText(p)
      hit = { at: Date.now(), value: text ? parseKubeconfig(text) : { namespaces: new Map() } }
      configCache.set(p, hit)
    }
    // Like kubectl: the first file to set a value wins.
    merged.current ??= hit.value.current
    for (const [k, v] of hit.value.namespaces) if (!merged.namespaces.has(k)) merged.namespaces.set(k, v)
  }
  return merged
}

// --- manifests --------------------------------------------------------------------------------

export type ManifestObject = { kind: string; name: string; namespace?: string }

/** The objects a YAML manifest declares (kind, metadata.name, metadata.namespace). */
export function manifestObjects(text: string): ManifestObject[] {
  const out: ManifestObject[] = []
  for (const doc of text.split(/^---.*$/m)) {
    const kind = /^kind:[ \t]*["']?([A-Za-z0-9]+)/m.exec(doc)?.[1]
    if (!kind || kind === 'List') continue
    const meta = /^metadata:[ \t]*\r?\n((?:(?:[ \t]+.*|[ \t]*)(?:\r?\n|$))*)/m.exec(doc)?.[1] ?? ''
    const indent = /^([ \t]+)\S/m.exec(meta)?.[1] ?? '  '
    const field = (key: string) => new RegExp(`^${indent}${key}:[ \\t]*["']?([^"'\\s#]+)`, 'm').exec(meta)?.[1]
    const name = field('name')
    // Helm templates ({{ .Release.Name }}) name nothing until rendered.
    if (!name || name.includes('{{')) continue
    const namespace = field('namespace')
    out.push({ kind, name, ...(namespace && !namespace.includes('{{') ? { namespace } : {}) })
  }
  return out
}

const YAML = /\.ya?ml$/i
const MAX_MANIFESTS = 30

/** Objects from `-f` paths (files, or folders of YAML; `-R` goes into subfolders). */
async function fromFilenames(paths: string[], cwd: string, recursive: boolean, env: Env, files: Touch[]): Promise<ManifestObject[]> {
  const objects: ManifestObject[] = []
  const visit = async (path: string, depth: number) => {
    if (files.length >= MAX_MANIFESTS) return
    const entries = await env.list(path)
    if (entries) {
      for (const e of entries) {
        if (e.endsWith('/')) {
          if (recursive && depth < 3) await visit(`${path}/${e.slice(0, -1)}`, depth + 1)
        } else if (YAML.test(e)) await visit(`${path}/${e}`, depth + 1)
      }
      return
    }
    const text = await env.readText(path)
    if (text === null) return
    files.push({ key: path, op: 'read' })
    objects.push(...manifestObjects(text))
  }
  for (const p of paths) {
    if (p === '-' || /^https?:\/\//.test(p)) continue
    await visit(joinPath(cwd, p), 0)
  }
  return objects
}

/** Objects a kustomization lists in `resources:`; its `namespace:` applies to all of them. */
async function fromKustomization(dir: string, env: Env, files: Touch[], depth = 0): Promise<ManifestObject[]> {
  let text: string | null = null
  let file = ''
  for (const name of ['kustomization.yaml', 'kustomization.yml', 'Kustomization']) {
    file = `${dir}/${name}`
    text = await env.readText(file)
    if (text !== null) break
  }
  if (text === null) return []
  files.push({ key: file, op: 'read' })
  const namespace = /^namespace:[ \t]*["']?([^"'\s#]+)/m.exec(text)?.[1]
  const objects: ManifestObject[] = []
  for (const section of text.matchAll(/^(?:resources|bases):[ \t]*\r?\n((?:[ \t]*-.*(?:\r?\n|$)|[ \t]*#.*(?:\r?\n|$))*)/gm)) {
    for (const m of section[1].matchAll(/^[ \t]*-[ \t]*["']?([^"'\s#]+)/gm)) {
      const item = m[1]
      if (/^https?:\/\/|\?ref=|^github\.com\//.test(item) || files.length >= MAX_MANIFESTS) continue
      const path = joinPath(dir, item)
      if (YAML.test(item)) objects.push(...(await fromFilenames([path], '', false, env, files)))
      else if (depth < 3) objects.push(...(await fromKustomization(path, env, files, depth + 1)))
    }
  }
  return namespace ? objects.map((o) => (CLUSTER_KINDS.has(o.kind) ? o : { ...o, namespace })) : objects
}

// --- command parsing --------------------------------------------------------------------------

// kubectl flags that take a value. `-f` takes one except for `logs` (follow), `-p` only for `patch`.
const KUBECTL_VALUE_FLAGS = new Set([
  '-n',
  '--namespace',
  '--context',
  '--kubeconfig',
  '--cluster',
  '--user',
  '-s',
  '--server',
  '--token',
  '--as',
  '-l',
  '--selector',
  '--field-selector',
  '-o',
  '--output',
  '-f',
  '--filename',
  '-k',
  '--kustomize',
  '-c',
  '--container',
  '--type',
  '--image',
  '--replicas',
  '--port',
  '--target-port',
  '--protocol',
  '--name',
  '--tail',
  '--since',
  '--sort-by',
  '--patch',
  '--from-literal',
  '--from-file',
  '--from-env-file',
  '--timeout',
  '--to-revision',
  '--min',
  '--max',
  '--cpu-percent',
  '--overrides',
  '--grace-period',
  '--restart',
  '--env',
  '--labels',
  '--for',
  '--template',
  '--request-timeout',
  '--subresource',
  '--field-manager'
])
const HELM_VALUE_FLAGS = new Set([
  '-n',
  '--namespace',
  '--kube-context',
  '--kubeconfig',
  '-f',
  '--values',
  '--set',
  '--set-string',
  '--set-file',
  '--set-json',
  '--version',
  '--repo',
  '--timeout',
  '-o',
  '--output',
  '--description',
  '--post-renderer',
  '--revision',
  '--max',
  '--username',
  '--password'
])

type Target = { kind: string; name?: string; namespace?: string }

/** `deploy/api svc/web`, `pods a b`, `pods,svc`: kinds and names as kubectl takes them. */
export function targetsFrom(args: string[]): Target[] {
  const out: Target[] = []
  const plain: string[] = []
  for (const a of args) {
    const slash = a.indexOf('/')
    if (slash > 0) out.push({ kind: kindOf(a.slice(0, slash)), name: a.slice(slash + 1) })
    else plain.push(a)
  }
  if (plain.length) {
    const kinds = plain[0].split(',').filter(Boolean).map(kindOf)
    const names = plain.slice(1)
    for (const kind of kinds) {
      if (!names.length) out.push({ kind })
      for (const name of names) out.push({ kind, name })
    }
  }
  return out
}

/** Arguments like `app=web`, `app-` (label removal) or `key=v:NoSchedule` are values, not names. */
const notValue = (a: string) => !a.includes('=') && !/^[\w./-]+-$/.test(a)

type Session = { context?: string; namespace?: string }

interface Parsed {
  op: Op
  targets: Target[]
  /** Also changed: what `expose` and `autoscale` create next to the object they read. */
  creates?: Target[]
  files: Touch[]
  context?: string
  namespace?: string
  allNamespaces?: boolean
}

const CHANGE_VERBS: Record<string, Op> = {
  apply: 'edit',
  replace: 'edit',
  edit: 'edit',
  patch: 'edit',
  scale: 'edit',
  label: 'edit',
  annotate: 'edit',
  create: 'write',
  delete: 'delete'
}
const READ_VERBS = new Set(['get', 'describe', 'top', 'wait', 'diff', 'events'])
const POD_VERBS = new Set(['logs', 'exec', 'attach', 'port-forward', 'debug'])

async function kubectl(args: string[], call: ToolCall, env: Env, session: Session): Promise<Parsed | null> {
  let { pos, flags } = parseArgs(args, KUBECTL_VALUE_FLAGS)
  const verb = pos[0]
  if (!verb) return null
  if (verb === 'logs') {
    // For logs, -f is --follow and -p is --previous: neither takes a value.
    const vf = new Set(KUBECTL_VALUE_FLAGS)
    vf.delete('-f')
    ;({ pos, flags } = parseArgs(args, vf))
  } else if (verb === 'patch') ({ pos, flags } = parseArgs(args, new Set([...KUBECTL_VALUE_FLAGS, '-p'])))
  const base = {
    files: [] as Touch[],
    context: flag(flags, '--context'),
    namespace: flag(flags, '-n', '--namespace'),
    allNamespaces: has(flags, '-A', '--all-namespaces')
  }
  const rest = pos.slice(1)

  if (verb === 'config') {
    // `kubectl config use-context x && kubectl get pods`: later commands use the new context.
    if (rest[0] === 'use-context' && rest[1]) session.context = rest[1]
    if (rest[0] === 'set-context' && has(flags, '--current')) session.namespace = flag(flags, '--namespace') ?? session.namespace
    return null
  }

  const filenames = verb === 'logs' ? [] : flagAll(flags, '-f', '--filename')
  const kustomize = flag(flags, '-k', '--kustomize')
  let op: Op = READ_VERBS.has(verb) || POD_VERBS.has(verb) ? 'read' : (CHANGE_VERBS[verb] ?? 'other')
  // --dry-run changes nothing (except `--dry-run=none`, which is a normal run).
  if (has(flags, '--dry-run') && flag(flags, '--dry-run') !== 'none' && op !== 'read') op = 'read'

  if (filenames.length || kustomize) {
    const files = base.files
    const cwd = call.cwd
    const objects = [
      ...(await fromFilenames(filenames, cwd, has(flags, '-R', '--recursive'), env, files)),
      ...(kustomize ? await fromKustomization(joinPath(cwd, kustomize), env, files) : [])
    ]
    if (op === 'other') op = 'read'
    return { ...base, op, targets: objects }
  }

  switch (verb) {
    case 'get':
    case 'describe':
    case 'wait':
      return { ...base, op, targets: targetsFrom(rest) }
    case 'top':
      return { ...base, op, targets: targetsFrom(rest.length ? rest : ['pods']) }
    case 'events':
      return { ...base, op, targets: [{ kind: 'Event' }] }
    case 'diff':
      return null
    case 'logs':
    case 'exec':
    case 'attach':
    case 'port-forward':
    case 'debug': {
      const t = rest[0]
      if (!t) return null
      return { ...base, op, targets: [t.includes('/') ? targetsFrom([t])[0] : { kind: verb === 'debug' && t.startsWith('node/') ? 'Node' : 'Pod', name: t }] }
    }
    case 'cp': {
      // kubectl cp [ns/]pod:/path ./local, or the other way round.
      const remote = rest.findIndex((a) => /^[^/\\:]+(\/[^/:]+)?:/.test(a) && !/^[A-Za-z]:[\\/]/.test(a))
      if (remote < 0) return null
      const [where] = rest[remote].split(':')
      const [ns, pod] = where.includes('/') ? where.split('/') : [undefined, where]
      const local = rest[remote === 0 ? 1 : 0]
      if (local) base.files.push({ key: joinPath(call.cwd, local), op: remote === 0 ? 'write' : 'read' })
      return { ...base, op: remote === 0 ? 'read' : 'edit', targets: [{ kind: 'Pod', name: pod, ...(ns ? { namespace: ns } : {}) }] }
    }
    case 'apply':
    case 'replace':
      return null // only with -f / -k, handled above
    case 'create': {
      const kind = rest[0] ? kindOf(rest[0]) : ''
      if (!kind) return null
      // `create secret generic NAME`, `create service clusterip NAME`: a subtype comes first.
      const name = kind === 'Secret' || kind === 'Service' ? rest[2] : rest[1]
      if (!name) return null
      return { ...base, op, targets: [{ kind, name }] }
    }
    case 'run':
      return rest[0] ? { ...base, op: op === 'read' ? 'read' : 'write', targets: [{ kind: 'Pod', name: rest[0] }] } : null
    case 'expose':
    case 'autoscale': {
      const targets = targetsFrom(rest)
      const of = targets.find((t) => t.name)
      if (!of) return null
      const name = flag(flags, '--name') ?? of.name
      const created = { kind: verb === 'expose' ? 'Service' : 'HorizontalPodAutoscaler', name }
      return { ...base, op: 'read', targets, creates: op === 'read' && has(flags, '--dry-run') ? [] : [created] }
    }
    case 'delete': {
      const targets = targetsFrom(rest)
      // `delete pods -l app=web` / `--all`: a stand-in for the objects the selector matched.
      const selector = flag(flags, '-l', '--selector')
      const stand = selector ? `[${selector}]` : has(flags, '--all') ? '*' : undefined
      return { ...base, op, targets: targets.map((t) => (t.name || !stand ? t : { ...t, name: stand })).filter((t) => t.name) }
    }
    case 'edit':
    case 'patch':
    case 'scale':
    case 'label':
    case 'annotate':
      return { ...base, op, targets: targetsFrom(rest.filter(notValue)).filter((t) => t.name) }
    case 'set': // set image deploy/api app=img:2
      return { ...base, op: op === 'read' ? 'read' : 'edit', targets: targetsFrom(rest.slice(1).filter(notValue)).filter((t) => t.name) }
    case 'rollout': {
      const sub = rest[0]
      const reading = sub === 'status' || sub === 'history'
      return { ...base, op: reading ? 'read' : 'edit', targets: targetsFrom(rest.slice(1)).filter((t) => t.name) }
    }
    case 'cordon':
    case 'uncordon':
    case 'drain':
      return { ...base, op: 'edit', targets: rest.map((name) => ({ kind: 'Node', name })) }
    case 'taint': // taint nodes node1 key=value:NoSchedule
      return { ...base, op: 'edit', targets: targetsFrom(rest.filter(notValue)).filter((t) => t.name) }
    default:
      return null
  }
}

async function helm(args: string[], call: ToolCall): Promise<Parsed | null> {
  const { pos, flags } = parseArgs(args, HELM_VALUE_FLAGS)
  const verb = pos[0]
  if (!verb) return null
  const base = {
    files: [] as Touch[],
    context: flag(flags, '--kube-context'),
    namespace: flag(flags, '-n', '--namespace'),
    allNamespaces: has(flags, '-A', '--all-namespaces')
  }
  for (const f of flagAll(flags, '-f', '--values')) if (!/^https?:\/\//.test(f) && f !== '-') base.files.push({ key: joinPath(call.cwd, f), op: 'read' })
  const release = (name: string | undefined, op: Op): Parsed | null => (name ? { ...base, op, targets: [{ kind: 'HelmRelease', name }] } : null)
  const chart = (p: string | undefined) => {
    if (p && /^(\.{1,2}\/|\/|[A-Za-z]:[\\/])/.test(p) && !p.endsWith('.tgz')) base.files.push({ key: joinPath(call.cwd, `${p}/Chart.yaml`), op: 'read' })
  }
  const dry = has(flags, '--dry-run')
  switch (verb) {
    case 'install':
    case 'i':
      chart(pos[2])
      return release(pos[1], dry ? 'read' : 'write')
    case 'upgrade':
      chart(pos[2])
      return release(pos[1], dry ? 'read' : 'edit')
    case 'rollback':
      return release(pos[1], dry ? 'read' : 'edit')
    case 'uninstall':
    case 'un':
    case 'delete':
    case 'del': {
      const targets = pos.slice(1).map((name) => ({ kind: 'HelmRelease', name }))
      return targets.length ? { ...base, op: dry ? 'read' : 'delete', targets } : null
    }
    case 'status':
    case 'history':
    case 'hist':
    case 'test':
      return release(pos[1], 'read')
    case 'get': // get values|manifest|all NAME
      return release(pos[2], 'read')
    case 'list':
    case 'ls':
      return { ...base, op: 'read', targets: [{ kind: 'HelmRelease' }] }
    case 'template':
    case 'lint':
      chart(pos[2] ?? pos[1])
      return base.files.length ? { ...base, op: 'read', targets: [] } : null
    default:
      return null
  }
}

/**
 * A context name short enough to title an island, and the same for every context of one cluster:
 * EKS ARNs keep their cluster name, and `user@cluster` (Talos, kubeadm) becomes `cluster`, so
 * `admin@milkyway` and `milkyway` are one island.
 */
export function shortContext(ctx: string): string {
  const eks = /^arn:aws[\w-]*:eks:[^:]*:\d+:cluster\/(.+)$/.exec(ctx)
  if (eks) return eks[1]
  const at = /^[^@/]+@([^@/]+)$/.exec(ctx)
  return at ? at[1] : ctx
}

const KUBECTL = new Set(['kubectl', 'oc'])
const HELM = new Set(['helm', 'helm3'])
// `k` is a common alias for kubectl, but only believed when a kubectl verb follows.
const K_VERBS = new Set(['get', 'describe', 'logs', 'exec', 'apply', 'delete', 'edit', 'patch', 'scale', 'rollout', 'top', 'create', 'port-forward'])

export async function kubernetesTouches(call: ToolCall, env: Env): Promise<Found> {
  const resources: Touch[] = []
  const files: Touch[] = []
  const session: Session = {}
  let config: Kubeconfig | null = null
  for (let tokens of commandSegments(call.command ?? '')) {
    let cmd = (tokens[0] ?? '')
      .replace(/^.*[/\\]/, '')
      .replace(/\.exe$/i, '')
      .toLowerCase()
    // microk8s kubectl / k3s kubectl / minikube kubectl -- ...
    if ((cmd === 'microk8s' || cmd === 'k3s' || cmd === 'minikube') && (KUBECTL.has(tokens[1]) || HELM.has(tokens[1]))) {
      tokens = tokens.slice(1).filter((t, i) => !(i === 1 && t === '--'))
      cmd = tokens[0]
    }
    if (cmd === 'k' && K_VERBS.has(tokens[1] ?? '')) cmd = 'kubectl'
    const args = tokens.slice(1)
    const parsed = KUBECTL.has(cmd) ? await kubectl(args, call, env, session) : HELM.has(cmd) ? await helm(args, call) : null
    if (!parsed) continue
    files.push(...parsed.files)
    config ??= await kubeconfig(env, undefined)
    const ctx = parsed.context ?? session.context ?? config.current ?? 'default'
    const defaultNs = parsed.namespace ?? session.namespace ?? config.namespaces.get(ctx) ?? 'default'
    const root = `k8s:${part(shortContext(ctx))}`
    const keyOf = (t: Target) => {
      const ns = CLUSTER_KINDS.has(t.kind) ? CLUSTER : (t.namespace ?? (parsed.allNamespaces && !t.name ? ALL_NAMESPACES : defaultNs))
      return `${root}/${part(ns)}/${t.kind}${t.name ? `/${part(t.name)}` : ''}`
    }
    for (const t of parsed.targets) {
      // A whole kind (`kubectl get pods`) is a listing of a folder: drawn as a search on it.
      resources.push({ key: keyOf(t), op: t.name ? parsed.op : 'search' })
    }
    for (const t of parsed.creates ?? []) resources.push({ key: keyOf(t), op: 'write' })
  }
  return { resources, files }
}

export const kubernetes: Integration = {
  info: {
    scheme: 'k8s',
    label: 'Kubernetes',
    icon: '⎈',
    color: '#5b8def',
    levels: ['cluster', 'namespace', 'kind', 'name'],
    kinds: {
      Pod: '#7dd3fc',
      Deployment: '#60a5fa',
      ReplicaSet: '#93c5fd',
      StatefulSet: '#818cf8',
      DaemonSet: '#a78bfa',
      Job: '#fbbf24',
      CronJob: '#f59e0b',
      Service: '#34d399',
      Ingress: '#2dd4bf',
      ConfigMap: '#cbd5e1',
      Secret: '#f87171',
      PersistentVolumeClaim: '#f0abfc',
      PersistentVolume: '#e879f9',
      Namespace: '#94a3b8',
      Node: '#fcd34d',
      HelmRelease: '#38bdf8',
      HorizontalPodAutoscaler: '#a3e635'
    }
  },
  matches: (call) => !!call.command && /(^|[\s;&|(/\\])(kubectl|oc|helm3?|k|microk8s|k3s|minikube)(\.exe)?(\s|$)/i.test(call.command),
  extract: kubernetesTouches
}
