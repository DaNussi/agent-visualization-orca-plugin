// Panel scene tests: step the Scene headlessly (no canvas, no browser) with a fake clock and check
// the layouts, project islands, worktrees, the follow camera, idling, and that drawing works.
import { test } from 'node:test'
import assert from 'node:assert/strict'

let clock = 1_000_000
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true, writable: true })
const { Scene } = await import('../panel/scene.js')

const W = 1400
const H = 1000
const s = new Scene()
let now = Date.now()
const files = (p, dirs, n) => dirs.flatMap((d) => Array.from({ length: n }, (_, i) => `${p}/${d}/f${i}.ts`))
s.addSkeleton(files('alpha', ['src', 'src/api', 'src/ui', 'test', 'docs'], 12))
s.addSkeleton(files('beta', ['lib', 'lib/core', 'cmd', 'infra/k8s'], 14))
s.addSkeleton(files('gamma', ['x'], 5))
s.addSkeleton(
  files(
    'delta',
    Array.from({ length: 30 }, (_, i) => 'pkg' + i + '/src'),
    15
  )
)

function frame(dt = 1 / 60) {
  clock += dt * 1000
  now += dt * 1000
  s.step(dt, now)
  s.updateCamera(W, H, dt)
}
let id = 0
function call(agent, key, ws = 'alpha › main', dur = 800) {
  const c = { id: `c${++id}`, t: now, end: now + dur, op: 'edit', tool: 'Edit', agent: 'claude' }
  s.apply(c, { agentKey: agent, agentInfo: { name: agent, ws, worktree: ws.split(' › ')[1] }, targets: [key] })
}

test('the graph settles', () => {
  // Settle the graph.
  for (let i = 0; i < 1500; i++) frame()
  assert.ok(s.alpha < 0.01, 'simulation comes to rest')
})

test('each project is its own island, with no overlap and no links across', () => {
  // Islands: no node of one island inside another island's packed circle.
  const islands = s.root.children
  assert.equal(islands.length, 4)
  for (const a of islands) {
    for (const b of islands) {
      if (a === b) continue
      const d = Math.hypot(a.ax - b.ax, a.ay - b.ay)
      assert.ok(d >= a.packR + b.packR, `islands ${a.name} and ${b.name} overlap: ${d.toFixed(0)} < ${(a.packR + b.packR).toFixed(0)}`)
    }
    for (const n of a.members) assert.equal(n.island, a)
    for (const n of a.members) assert.ok(!n.link || n.link.island === a, 'no links across islands')
  }
})

test('worktrees of a project share nodes by relative path', () => {
  // Worktrees: two worktrees touching the same relative path share one node.
  call('w1', 'alpha/src/api/f1.ts', 'alpha › main')
  call('w2', 'alpha/src/api/f1.ts', 'alpha › feature∕x')
  const shared = s.files.get('alpha/src/api/f1.ts')
  assert.deepEqual([...shared.wts], ['main', 'feature∕x'])
  assert.equal(s.files.get('alpha/src/api/f1.ts').island.worktrees.size, 2)
})

test('following an agent keeps it in view', () => {
  // Follow agent A, working in alpha.
  call('A', 'alpha/src/f0.ts')
  s.setFollow('A')
  for (let i = 0; i < 300; i++) {
    if (i % 50 === 0) call('A', `alpha/src/f${(i / 50) % 12}.ts`)
    frame()
  }
  assert.equal(s.following?.key, 'A')
})

