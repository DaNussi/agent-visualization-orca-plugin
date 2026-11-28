// Simulated agents working in two made-up projects, several worktrees each, so the view can be
// tried without real agents.

const WEB_APP = [
  'README.md',
  'package.json',
  'tsconfig.json',
  '.github/workflows/ci.yml',
  'scripts/build.mjs',
  'scripts/release.mjs',
  'docs/architecture.md',
  'docs/api.md',
  'docs/onboarding.md',
  'src/main.ts',
  'src/app.ts',
  'src/router.ts',
  'src/config.ts',
  'src/components/Button.tsx',
  'src/components/Header.tsx',
  'src/components/Sidebar.tsx',
  'src/components/Modal.tsx',
  'src/components/Table.tsx',
  'src/components/Toast.tsx',
  'src/components/forms/Input.tsx',
  'src/components/forms/Select.tsx',
  'src/hooks/useAuth.ts',
  'src/hooks/useFetch.ts',
  'src/hooks/useTheme.ts',
  'src/api/client.ts',
  'src/api/users.ts',
  'src/api/orders.ts',
  'src/api/billing.ts',
  'src/utils/format.ts',
  'src/utils/dates.ts',
  'src/utils/math.ts',
  'src/utils/csv.ts',
  'src/styles/theme.css',
  'src/styles/layout.css',
  'src/styles/tokens.css',
  'server/main.go',
  'server/handlers/auth.go',
  'server/handlers/users.go',
  'server/handlers/orders.go',
  'server/db/schema.sql',
  'server/db/migrate.go',
  'server/db/queries.sql',
  'server/middleware/session.go',
  'tests/app.test.ts',
  'tests/router.test.ts',
  'tests/api/users.test.ts',
  'tests/api/orders.test.ts',
  'assets/logo.svg',
  'assets/hero.png'
]

const INFRA = [
  'README.md',
  'Makefile',
  '.github/workflows/plan.yml',
  '.github/workflows/apply.yml',
  'terraform/main.tf',
  'terraform/variables.tf',
  'terraform/outputs.tf',
  'terraform/providers.tf',
  'terraform/modules/vpc/main.tf',
  'terraform/modules/vpc/variables.tf',
  'terraform/modules/eks/main.tf',
  'terraform/modules/eks/nodes.tf',
  'terraform/modules/dns/records.tf',
  'terraform/modules/dns/zones.tf',
  'k8s/base/deployment.yaml',
  'k8s/base/service.yaml',
  'k8s/base/ingress.yaml',
  'k8s/base/kustomization.yaml',
  'k8s/overlays/prod/kustomization.yaml',
  'k8s/overlays/prod/hpa.yaml',
  'k8s/overlays/staging/kustomization.yaml',
  'scripts/deploy.sh',
  'scripts/rotate-keys.sh',
  'monitoring/alerts.yaml',
  'monitoring/dashboards/api.json',
  'monitoring/dashboards/db.json'
]

// Project name -> its files. Worktrees of a project share the files, by relative path.
const PROJECTS = { 'web-app': WEB_APP, infra: INFRA }

// What the worker's Kubernetes integration reports about itself (src/integrations/kubernetes.ts).
const KUBERNETES = {
  scheme: 'k8s',
  label: 'Kubernetes',
  icon: '⎈',
  color: '#5b8def',
  levels: ['cluster', 'namespace', 'kind', 'name'],
  kinds: {
    Pod: '#7dd3fc',
    Deployment: '#60a5fa',
    Service: '#34d399',
    Ingress: '#2dd4bf',
    HelmRelease: '#38bdf8',
    HorizontalPodAutoscaler: '#a3e635',
    ConfigMap: '#cbd5e1'
  }
}
// And what its Orca integration reports (src/integrations/orca.ts).
const ORCA = {
  scheme: 'orca',
  label: 'Orca',
  icon: '◈',
  color: '#c084fc',
  levels: ['', 'area', 'name'],
  kinds: { worktrees: '#2dd4bf', terminals: '#a3e635', agents: '#f9a8d4', tasks: '#fde68a', browser: '#7dd3fc', plugins: '#c4b5fd' }
}
const STRENGTH = ['search', 'read', 'edit', 'write', 'delete']

