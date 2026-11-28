import { assert, test } from 'orca/testing'
import { findResources, type Env } from '../index'
import { kindOf, manifestObjects, parseKubeconfig, targetsFrom } from './kubernetes'

const KUBECONFIG = `apiVersion: v1
clusters:
- cluster:
    server: https://127.0.0.1:6443
  name: homelab
contexts:
- context:
    cluster: homelab
    namespace: monitoring
    user: admin
  name: homelab
- context:
    cluster: kind-dev
    user: kind-dev
  name: kind-dev
current-context: homelab
kind: Config
`

const DEPLOYMENT = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  labels:
    name: not-this-one
spec:
  template:
    metadata:
      name: nor-this
---
apiVersion: v1
kind: Service
metadata:
  name: api
  namespace: web
`

/** A fake disk: paths -> contents; folders are listed from the paths under them. */
function fakeEnv(files: Record<string, string>): Env {
  return {
    home: '/home/me',
    env: {},
    async readText(path) {
      return files[path] ?? null
    },
    async list(dir) {
      const prefix = dir + '/'
      const names = new Set<string>()
      for (const p of Object.keys(files)) {
        if (!p.startsWith(prefix)) continue
        const rest = p.slice(prefix.length)
        names.add(rest.includes('/') ? rest.slice(0, rest.indexOf('/') + 1) : rest)
      }
      return names.size ? [...names] : null
    }
  }
}

const env = fakeEnv({
  '/home/me/.kube/config': KUBECONFIG,
  '/repo/k8s/base/deployment.yaml': DEPLOYMENT,
  '/repo/k8s/base/notes.md': '# not a manifest',
  '/repo/k8s/overlays/prod/kustomization.yaml': 'namespace: prod\nresources:\n  - ../../base/deployment.yaml\n  - hpa.yaml\n',
  '/repo/k8s/overlays/prod/hpa.yaml': 'kind: HorizontalPodAutoscaler\nmetadata:\n  name: api\n',
  '/repo/values-prod.yaml': 'replicas: 3\n'
})

const run = (command: string, cwd = '/repo') => findResources({ tool: 'Bash', input: { command }, command, cwd }, env)
const keys = async (command: string) => (await run(command)).resources.map((r) => `${r.op} ${r.key}`)

test('kinds by any of their names, custom resources by theirs', () => {
  assert.equal(kindOf('po'), 'Pod')
  assert.equal(kindOf('deployments.apps'), 'Deployment')
  assert.equal(kindOf('svc'), 'Service')
  assert.equal(kindOf('certificates.cert-manager.io'), 'Certificate')
  assert.equal(kindOf('ingressroutes'), 'Ingressroute')
  assert.deepEqual(targetsFrom(['pods,svc']), [{ kind: 'Pod' }, { kind: 'Service' }])
  assert.deepEqual(targetsFrom(['deploy/api', 'svc/web']), [
    { kind: 'Deployment', name: 'api' },
    { kind: 'Service', name: 'web' }
  ])
  assert.deepEqual(targetsFrom(['pod', 'a', 'b']), [
    { kind: 'Pod', name: 'a' },
    { kind: 'Pod', name: 'b' }
  ])
})

test('reads the current context and its namespace from the kubeconfig', () => {
  const k = parseKubeconfig(KUBECONFIG)
  assert.equal(k.current, 'homelab')
  assert.equal(k.namespaces.get('homelab'), 'monitoring')
  assert.equal(k.namespaces.has('kind-dev'), false)
})

test('a manifest declares objects by their own metadata, not nested ones', () => {
  assert.deepEqual(manifestObjects(DEPLOYMENT), [
    { kind: 'Deployment', name: 'api' },
    { kind: 'Service', name: 'api', namespace: 'web' }
  ])
  assert.deepEqual(manifestObjects('kind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\n'), [])
})

test('reading commands: named objects are reads, whole kinds are listings', async () => {
  assert.deepEqual(await keys('kubectl get pods'), ['search k8s:homelab/monitoring/Pod'])
  assert.deepEqual(await keys('kubectl -n prod describe deploy/api'), ['read k8s:homelab/prod/Deployment/api'])
  assert.deepEqual(await keys('kubectl get pods -A'), ['search k8s:homelab/(all namespaces)/Pod'])
  assert.deepEqual(await keys('kubectl logs -f api-7d9 -n prod --tail 50'), ['read k8s:homelab/prod/Pod/api-7d9'])
  assert.deepEqual(await keys('kubectl get nodes'), ['search k8s:homelab/(cluster)/Node'])
  assert.deepEqual(await keys('kubectl --context kind-dev get svc web'), ['read k8s:kind-dev/default/Service/web'])
  assert.deepEqual(await keys('kubectl exec -it deploy/api -n prod -- sh -c "cat /etc/hosts"'), ['read k8s:homelab/prod/Deployment/api'])
})

test('changing commands, each with how it changes things', async () => {
  assert.deepEqual(await keys('kubectl scale deploy api --replicas=3'), ['edit k8s:homelab/monitoring/Deployment/api'])
  assert.deepEqual(await keys('kubectl rollout restart deployment/api -n prod'), ['edit k8s:homelab/prod/Deployment/api'])
  assert.deepEqual(await keys('kubectl rollout status deployment/api -n prod'), ['read k8s:homelab/prod/Deployment/api'])
  assert.deepEqual(await keys('kubectl set image deploy/api app=api:2'), ['edit k8s:homelab/monitoring/Deployment/api'])
  assert.deepEqual(await keys('kubectl label pods web app=x tier-'), ['edit k8s:homelab/monitoring/Pod/web'])
  assert.deepEqual(await keys('kubectl create secret generic db-pass --from-literal=pw=x -n prod'), ['write k8s:homelab/prod/Secret/db-pass'])
  assert.deepEqual(await keys('kubectl delete pod a b'), ['delete k8s:homelab/monitoring/Pod/a', 'delete k8s:homelab/monitoring/Pod/b'])
  assert.deepEqual(await keys('kubectl delete pods -l app=web'), ['delete k8s:homelab/monitoring/Pod/[app=web]'])
  assert.deepEqual(await keys('kubectl expose deploy api --port 80 -n prod'), ['read k8s:homelab/prod/Deployment/api', 'write k8s:homelab/prod/Service/api'])
  assert.deepEqual(await keys('kubectl drain node-3 --ignore-daemonsets'), ['edit k8s:homelab/(cluster)/Node/node-3'])
  assert.deepEqual(await keys('kubectl delete pod a --dry-run=client'), ['read k8s:homelab/monitoring/Pod/a'])
})

test('apply -f reads the manifests and changes what they declare', async () => {
  const found = await run('kubectl apply -f k8s/base/ -n staging')
  assert.deepEqual(
    found.resources.map((r) => `${r.op} ${r.key}`),
    ['edit k8s:homelab/staging/Deployment/api', 'edit k8s:homelab/web/Service/api']
  )
  assert.deepEqual(found.files, [{ key: '/repo/k8s/base/deployment.yaml', op: 'read' }])
})

test('apply -k follows the kustomization and its namespace', async () => {
  const found = await run('kubectl apply -k k8s/overlays/prod')
  assert.deepEqual(
    found.resources.map((r) => `${r.op} ${r.key}`),
    ['edit k8s:homelab/prod/Deployment/api', 'edit k8s:homelab/prod/Service/api', 'edit k8s:homelab/prod/HorizontalPodAutoscaler/api']
  )
  assert.deepEqual(
    found.files.map((f) => f.key),
    ['/repo/k8s/overlays/prod/kustomization.yaml', '/repo/k8s/base/deployment.yaml', '/repo/k8s/overlays/prod/hpa.yaml']
  )
})

test('helm releases, values files and a context switch mid-command', async () => {
  const found = await run('helm upgrade --install api ./charts/api -n prod -f values-prod.yaml --set image.tag=2')
  assert.deepEqual(
    found.resources.map((r) => `${r.op} ${r.key}`),
    ['edit k8s:homelab/prod/HelmRelease/api']
  )
  assert.deepEqual(found.files.map((f) => f.key).sort(), ['/repo/charts/api/Chart.yaml', '/repo/values-prod.yaml'])
  assert.deepEqual(await keys('helm uninstall api -n prod'), ['delete k8s:homelab/prod/HelmRelease/api'])
  assert.deepEqual(await keys('kubectl config use-context kind-dev && kubectl get pods'), ['search k8s:kind-dev/default/Pod'])
})

test('leaves everything else alone', async () => {
  assert.deepEqual(await keys('npm test && git status'), [])
  assert.deepEqual(await keys('k get pods'), ['search k8s:homelab/monitoring/Pod'])
  assert.deepEqual(await keys('echo kubectl is great'), [])
  assert.deepEqual(await keys('kubectl version --client'), [])
})