test('the camera glides after a far move, never jumps', () => {
  // A heads to a far file in another island: the camera must glide, never jump.
  const target = s.files.get('delta/pkg29/src/f3.ts')
  const start = { x: s.camera.x, y: s.camera.y, scale: s.camera.scale }
  const dist = Math.hypot(target.x - start.x, target.y - start.y)
  const path = []
  for (let i = 0; i < 600; i++) {
    if (i % 40 === 0) call('A', 'delta/pkg29/src/f3.ts', 'delta › main')
    frame()
    path.push({ x: s.camera.x, y: s.camera.y, scale: s.camera.scale })
  }
  let maxStep = 0
  let maxScaleStep = 0
  let maxAccel = 0
  let minScale = Infinity
  for (let i = 1; i < path.length; i++) {
    const step = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y)
    maxStep = Math.max(maxStep, step)
    maxScaleStep = Math.max(maxScaleStep, Math.abs(Math.log(path[i].scale / path[i - 1].scale)))
    minScale = Math.min(minScale, path[i].scale)
    if (i > 1) {
      const prev = Math.hypot(path[i - 1].x - path[i - 2].x, path[i - 1].y - path[i - 2].y)
      maxAccel = Math.max(maxAccel, Math.abs(step - prev))
    }
  }
  const end = path[path.length - 1]
  const a = s.agents.get('A')
  const left = Math.hypot(end.x - (a.x + target.x) / 2, end.y - (a.y + target.y) / 2)
  assert.ok(maxStep < dist * 0.04, 'no per-frame jump larger than 4% of the distance')
  assert.ok(maxAccel < dist * 0.005, 'no sudden change of speed')
  assert.ok(maxScaleStep < 0.05, 'zoom changes smoothly')
  assert.ok(left < 40, 'camera arrives at the agent and its work')
})

test('switching agents flies smoothly, zooming out and back in', () => {
  // Switch to agent D working at the far side of another island: a long flight, which should
  // pull out on the way and come back in, all smoothly.
  call('D', 'gamma/x/f4.ts', 'gamma › main')
  for (let i = 0; i < 120; i++) frame()
  s.setFollow('D')
  const dAgent = s.agents.get('D')
  const from = { x: s.camera.x, y: s.camera.y, scale: s.camera.scale }
  const far = Math.hypot(dAgent.x - from.x, dAgent.y - from.y)
  const flight = []
  for (let i = 0; i < 360; i++) {
    if (i % 40 === 0) call('D', 'gamma/x/f4.ts', 'gamma › main')
    frame()
    flight.push({ x: s.camera.x, y: s.camera.y, scale: s.camera.scale })
  }
  let fStep = 0
  let fAccel = 0
  let fZoom = 0
  let lowest = Infinity
  for (let i = 1; i < flight.length; i++) {
    const step = Math.hypot(flight[i].x - flight[i - 1].x, flight[i].y - flight[i - 1].y)
    fStep = Math.max(fStep, step)
    fZoom = Math.max(fZoom, Math.abs(Math.log(flight[i].scale / flight[i - 1].scale)))
    lowest = Math.min(lowest, flight[i].scale)
    if (i > 1) fAccel = Math.max(fAccel, Math.abs(step - Math.hypot(flight[i - 1].x - flight[i - 2].x, flight[i - 1].y - flight[i - 2].y)))
  }
  const fEnd = flight[flight.length - 1]
  assert.ok(fStep < far * 0.04, 'switching agents: no per-frame jump larger than 4% of the distance')
  assert.ok(fAccel < far * 0.005, 'switching agents: no sudden change of speed')
  assert.ok(fZoom < 0.05, 'switching agents: zoom changes smoothly')
  assert.ok(lowest < from.scale * 0.8 && fEnd.scale > lowest * 1.2, 'a long flight zooms out and back in')
  assert.ok(Math.hypot(fEnd.x - dAgent.x, fEnd.y - dAgent.y) < 60, 'arrives at D')
  s.setFollow('A')
  for (let i = 0; i < 360; i++) frame()
})

test('slow frames do not teleport the camera', () => {
  // The same kind of flight with janky frames (up to 0.3 s): no teleport.
  const back = s.files.get('alpha/docs/f2.ts')
  const d2 = Math.hypot(back.x - s.camera.x, back.y - s.camera.y)
  let worst = 0
  for (let i = 0; i < 300; i++) {
    if (i % 20 === 0) call('A', 'alpha/docs/f2.ts')
    const dt = i % 7 === 3 ? 0.3 : 1 / 60
    const before = { x: s.camera.x, y: s.camera.y }
    frame(dt)
    worst = Math.max(worst, Math.hypot(s.camera.x - before.x, s.camera.y - before.y) / d2)
  }
  assert.ok(worst < 0.25, 'a slow frame moves the camera only as far as that time allows')
})