const AGENTS = [
  {
    id: 'demo-1',
    ws: 'web-app › auth-refactor',
    agent: 'claude',
    title: 'Refactor auth flow',
    focus: ['src/hooks', 'src/api', 'server/handlers', 'server/middleware'],
    new: ['src/hooks/useSession.ts', 'server/handlers/session.go']
  },
  {
    id: 'demo-2',
    ws: 'web-app › csv-export',
    agent: 'codex',
    title: 'Add CSV order export',
    focus: ['src/api', 'src/utils', 'server/db', 'tests/api'],
    new: ['src/api/export.ts', 'tests/api/export.test.ts', 'server/handlers/export.go']
  },
  {
    id: 'demo-3',
    ws: 'web-app › layout-fixes',
    agent: 'claude',
    title: 'Fix layout bugs',
    focus: ['src/components', 'src/styles', 'src/api'],
    new: ['src/components/Drawer.tsx', 'src/styles/drawer.css']
  },
  {
    id: 'demo-4',
    ws: 'infra › k8s-autoscale',
    agent: 'codex',
    title: 'Autoscale the API pods',
    focus: ['k8s/base', 'k8s/overlays', 'monitoring'],
    cluster: 'prod-eks',
    new: ['k8s/overlays/prod/pdb.yaml', 'monitoring/alerts-hpa.yaml']
  },
  {
    id: 'demo-5',
    ws: 'infra › dns-cleanup',
    agent: 'claude',
    title: 'Prune stale DNS records',
    focus: ['terraform/modules/dns', 'terraform', 'scripts', 'k8s/base'],
    cluster: 'prod-eks',
    new: ['scripts/prune-dns.sh']
  }
]

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)]
const rand = (a, b) => a + Math.random() * (b - a)
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    })
  })

export class DemoFeed {
  constructor({ onStart, onEnd, onStatus }) {
    this.onStart = onStart
    this.onEnd = onEnd
    this.onStatus = onStatus
    this.ctrl = null
    this.seq = 0
  }

  /** [project, files] pairs, for the untouched skeleton. */
  get projects() {
    return Object.entries(PROJECTS)
  }

  get agents() {
    return AGENTS
  }

  /** What the worker's integrations.list would answer. */
  get integrations() {
    return [KUBERNETES, ORCA]
  }

  start() {
    this.stop()
    this.ctrl = new AbortController()
    AGENTS.forEach((a, i) => void this.run(a, this.ctrl.signal, i * 900))
  }

  stop() {
    this.ctrl?.abort()
    this.ctrl = null
  }

  async call(a, tool, op, files, ms, signal, detail, extra = {}) {
    if (signal.aborted) return
    const id = `demo-${++this.seq}`
    this.onStart({
      id,
      t: Date.now(),
      agent: a.agent,
      terminalId: a.id,
      workspaceId: 'demo',
      root: '',
      ws: a.ws,
      tool,
      op,
      files,
      ...(detail ? { detail } : {}),
      ...extra
    })
    await sleep(ms, signal)
    this.onEnd({ id, t: Date.now() })
  }