test('follow active sticks with its pick', () => {
  // Follow active: B and C take turns; the pick must stick for a few seconds.
  s.setFollow(null)
  s.follow.auto = true
  call('B', 'gamma/x/f1.ts', 'gamma › main')
  frame()
  assert.equal(s.following?.key, 'B')
  let switches = 0
  let lastKey = 'B'
  const picks = []
  for (let i = 0; i < 60 * 30; i++) {
    // B and C alternate calls every 0.5 s for 12 s, then only C works.
    if (i % 30 === 0 && i < 60 * 12)
      call(i % 60 === 0 ? 'B' : 'C', i % 60 === 0 ? 'gamma/x/f2.ts' : 'alpha/test/f2.ts', i % 60 === 0 ? 'gamma › main' : 'alpha › main')
    if (i >= 60 * 12 && i % 30 === 0) call('C', 'alpha/test/f3.ts')
    frame()
    const k = s.following?.key
    if (k !== lastKey) {
      switches++
      picks.push(`${(i / 60).toFixed(1)}s→${k}`)
      lastKey = k
    }
  }
  assert.ok(switches <= 2, 'follow active does not ping-pong')
  assert.equal(s.following?.key, 'C', 'ends on the agent still working')
})

test('panning by hand pauses follow active', () => {
  // Manual pan pauses follow active.
  s.camera.manualUntil = clock + 30_000
  frame()
  assert.equal(s.following, null, 'manual camera pauses follow active')
})

test('the scene goes idle once nothing moves, so the panel can stop redrawing', () => {
  for (const a of s.agents.values()) a.state = 'done'
  let n = 0
  do frame()
  while (s.busy && n++ < 3000)
  assert.equal(s.busy, false)
  call('A', 'alpha/src/f1.ts')
  frame()
  assert.equal(s.busy, true, 'a new call wakes it up')
})

test('running tools: a ring, satellites and a label while they run, then gone', async () => {
  const { runLabel } = await import('../panel/render.js')
  const start = now
  const mk = (id, tool, detail, extra = {}) =>
    s.apply(
      { id, t: now, op: 'exec', tool, agent: 'claude', detail, ...extra },
      { agentKey: 'R', agentInfo: { name: 'R', ws: 'alpha › main', worktree: 'main' }, targets: [] }
    )
  mk('r1', 'Bash', 'npm run build')
  mk('r2', 'WebFetch', 'https://example.com')
  mk('r3', 'Bash', 'npm run dev', { bg: true })
  mk('r4', 'mcp__github__create_pull_request', 'Fix it')
  const r = s.agents.get('R')
  for (let i = 0; i < 180; i++) frame() // 3 s
  let act = s.activity(r)
  assert.deepEqual(
    act.running.map((c) => c.kind?.label),
    ['shell', 'web', 'shell', 'MCP']
  )
  assert.equal(act.shown.tool, 'github · create_pull_request')
  assert.equal(runLabel(act.running[0], now), '❯ Bash · npm run build · 3s')
  assert.equal(runLabel(act.running[2], now), '❯ Bash · npm run dev · background · 3s')
  assert.equal(s.busy, true)
  s.end('r1', now)
  s.end('r2', now)
  s.end('r3', start + 300) // returns at once, keeps running in the background
  s.end('r4', now)
  for (let i = 0; i < 180; i++) frame()
  act = s.activity(r)
  assert.deepEqual(
    act.running.map((c) => c.detail),
    ['npm run dev'],
    'only the background process is still shown'
  )
  for (let i = 0; i < 60 * 30; i++) frame()
  assert.equal(s.activity(r).running.length, 0, 'background processes are shown for a while, not forever')
  assert.equal(r.runs.length, 0, 'finished calls are forgotten')
})

test('a command that reads one file and writes another shows both, from its satellite', () => {
  const info = { agentKey: 'C2', agentInfo: { name: 'C2', ws: 'alpha › main', worktree: 'main' }, targets: ['alpha/out/all.ts', 'alpha/src/fresh.ts'] }
  s.apply({ id: 'mix1', t: now, op: 'write', ops: ['write', 'read'], tool: 'Bash', agent: 'claude', detail: 'cat fresh.ts > all.ts' }, info)
  const out = s.files.get('alpha/out/all.ts')
  const src = s.files.get('alpha/src/fresh.ts')
  assert.equal(out.lastOp, 'write')
  assert.equal(out.changes, 1)
  assert.equal(src.lastOp, 'read')
  assert.equal(src.reads, 1)
  assert.equal(src.changes, undefined)
  const beams = s.beams.filter((b) => b.call.id === 'mix1')
  assert.deepEqual(
    beams.map((b) => b.op),
    ['write', 'read']
  )
  assert.ok(
    s.ripples.some((r) => r.node === src),
    'the read file ripples'
  )
  assert.ok(!s.ripples.some((r) => r.node === out), 'the written file does not')
  const sats = s.satellites(1, 1)
  assert.ok(sats.has(beams[0].call), 'the running command has a satellite its beams start from')
})

test('a call whose end never arrives stops counting once the agent moves on', () => {
  const info = { agentKey: 'L', agentInfo: { name: 'L', ws: 'alpha › main', worktree: 'main' }, targets: [] }
  s.apply({ id: 'lost1', t: now, op: 'exec', tool: 'Bash', agent: 'claude', detail: 'sleep 1' }, info)
  s.apply({ id: 'lost2', t: now, op: 'exec', tool: 'Bash', agent: 'claude', detail: 'sleep 2' }, info)
  for (let i = 0; i < 60 * 5; i++) frame()
  assert.equal(s.activity(s.agents.get('L')).running.length, 2, 'parallel calls of one turn both run')
  s.apply({ id: 'next', t: now, op: 'read', tool: 'Read', agent: 'claude' }, info)
  assert.deepEqual(
    s.activity(s.agents.get('L')).running.map((c) => c.id),
    ['next'],
    'the next turn ends the earlier calls'
  )
})

test('a subagent is tethered to the agent that started it', () => {
  s.apply(
    { id: 'sub1', t: now, op: 'read', tool: 'Read', agent: 'claude' },
    { agentKey: 'A/reviewer', agentInfo: { name: 'A ↳ subagent', ws: 'alpha › main', worktree: 'main', parent: 'A' }, targets: ['alpha/src/f2.ts'] }
  )
  assert.equal(s.agents.get('A/reviewer').parent, 'A')
})