  /** Now and then, things that aren't file edits: builds, web lookups, MCP calls, a subagent. */
  async processes(a, signal, inArea) {
    if (!a.devServer && Math.random() < 0.3) {
      // Started in the background: the call returns at once, the process keeps running.
      a.devServer = true
      await this.call(a, 'Bash', 'exec', [], 300, signal, a.agent === 'codex' ? 'make watch' : 'npm run dev', { bg: true })
    }
    if (Math.random() < 0.25) {
      const url = pick([
        'https://developer.mozilla.org/docs/Web/API/fetch',
        'https://pkg.go.dev/net/http',
        'https://kubernetes.io/docs/concepts/',
        'https://github.com/advisories'
      ])
      await this.call(a, 'WebFetch', 'other', [], rand(1200, 2600), signal, url)
    }
    if (Math.random() < 0.2)
      await this.call(a, 'Bash', 'exec', [], rand(4000, 7000), signal, pick(['npm run build', 'docker build -t api .', 'terraform plan']))
    if (Math.random() < 0.12) await this.call(a, 'mcp__github__create_pull_request', 'other', [], rand(1000, 2200), signal, a.title)
    if (Math.random() < 0.35 && inArea.length > 1) {
      // Shell commands that read some files and change others: their beams start at the command.
      const src = pick(inArea)
      const dst = pick(inArea.filter((f) => f !== src))
      const name = (f) => f.split('/').pop()
      const [detail, files, ops] = pick([
        [`grep -n TODO ${name(src)} ${name(dst)}`, [src, dst], ['read', 'read']],
        [`sed -i 's/oldName/newName/' ${name(dst)}`, [dst], ['edit']],
        [`cat ${name(src)} | sort > ${name(dst)}`, [dst, src], ['write', 'read']]
      ])
      const op = ops.includes('write') ? 'write' : ops.includes('edit') ? 'edit' : 'read'
      await this.call(a, 'Bash', op, files, rand(1500, 2800), signal, detail, op === 'read' ? {} : { ops })
    }
    if (a.cluster && Math.random() < 0.6) await this.kubectl(a, signal)
    if (Math.random() < 0.3) await this.orcaCli(a, signal)
    if (Math.random() < 0.2) {
      // A subagent reviews the work while the agent waits on it; it shows as a small orb tethered
      // to its parent.
      const task = this.call(a, 'Task', 'other', [], rand(5000, 8000), signal, pick(['Review the changes', 'Find other callers', 'Check the tests']))
      for (let i = 0; i < 4 && !signal.aborted; i++) {
        await sleep(rand(400, 900), signal)
        await this.call(a, pick(['Read', 'Read', 'Grep']), 'read', [pick(inArea)], rand(400, 900), signal, undefined, { subagent: 'reviewer' })
      }
      await task
    }
  }

  /** A kubectl or helm command, with the cluster objects (and manifests) it touches. */
  /** An `orca …` command: the agent working Orca itself (terminals, worktrees, other agents). */
  async orcaCli(a, signal) {
    const worktree = a.ws.split(' › ')[1]
    const other = pick(AGENTS.filter((b) => b !== a)).ws.split(' › ')[1]
    const o = (area, name, op) => ({ key: `orca:Orca/${area}${name ? `/${name}` : ''}`, op })
    const [detail, resources] = pick([
      [`orca terminal send --terminal dev-server --text "npm run dev"`, [o('terminals', 'dev-server', 'edit')]],
      [`orca terminal read --terminal dev-server`, [o('terminals', 'dev-server', 'read')]],
      [`orca orchestration send --to ${other} --subject "Ready for review"`, [o('agents', other, 'write')]],
      [`orca orchestration check`, [o('messages', '', 'search')]],
      [`orca worktree show --worktree ${worktree}`, [o('worktrees', worktree, 'read')]],
      [`orca orchestration task-create --title "Review ${a.title}"`, [o('tasks', `Review ${a.title}`, 'write')]],
      [`orca goto --url http://localhost:5173`, [o('browser', 'localhost:5173', 'edit')]],
      [`orca screenshot --format png`, [o('browser', 'active tab', 'read')]]
    ])
    const op = resources[0].op
    await this.call(a, 'Bash', op, [], rand(600, 1600), signal, detail, { resources })
  }