test('drawing works in both layouts, with hover and a pinned worktree', () => {
  // A canvas context that accepts every call; measureText returns a width.
  const ctx = new Proxy(
    {},
    {
      get: (o, k) => (k in o ? o[k] : k === 'measureText' ? () => ({ width: 10 }) : k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
      set: (o, k, v) => ((o[k] = v), true)
    }
  )
  const theme = { bg: '#000', fg: '#fff', muted: '#888', edge: '#333', font: 'sans-serif', dark: true }
  // An agent mid-way through a shell command and a background process, with a subagent.
  s.apply({ id: 'd1', t: now, op: 'exec', tool: 'Bash', agent: 'claude', detail: 'npm test' }, { agentKey: 'A', targets: [] })
  s.apply({ id: 'd2', t: now, op: 'exec', tool: 'Bash', agent: 'claude', detail: 'npm run dev', bg: true }, { agentKey: 'A', targets: [] })
  for (const mode of ['graph', 'tree']) {
    s.setLayoutMode(mode)
    for (let i = 0; i < 30; i++) frame()
    s.draw(ctx, W, H, theme)
    s.hover = { kind: 'file', node: s.files.get('alpha/src/api/f1.ts') }
    s.wtPin = { island: s.files.get('alpha/src/api/f1.ts').island, name: 'main' }
    s.draw(ctx, W, H, { ...theme, dark: false })
    s.hover = s.wtPin = null
  }
  assert.ok(s.legendBoxes.length > 0, 'worktree legends were laid out')
})

test('the visual guide explains every element, with an example each', async () => {
  const { guideHtml } = await import('../panel/guide.js')
  const html = guideHtml()
  for (const name of [
    'Project island',
    'Folder',
    'File',
    'Links',
    'Activity pie',
    'Worktree ring, split into arcs',
    'Activity glow',
    'Deleted',
    'Beams',
    'Read scan',
    'Sparks',
    'Agent orb',
    'Running a tool',
    'Process satellites',
    'Subagent',
    'Blocked',
    'Followed'
  ]) {
    assert.ok(html.includes(`<h4>${name}`), `guide explains "${name}"`)
  }
  const items = html.split('class="g-item"').length - 1
  assert.equal(html.split('<svg').length - 1, items, 'every item has an example')
  // Well-formed: every opened svg is closed.
  assert.equal(html.split('</svg>').length - 1, items)
})

test('cluster objects get an island of their own, typed by kind', async () => {
  const { registerIntegrations } = await import('../panel/palette.js')
  registerIntegrations([
    { scheme: 'k8s', label: 'Kubernetes', icon: '⎈', color: '#5b8def', levels: ['cluster', 'namespace', 'kind', 'name'], kinds: { Deployment: '#60a5fa' } }
  ])
  const info = {
    agentKey: 'K1',
    agentInfo: { name: 'K1', ws: 'beta › main', worktree: 'main' },
    targets: ['beta/infra/k8s/f1.ts', 'k8s:homelab/prod/Deployment/api', 'k8s:homelab/prod/Pod']
  }
  s.apply({ id: 'k8s1', t: now, op: 'edit', ops: ['read', 'edit', 'search'], tool: 'Bash', agent: 'claude', detail: 'kubectl apply -f f1.ts' }, info)
  const api = s.files.get('k8s:homelab/prod/Deployment/api')
  assert.equal(api.type, '⎈ Deployment')
  assert.equal(api.color, '#60a5fa')
  assert.equal(api.changes, 1)
  assert.equal(api.wts, null, 'cluster objects belong to no worktree')
  const island = api.island
  assert.equal(island.title, '⎈ homelab')
  assert.equal(island.worktrees.size, 0)
  assert.notEqual(island, s.files.get('beta/infra/k8s/f1.ts').island)
  // A listing of a whole kind is a search on its folder, not a file named "Pod".
  assert.ok(s.dirs.has('k8s:homelab/prod/Pod'))
  assert.ok(!s.files.has('k8s:homelab/prod/Pod'))
  assert.deepEqual(
    s.beams.filter((b) => b.call.id === 'k8s1').map((b) => b.op),
    ['read', 'edit', 'search']
  )
  for (let i = 0; i < 120; i++) frame()
  assert.ok(Number.isFinite(api.x) && Number.isFinite(api.y))
})

test('idle agents move out of the way, above their project; working ones stay at their files', () => {
  s.camera.manualUntil = 0
  call('P1', 'alpha/src/f3.ts')
  call('P2', 'alpha/src/f4.ts')
  call('W1', 'alpha/src/f5.ts', 'alpha › main', 60_000)
  s.setAgentState('P1', 'done')
  s.setAgentState('P2', 'waiting')
  s.setAgentState('W1', 'working')
  for (let i = 0; i < 60 * 10; i++) frame()
  const box = s.islandBox(s.files.get('alpha/src/f3.ts').island)
  for (const k of ['P1', 'P2']) {
    const a = s.agents.get(k)
    assert.ok(a.y < box.minY, `${k} parks above its project (${a.y.toFixed(0)} < ${box.minY.toFixed(0)})`)
  }
  const [p1, p2] = ['P1', 'P2'].map((k) => s.agents.get(k))
  assert.ok(Math.abs(p1.x - p2.x) * s.camera.scale > 100, 'parked agents sit side by side, names apart')
  const w1 = s.agents.get('W1')
  const f5 = s.files.get('alpha/src/f5.ts')
  assert.ok(Math.hypot(w1.x - f5.x, w1.y - f5.y) < 90, 'a working agent stays at its file')
  // Back to work: it flies down again.
  call('P1', 'alpha/src/f6.ts')
  for (let i = 0; i < 60 * 2; i++) frame()
  const f6 = s.files.get('alpha/src/f6.ts')
  assert.ok(Math.hypot(p1.x - f6.x, p1.y - f6.y) < 90, 'a parked agent returns to work')
})

test('fitting keeps everything clear of the agent list, the legends and island titles', () => {
  s.setFollow(null)
  s.follow.auto = false
  s.camera.manualUntil = 0
  s.viewInsets = { top: 220, bottom: 40 }
  for (let i = 0; i < 60 * 8; i++) frame()
  const cam = s.camera
  const toScreen = (x, y) => [(x - cam.x) * cam.scale + W / 2, (y - cam.y) * cam.scale + H / 2 + 16]
  for (const isl of s.root.children) {
    const box = s.islandBox(isl)
    const [, top] = toScreen(box.minX, box.minY)
    assert.ok(top - (isl.titleSpace ?? 30) >= 220 - 1, `${isl.name}'s title clears the agent list (${(top - (isl.titleSpace ?? 30)).toFixed(0)})`)
    for (const n of isl.members) {
      const [x, y] = toScreen(n.x, n.y)
      assert.ok(x >= 0 && x <= W && y <= H - 40, `${n.key} stays in the free area (${x.toFixed(0)}, ${y.toFixed(0)})`)
    }
  }
  delete s.viewInsets
})

test('options: clusters can be hidden one by one or all at once, and are saved', async () => {
  const store = new Map()
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }
  const { Settings } = await import('../panel/settings.js')
  const settings = new Settings(null)
  await settings.load()
  const heard = []
  settings.onChange((key, value) => heard.push(`${key}=${value}`))
  assert.ok(settings.shows('k8s:homelab/prod/Pod/api'))
  assert.ok(settings.shows('web-app/src/a.ts'))
  await settings.setClusterShown('homelab', false)
  await settings.setClusterShown('kind-dev', false)
  assert.equal(settings.get('hiddenClusters'), 'homelab, kind-dev')
  assert.ok(!settings.shows('k8s:homelab/prod/Pod/api'))
  assert.ok(settings.shows('k8s:spark/milkyway/Pod/x'))
  await settings.setClusterShown('homelab', true)
  assert.ok(settings.shows('k8s:homelab/prod/Pod/api'))
  await settings.set('kubernetes', false)
  assert.ok(!settings.shows('k8s:spark/milkyway/Pod/x'), 'no cluster shows with Kubernetes off')
  assert.ok(settings.shows('web-app/src/a.ts'), 'files always show')
  await settings.set('kubernetes', false) // unchanged: nobody is told
  await settings.set('kubernetes', 'yes') // the wrong type is refused
  assert.deepEqual(heard, ['hiddenClusters=homelab', 'hiddenClusters=homelab, kind-dev', 'hiddenClusters=kind-dev', 'kubernetes=false'])
  // Saved, so a fresh panel starts with the same choices.
  const again = new Settings(null)
  await again.load()
  assert.equal(again.get('kubernetes'), false)
  assert.equal(again.get('hiddenClusters'), 'kind-dev')
})

test('untouched files: off, in scope or everywhere, nothing else', async () => {
  const { Settings } = await import('../panel/settings.js')
  const settings = new Settings(null)
  settings.merge({ untouchedFiles: 'sometimes' })
  assert.equal(settings.get('untouchedFiles'), 'scope', 'an unknown stored value falls back to the default')
  await settings.set('untouchedFiles', 'all')
  assert.equal(settings.get('untouchedFiles'), 'all')
  await settings.set('untouchedFiles', true)
  await settings.set('untouchedFiles', 'everything')
  assert.equal(settings.get('untouchedFiles'), 'all', 'wrong values are refused')
  await settings.set('folderSize', 2.5)
  await settings.set('folderSize', 9)
  assert.equal(settings.get('folderSize'), 2.5, 'folder size stays between 1 and 4')
})

test('folder size: folders near the root grow, deeper ones less, files not at all', () => {
  s.addSkeleton(['depth-test/top/mid/deep/x.ts'])
  const dirs = [...s.dirs.values()].filter((d) => ['depth-test', 'top', 'deep'].includes(d.name))
  const project = dirs.find((d) => d.depth === 1)
  const top = dirs.find((d) => d.depth === 2)
  const deep = dirs.find((d) => d.depth === 4)
  assert.ok(project && top && deep, 'the scene has folders at several depths')
  const before = [s.dirRadius(project), s.dirRadius(top), s.dirRadius(deep)]
  s.setFolderSize(3)
  assert.ok(Math.abs(s.dirRadius(project) - before[0] * 3) < 1e-9, "the project's own node gets the full size")
  assert.ok(Math.abs(s.dirRadius(top) - before[1] * 2) < 1e-9, 'one level down, half the boost')
  assert.ok(Math.abs(s.dirRadius(deep) - before[2] * 1.25) < 1e-9, 'three levels down, an eighth')
  assert.ok(s.layoutDirty, 'the layout follows the new sizes')
  const file = s.files.get('depth-test/top/mid/deep/x.ts')
  assert.equal(s.fileScale(file), 1.125, "files get half their folder's boost")
  s.setFolderSize(1)
  assert.equal(s.dirRadius(top), before[1])
})