  async kubectl(a, signal) {
    const ns = pick(['prod', 'prod', 'staging'])
    const r = (kind, name, op) => ({ key: `k8s:${a.cluster}/${ns}/${kind}${name ? `/${name}` : ''}`, op })
    const pod = `api-6f9c${Math.floor(rand(1, 9))}`
    const [detail, files, resources] = pick([
      [`kubectl get pods -n ${ns}`, [], [r('Pod', '', 'search')]],
      [`kubectl describe deploy/api -n ${ns}`, [], [r('Deployment', 'api', 'read')]],
      [`kubectl logs ${pod} -n ${ns} --tail 100`, [], [r('Pod', pod, 'read')]],
      [
        `kubectl apply -f k8s/base/ -n ${ns}`,
        ['k8s/base/deployment.yaml', 'k8s/base/service.yaml', 'k8s/base/ingress.yaml'],
        [r('Deployment', 'api', 'edit'), r('Service', 'api', 'edit'), r('Ingress', 'api', 'edit')]
      ],
      [`kubectl apply -f k8s/overlays/prod/hpa.yaml -n ${ns}`, ['k8s/overlays/prod/hpa.yaml'], [r('HorizontalPodAutoscaler', 'api', 'edit')]],
      [`kubectl rollout restart deploy/api -n ${ns}`, [], [r('Deployment', 'api', 'edit')]],
      [`kubectl scale deploy/worker --replicas 4 -n ${ns}`, [], [r('Deployment', 'worker', 'edit')]],
      [`kubectl create configmap feature-flags --from-file=flags.json -n ${ns}`, [], [r('ConfigMap', 'feature-flags', 'write')]],
      [`helm upgrade --install redis bitnami/redis -n ${ns}`, [], [r('HelmRelease', 'redis', 'edit')]],
      [`kubectl delete pod ${pod} -n ${ns}`, [], [r('Pod', pod, 'delete')]]
    ])
    // The call takes the strongest op; the manifests it applies are read.
    const op = resources.reduce((best, t) => (STRENGTH.indexOf(t.op) > STRENGTH.indexOf(best) ? t.op : best), 'search')
    await this.call(a, 'Bash', op, files, rand(900, 2200), signal, detail, { resources, ...(files.length ? { ops: files.map(() => 'read') } : {}) })
  }

  async run(a, signal, delay) {
    const created = new Set()
    const repo = PROJECTS[a.ws.split(' › ')[0]]
    await sleep(delay, signal)
    this.onStatus(a.id, 'working', a.title, a.agent)
    while (!signal.aborted) {
      const area = pick(a.focus)
      const inArea = repo.filter((f) => f.startsWith(area + '/')).concat([...created].filter((f) => f.startsWith(area)))
      await this.call(a, pick(['Grep', 'Glob']), 'search', [area], rand(500, 1200), signal)
      await sleep(rand(150, 500), signal)
      const reads = Math.min(inArea.length, 2 + Math.floor(Math.random() * 3))
      for (let i = 0; i < reads; i++) {
        await this.call(a, 'Read', 'read', [pick(inArea)], rand(350, 900), signal)
        await sleep(rand(100, 400), signal)
      }
      if (Math.random() < 0.25) {
        this.onStatus(a.id, 'blocked')
        await sleep(rand(1200, 2400), signal)
        this.onStatus(a.id, 'working')
      }
      const edits = 1 + Math.floor(Math.random() * 2)
      for (let i = 0; i < edits; i++) {
        await this.call(a, pick(['Edit', 'Edit', 'MultiEdit']), 'edit', [pick(inArea)], rand(700, 1800), signal)
        await sleep(rand(200, 600), signal)
      }
      const fresh = a.new.find((f) => !created.has(f))
      if (fresh && Math.random() < 0.45) {
        created.add(fresh)
        await this.call(a, 'Write', 'write', [fresh], rand(900, 1800), signal)
      }
      if (Math.random() < 0.5) {
        await this.call(a, 'Bash', 'exec', [], rand(1500, 3000), signal, pick(['npm test', 'go test ./...', 'npx tsc --noEmit', 'git diff --stat']))
      }
      await this.processes(a, signal, inArea)
      if (Math.random() < 0.15) {
        this.onStatus(a.id, 'waiting')
        await sleep(rand(2500, 5000), signal)
        this.onStatus(a.id, 'working')
      }
      await sleep(rand(300, 900), signal)
    }
  }
}