test('with effects off, calls draw beams but no ripples or sparks', () => {
  s.effects = false
  const ripples = s.ripples.length
  const sparks = s.sparks.length
  s.apply(
    { id: 'quiet1', t: now, op: 'edit', tool: 'Edit', agent: 'claude' },
    { agentKey: 'Q1', agentInfo: { name: 'Q1', ws: 'gamma' }, targets: ['gamma/x/f1.ts'] }
  )
  s.apply(
    { id: 'quiet2', t: now, op: 'read', tool: 'Read', agent: 'claude' },
    { agentKey: 'Q1', agentInfo: { name: 'Q1', ws: 'gamma' }, targets: ['gamma/x/f2.ts'] }
  )
  assert.equal(s.ripples.length, ripples)
  assert.equal(s.sparks.length, sparks)
  assert.ok(s.beams.some((b) => b.call.id === 'quiet1'))
  s.effects = true
})

test('hovering finds a node anywhere on its dot, at any zoom', () => {
  const f = s.files.get('alpha/src/f3.ts')
  const cam = s.camera
  const saved = { x: cam.x, y: cam.y, scale: cam.scale }
  for (const scale of [0.5, 4]) {
    cam.scale = scale
    cam.x = f.x
    cam.y = f.y
    const r = s.fileRadius(f, 1 / scale)
    // A screen point at 90% of the drawn radius, to the right of the centre.
    const sx = W / 2 + r * 0.9 * scale
    const sy = H / 2 + 16
    const hit = s.pick(sx, sy, W, H)
    assert.equal(hit?.node, f, `zoom ${scale}: the edge of the dot (${(r * scale).toFixed(0)}px) counts`)
  }
  Object.assign(cam, saved)
})

test('in the tree view too, idle agents park above the project title, not inside the project', () => {
  s.setLayoutMode('tree')
  s.camera.manualUntil = 0
  call('T1', 'beta/lib/f2.ts', 'beta › main')
  s.setAgentState('T1', 'done')
  for (let i = 0; i < 60 * 10; i++) frame()
  const isl = s.files.get('beta/lib/f2.ts').island
  const top = Math.min(...isl.members.map((n) => n.y))
  const a = s.agents.get('T1')
  const clearance = (top - a.y) * s.camera.scale
  assert.ok(clearance > (isl.titleSpace ?? 30), `parked ${clearance.toFixed(0)}px above the island's top node, past its title`)
  s.setLayoutMode('graph')
})

test('an agent waiting for you parks even if a call of its never reported an end', () => {
  s.camera.manualUntil = 0
  // A command whose end never arrives (no `end`), then the agent goes back to waiting.
  s.apply(
    { id: 'stuck', t: now, op: 'exec', tool: 'Bash', agent: 'claude', detail: 'git push' },
    { agentKey: 'S1', agentInfo: { name: 'S1', ws: 'gamma › main', worktree: 'main' }, targets: ['gamma/x/f2.ts'] }
  )
  s.setAgentState('S1', 'waiting')
  for (let i = 0; i < 60 * 10; i++) frame()
  const a = s.agents.get('S1')
  assert.ok(s.parkingSpots([...s.agents.values()], s.liveTargets()).has(a), 'it has a parking spot despite the open call')
  const isl = s.files.get('gamma/x/f2.ts').island
  const clearance = (s.islandBox(isl).minY - a.y) * s.camera.scale
  assert.ok(clearance > (isl.titleSpace ?? 30), `parks above its project's title (${clearance.toFixed(0)}px above its top)`)
})
