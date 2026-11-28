// The animated scene: the repository as a graph (an Obsidian-style force simulation, or a tidy
// balloon tree), agents that fly to the files they touch, and beams for each tool call.
// Pure canvas, no deps.

export const OP_COLORS = {
  read: '#4ea1ff',
  edit: '#ffb020',
  write: '#3ddc84',
  delete: '#ff5c5c',
  search: '#b07cff',
  exec: '#8a93a6',
  other: '#8a93a6'
}
export const OP_LABELS = { read: 'read', edit: 'edit', write: 'write', delete: 'delete', search: 'search' }

const AGENT_HUES = [188, 322, 42, 138, 268, 12, 88, 220, 300, 160]
const BEAM_FADE = 1400
const DEFAULT_CALL_MS = 1200
const GOLDEN = 2.399963229728653

function hash(s) {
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

export function extColor(name) {
  return fileType(name).color
}

export function agentColor(index) {
  return `hsl(${AGENT_HUES[index % AGENT_HUES.length]} 90% 62%)`
}

/** Radius of a folder's file cluster (files sit on a golden-angle spiral around it). */
function clusterRadius(n) {
  return n ? 10 + 5.2 * Math.sqrt(n - 1) : 6
}

/**
 * A spot just beside `node`, so new nodes sprout from their parent, on the side facing away from
 * the grandparent so they don't start out tangled (deterministic per key).
 */
function sprout(node, key, r) {
  if (!node) return { x: 0, y: 0 }
  const jitter = hash(key) / 4294967296
  const up = node.parent
  const a = up && (node.x !== up.x || node.y !== up.y) ? Math.atan2(node.y - up.y, node.x - up.x) + (jitter - 0.5) * 2 : jitter * Math.PI * 2
  return { x: node.x + Math.cos(a) * r, y: node.y + Math.sin(a) * r }
}

function makeDir(key, name, parent) {
  const { x, y } = sprout(parent, key, 12)
  return { key, name, parent, depth: parent ? parent.depth + 1 : 0, children: [], files: [], x, y, vx: 0, vy: 0, tx: x, ty: y, radius: clusterRadius(0), ring: 0, arc: 0, extent: 0, heat: 0 }
}

// Force simulation, after d3-force: springs along links, Barnes-Hut repulsion, a weak pull to the
// centre, velocity decay, and an "alpha" temperature that cools so the graph comes to rest.
const FILE_LINK = 16
const DIR_LINK = 34
const ROOT_LINK = 90
const FILE_CHARGE = -15
const DIR_CHARGE = -40
const GRAVITY = 0.03
const VELOCITY_DECAY = 0.4
const ALPHA_DECAY = 1 - Math.pow(0.001, 1 / 300)
const ALPHA_MIN = 0.002
const THETA2 = 0.81
const MIN2 = 1
const MAX2 = 250 * 250

export class Scene {
  constructor() {
    this.reset()
  }

  reset() {
    this.root = makeDir('', '', null)
    this.dirs = new Map([['', this.root]])
    this.files = new Map()
    this.agents = new Map()
    this.beams = []
    this.sparks = []
    this.calls = new Map()
    this.now = Date.now()
    this.agentCount = 0
    this.camera = { x: 0, y: 0, scale: 1, manualUntil: 0 }
    this.hover = null
    this.labelMode ??= 'name'
    this.layoutMode ??= 'graph'
    this.layoutDirty = true
    this.alpha = 1
    this.alphaTarget = 0
    this.nodes = []
  }

  /** 'graph' (force simulation, like Obsidian's graph view) or 'tree' (balloon layout). */
  setLayoutMode(mode) {
    if (mode === this.layoutMode) return
    this.layoutMode = mode
    this.layoutDirty = true
    this.focusFor = null
    for (const n of this.nodes) n.vx = n.vy = 0
    this.alpha = 0.6
  }

  /** Something changed shape: lay out again, and warm the simulation up so it can adjust. */
  changed() {
    this.layoutDirty = true
    this.alpha = Math.max(this.alpha, 0.3)
  }

  /** Dragging a node pins it under the pointer and keeps the simulation warm around it. */
  grab(node) {
    node.fx = node.x
    node.fy = node.y
    this.alphaTarget = 0.3
    this.alpha = Math.max(this.alpha, 0.3)
  }

  dragTo(node, x, y) {
    node.fx = x
    node.fy = y
  }

  release(node) {
    node.fx = node.fy = undefined
    this.alphaTarget = 0
  }

  /** The nodes linked to `node` (itself included), for hover highlighting. Cached per node. */
  neighbours(node) {
    if (this.focusFor === node) return this.focusSet
    const set = new Set([node])
    if (this.layoutMode === 'graph') {
      if (node.link) set.add(node.link)
      for (const n of this.nodes) if (n.link === node) set.add(n)
    } else {
      if (node.dir) set.add(node.dir)
      if (node.children) {
        if (node.parent) set.add(node.parent)
        for (const c of node.children) set.add(c)
        for (const f of node.files) set.add(f)
      }
    }
    this.focusFor = node
    this.focusSet = set
    return set
  }

  dir(key) {
    let d = this.dirs.get(key)
    if (d) return d
    const slash = key.lastIndexOf('/')
    const parent = this.dir(slash < 0 ? '' : key.slice(0, slash))
    d = makeDir(key, slash < 0 ? key : key.slice(slash + 1), parent)
    parent.children.push(d)
    this.dirs.set(key, d)
    this.changed()
    return d
  }

  /** The file node for a '/'-separated key, made (dim, untouched) when new. */
  file(key) {
    let f = this.files.get(key)
    if (f) return f
    const slash = key.lastIndexOf('/')
    const dir = this.dir(slash < 0 ? '' : key.slice(0, slash))
    const name = slash < 0 ? key : key.slice(slash + 1)
    f = {
      key,
      name,
      dir,
      index: dir.files.length,
      type: fileType(name).label,
      color: fileType(name).color,
      ...sprout(dir, key, 8),
      vx: 0,
      vy: 0,
      touches: 0,
      lastTouch: 0,
      lastOp: null,
      heat: 0,
      deleted: false
    }
    dir.files.push(f)
    dir.radius = clusterRadius(dir.files.length)
    this.files.set(key, f)
    this.changed()
    return f
  }

  /** Add repository files as an untouched skeleton. */
  addSkeleton(keys) {
    for (const k of keys) this.file(k)
  }

  /** How agents are labelled: 'name' (terminal title / task), 'workspace', or 'both'. */
  labelFor(a, mode = this.labelMode) {
    const kind = a.kind ? a.kind[0].toUpperCase() + a.kind.slice(1) : 'Agent'
    const name = a.name || kind
    if (mode === 'workspace') return a.ws ? `${kind} · ${a.ws}` : name
    if (mode === 'both') return a.ws ? `${name} — ${a.ws}` : name
    return name
  }

  /** `info` is { name?, ws?, kind? }; known fields update an existing agent. */
  agent(key, info = {}) {
    let a = this.agents.get(key)
    if (a) {
      if (info.name) a.name = info.name
      if (info.ws) a.ws = info.ws
      return a
    }
    const angle = this.agentCount * GOLDEN
    a = {
      key,
      name: info.name || '',
      ws: info.ws || '',
      kind: info.kind || 'agent',
      color: agentColor(this.agentCount++),
      x: Math.cos(angle) * 220,
      y: Math.sin(angle) * 220,
      vx: 0,
      vy: 0,
      targets: [],
      lastActive: 0,
      state: 'working',
      action: '',
      trail: []
    }
    this.agents.set(key, a)
    return a
  }

  /**
   * Show one tool call. `targets` are file keys (or dir keys for searches).
   * `instant` applies its effect on the tree without animating (seek / backfill).
   */
  apply(call, { agentKey, agentInfo = {}, targets, instant = false }) {
    const a = this.agent(agentKey, { kind: call.agent, ...agentInfo })
    const nodes = []
    for (const key of targets) {
      if (call.op === 'search' && !/\.[A-Za-z0-9]{1,8}$/.test(key)) nodes.push(this.dir(key))
      else {
        const f = this.file(key)
        if (call.op !== 'search') {
          f.touches++
          f.lastTouch = call.t
          f.lastOp = call.op
          f.deleted = call.op === 'delete'
        }
        nodes.push(f)
      }
    }
    const first = targets[0] ? targets[0].split('/').pop() : ''
    a.action = `${call.tool}${first ? ' ' + first : call.detail ? ' ' + call.detail : ''}`
    a.lastActive = Math.max(a.lastActive, call.end ?? call.t)
    if (nodes.length) a.targets = nodes
    if (instant) return
    for (const n of nodes) {
      n.heat = 1
      if (n.dir) n.dir.heat = Math.max(n.dir.heat, 0.6)
    }
    const record = { id: call.id, agent: a, start: call.t, end: call.end, op: call.op, nodes }
    this.calls.set(call.id, record)
    for (const n of nodes) this.beams.push({ call: record, node: n, seed: Math.random() })
    if (call.op === 'edit' || call.op === 'write' || call.op === 'delete') {
      for (const n of nodes.slice(0, 6)) this.burst(n, OP_COLORS[call.op], call.op === 'write' ? 14 : 9)
    }
    if (this.calls.size > 400) {
      for (const [id, c] of this.calls) {
        if (c.end !== undefined && c.end < this.now - BEAM_FADE * 2) this.calls.delete(id)
      }
    }
  }

  end(id, t) {
    const c = this.calls.get(id)
    if (c) c.end = t
  }

  setAgentState(key, state, name) {
    const a = this.agents.get(key)
    if (!a) return
    if (state) a.state = state
    if (name) a.name = name
  }

  burst(node, color, n) {
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2
      const sp = 30 + Math.random() * 60
      this.sparks.push({ x: node.x, y: node.y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life: 1, color })
    }
    if (this.sparks.length > 600) this.sparks.splice(0, this.sparks.length - 600)
  }

  callEnd(c) {
    return c.end ?? Math.max(this.now, c.start + DEFAULT_CALL_MS)
  }

  /**
   * Balloon tree layout. Every folder's subtree is wrapped in a bounding circle. Bottom-up, a folder
   * puts its children's circles side by side on a ring around itself, in a wedge facing away from
   * its parent (the root uses the whole circle), then wraps its own file cluster and those circles
   * in the smallest circle centred on its heading. That circle sits `shift` ahead of the folder,
   * towards its children, which keeps deep chains growing linearly, not doubling per level.
   * Top-down, children are placed so their circles touch the ring without overlapping each other
   * or the parent's files. Branches cannot cross. Children are ordered by name so the shape is
   * stable as the tree grows.
   */
  layout() {
    this.layoutDirty = false
    this.layoutAt = performance.now()
    const GAP = 12
    const WEDGE = Math.PI * 1.5
    const PASS_STEP = 9
    const measure = (d) => {
      for (const c of d.children) measure(c)
      if (d.children.length > 1) d.children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      d.shift = 0
      if (!d.children.length) {
        d.extent = d.radius
        return
      }
      // A folder with no files and one subfolder (src/main/java/...) is just a short step.
      if (d.parent && !d.files.length && d.children.length === 1) {
        const c = d.children[0]
        d.ring = PASS_STEP + c.shift
        c.dist = d.ring
        c.rel = 0
        d.shift = d.ring
        d.extent = Math.max(c.extent, d.ring + d.radius)
        return
      }
      let widest = 0
      for (const c of d.children) widest = Math.max(widest, c.extent)
      const wedge = d.parent ? WEDGE : Math.PI * 2
      // Exact angular width of a child circle on a ring (chord, not arc), plus a gap.
      const width = (c, ring) => 2 * Math.asin(Math.min(1, (c.extent + GAP / 2) / ring))
      const total = (ring) => d.children.reduce((sum, c) => sum + width(c, ring), 0)
      // The ring only has to fit the children side by side; each child then sits at least far
      // enough out to clear this folder's files (further out only narrows its angle, so it stays safe).
      let lo = d.radius + GAP
      let hi = lo
      while (total(hi) > wedge) hi *= 1.6
      if (total(lo) > wedge) {
        for (let i = 0; i < 30; i++) {
          const mid = (lo + hi) / 2
          if (total(mid) > wedge) lo = mid
          else hi = mid
        }
        d.ring = hi
      } else d.ring = lo
      // Child circle centres, as angles relative to the heading (the root spreads them all round).
      const used = total(d.ring)
      const share = d.parent ? 1 : (Math.PI * 2) / used
      let a = -(used * share) / 2
      for (const c of d.children) {
        const w = width(c, d.ring) * share
        c.rel = d.children.length === 1 ? 0 : a + w / 2
        c.dist = Math.max(d.ring, d.radius + c.extent + GAP)
        a += w
      }
      // Smallest enclosing circle centred on the heading axis (the root stays centred).
      const radiusAt = (s) => {
        let r = d.radius + s
        for (const c of d.children) {
          const x = Math.cos(c.rel) * c.dist - s
          const y = Math.sin(c.rel) * c.dist
          r = Math.max(r, Math.hypot(x, y) + c.extent)
        }
        return r
      }
      if (!d.parent) {
        d.extent = radiusAt(0)
        return
      }
      let s0 = 0
      let s1 = Math.max(...d.children.map((c) => c.dist))
      for (let i = 0; i < 28; i++) {
        const m1 = s0 + (s1 - s0) / 3
        const m2 = s1 - (s1 - s0) / 3
        if (radiusAt(m1) <= radiusAt(m2)) s1 = m2
        else s0 = m1
      }
      d.shift = (s0 + s1) / 2
      d.extent = radiusAt(d.shift)
    }
    const place = (d, x, y, heading) => {
      d.tx = x
      d.ty = y
      for (const c of d.children) {
        const angle = heading + c.rel
        // The child's circle centre lies on the ring; the child itself sits `shift` closer in.
        const dist = c.dist - c.shift
        place(c, x + Math.cos(angle) * dist, y + Math.sin(angle) * dist, angle)
      }
    }
    measure(this.root)
    place(this.root, 0, 0, -Math.PI / 2)
  }

  /**
   * Rebuild the graph after it changed shape. A folder with no files and a single subfolder
   * (src/main/java/...) is not a node of its own: the chain shows as one node, "main/java/com".
   * Every node links to its nearest visible parent folder.
   */
  index() {
    const nodes = []
    this.passes = []
    for (const d of this.dirs.values()) {
      d.pass = !!(d.parent && !d.files.length && d.children.length === 1)
      d.deg = 0
      d.charge = DIR_CHARGE
      if (d.pass) this.passes.push(d)
      else nodes.push(d)
    }
    for (const d of nodes) {
      let p = d.parent
      const names = [d.name]
      while (p && p.pass) {
        names.unshift(p.name)
        p = p.parent
      }
      d.link = p
      d.label = names.length > 2 ? '…/' + names.slice(-2).join('/') : names.join('/')
    }
    for (const f of this.files.values()) {
      f.link = f.dir
      f.deg = 0
      f.charge = FILE_CHARGE
      nodes.push(f)
    }
    for (const n of nodes) {
      if (!n.link) continue
      n.deg++
      n.link.deg++
    }
    for (const n of nodes) {
      n.deg ||= 1
      // Busy folders push harder, so big subtrees and separate workspaces get room of their own.
      if (n.children) n.charge = DIR_CHARGE * (1 + Math.sqrt(n.deg) * 0.5)
    }
    // Deepest first, so each hidden folder can take the position of the node below it.
    this.passes.sort((a, b) => b.depth - a.depth)
    this.nodes = nodes
    this.focusFor = null
  }

  /**
   * When most of the graph is new (first load, switching scope), start it from the tidy tree
   * layout, shrunk a little: the simulation then relaxes an untangled shape instead of trying to
   * untangle a knot. A few new nodes just sprout from their parent.
   */
  seed() {
    const fresh = this.nodes.filter((n) => !n.placed)
    if (fresh.length > 40 && fresh.length > this.nodes.length * 0.3) {
      this.layout()
      const k = 0.5
      for (const d of this.dirs.values()) {
        if (d.placed) continue
        d.x = d.tx * k
        d.y = d.ty * k
      }
      for (const f of this.files.values()) {
        if (f.placed) continue
        const r = 4 + 3 * Math.sqrt(f.index)
        const ang = f.index * GOLDEN
        f.x = f.dir.x + Math.cos(ang) * r
        f.y = f.dir.y + Math.sin(ang) * r
      }
      this.alpha = 1
    }
    for (const n of this.nodes) n.placed = true
  }

  /** Hidden chain folders sit where the node they lead to is (beams to them still land). */
  placePasses() {
    for (const d of this.passes) {
      d.x = d.children[0].x
      d.y = d.children[0].y
    }
  }

  /** One tick of the force simulation. */
  tick() {
    const nodes = this.nodes
    const alpha = this.alpha
    // Springs: every file to its folder, every folder to its parent. The end with fewer links
    // moves more, and busy hubs get softer springs (as d3's link force does).
    for (const n of nodes) {
      const p = n.link
      if (!p) continue
      let x = n.x + n.vx - p.x - p.vx
      let y = n.y + n.vy - p.y - p.vy
      if (!x && !y) x = (Math.random() - 0.5) * 1e-6
      const len = Math.sqrt(x * x + y * y)
      const k = ((len - (n.dir ? FILE_LINK : p.parent ? DIR_LINK : ROOT_LINK)) / len) * alpha / Math.min(n.deg, p.deg)
      x *= k
      y *= k
      const b = p.deg / (p.deg + n.deg)
      n.vx -= x * b
      n.vy -= y * b
      p.vx += x * (1 - b)
      p.vy += y * (1 - b)
    }
    // Repulsion between every pair of nodes, approximated with a quadtree (Barnes-Hut).
    const tree = buildQuad(nodes)
    for (const n of nodes) repel(n, tree, alpha)
    // A gentle pull to the centre keeps separate workspaces from drifting off.
    for (const n of nodes) {
      n.vx -= n.x * GRAVITY * alpha
      n.vy -= n.y * GRAVITY * alpha
    }
    for (const n of nodes) {
      if (n.fx !== undefined) {
        n.x = n.fx
        n.y = n.fy
        n.vx = n.vy = 0
        continue
      }
      n.vx *= 1 - VELOCITY_DECAY
      n.vy *= 1 - VELOCITY_DECAY
      n.x += n.vx
      n.y += n.vy
    }
    this.alpha += (this.alphaTarget - alpha) * ALPHA_DECAY
  }

  /** Advance by `dt` seconds of animation, with the scene clock at `now`. */
  step(dt, now) {
    this.now = now
    // Real frame time, so the layout settles even when frames are throttled.
    const rawDt = Math.min(dt, 0.5)
    dt = Math.min(dt, 0.05)
    if (this.layoutMode === 'graph') {
      if (this.layoutDirty) {
        this.layoutDirty = false
        this.index()
        this.seed()
      }
      // One tick per frame, a few more to catch up when frames are slow; none once it is at rest.
      const ticks = Math.min(4, Math.max(1, Math.round(rawDt * 60)))
      for (let i = 0; i < ticks && (this.alpha > ALPHA_MIN || this.alphaTarget); i++) this.tick()
      this.placePasses()
    } else {
      // Folders glide to the places the balloon layout gives them; files sit on a golden-angle
      // spiral around their folder.
      if (this.layoutDirty) {
        this.layout()
        this.index()
      }
      const glide = 1 - Math.exp(-rawDt * 3.5)
      for (const d of this.dirs.values()) {
        d.x += (d.tx - d.x) * glide
        d.y += (d.ty - d.y) * glide
      }
      const ease = 1 - Math.exp(-dt * 10)
      for (const f of this.files.values()) {
        const r = 7 + 5.2 * Math.sqrt(f.index)
        const ang = f.index * GOLDEN
        f.x += (f.dir.x + Math.cos(ang) * r - f.x) * ease
        f.y += (f.dir.y + Math.sin(ang) * r - f.y) * ease
      }
    }
    for (const d of this.dirs.values()) d.heat = Math.max(0, d.heat - dt * 0.4)
    for (const f of this.files.values()) f.heat = Math.max(0, f.heat - dt * 0.35)
    // Agents glide toward what they work on, and keep a little distance from each other.
    const agents = [...this.agents.values()]
    for (const a of agents) {
      const live = this.beams.filter((b) => b.call.agent === a && this.now <= this.callEnd(b.call) + BEAM_FADE)
      const targets = live.length ? live.map((b) => b.node) : a.targets
      if (targets.length) {
        let tx = 0
        let ty = 0
        for (const t of targets) {
          tx += t.x
          ty += t.y
        }
        tx /= targets.length
        ty /= targets.length
        // Hover beside the target, on the side away from the tree's centre.
        const away = Math.atan2(ty, tx) || 0
        tx += Math.cos(away) * 46
        ty += Math.sin(away) * 46
        a.vx += (tx - a.x) * 5 * dt
        a.vy += (ty - a.y) * 5 * dt
      }
      for (const b of agents) {
        if (b === a) continue
        const dx = a.x - b.x
        const dy = a.y - b.y
        const d2 = dx * dx + dy * dy
        if (d2 < 3600 && d2 > 0.01) {
          const d = Math.sqrt(d2)
          a.vx += (dx / d) * (60 - d) * 6 * dt
          a.vy += (dy / d) * (60 - d) * 6 * dt
        }
      }
      a.vx *= 0.9
      a.vy *= 0.9
      a.x += a.vx * dt * 2.2
      a.y += a.vy * dt * 2.2
      a.trail.push(a.x, a.y)
      if (a.trail.length > 36) a.trail.splice(0, 2)
    }
    for (const s of this.sparks) {
      s.x += s.vx * dt
      s.y += s.vy * dt
      s.vx *= 0.94
      s.vy *= 0.94
      s.life -= dt * 1.4
    }
    this.sparks = this.sparks.filter((s) => s.life > 0)
    this.beams = this.beams.filter((b) => this.now <= this.callEnd(b.call) + BEAM_FADE && this.now >= b.call.start - 50)
  }

  bounds() {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    const add = (x, y, r) => {
      if (x - r < minX) minX = x - r
      if (y - r < minY) minY = y - r
      if (x + r > maxX) maxX = x + r
      if (y + r > maxY) maxY = y + r
    }
    if (this.layoutMode === 'graph') for (const n of this.nodes) add(n.x, n.y, 6)
    else for (const d of this.dirs.values()) add(d.x, d.y, d.radius + 4)
    for (const a of this.agents.values()) if (this.agentVisible(a)) add(a.x, a.y, 24)
    if (minX === Infinity) return { minX: -100, minY: -100, maxX: 100, maxY: 100 }
    return { minX, minY, maxX, maxY }
  }

  agentVisible(a) {
    return this.now - a.lastActive < 5 * 60_000 || a.state === 'working' || a.state === 'blocked'
  }

  updateCamera(w, h, dt) {
    const cam = this.camera
    if (performance.now() < cam.manualUntil) return
    const b = this.bounds()
    const pad = 46
    const bw = Math.max(80, b.maxX - b.minX)
    const bh = Math.max(80, b.maxY - b.minY)
    const scale = Math.max(0.01, Math.min(2.2, Math.min((w - pad * 2) / bw, (h - pad * 2 - 40) / bh)))
    // Ease, but jump when the view is far off (first load, big jumps in tree size).
    const off = Math.abs(Math.log(scale / cam.scale)) > Math.log(2.5)
    const k = off ? 1 : 1 - Math.exp(-dt * 2.2)
    cam.scale += (scale - cam.scale) * k
    cam.x += ((b.minX + b.maxX) / 2 - cam.x) * k
    cam.y += ((b.minY + b.maxY) / 2 - cam.y) * k
  }

  toWorld(sx, sy, w, h) {
    const cam = this.camera
    return { x: (sx - w / 2) / cam.scale + cam.x, y: (sy - h / 2 - 16) / cam.scale + cam.y }
  }

  /** The nearest file, folder or agent under a screen point, for the tooltip and dragging. */
  pick(sx, sy, w, h) {
    const p = this.toWorld(sx, sy, w, h)
    const reach = 10 / this.camera.scale
    let best = null
    let bestD = reach * reach
    for (const a of this.agents.values()) {
      if (!this.agentVisible(a)) continue
      const d = (a.x - p.x) ** 2 + (a.y - p.y) ** 2
      if (d < bestD * 2.5) {
        best = { kind: 'agent', node: a }
        bestD = d
      }
    }
    if (best) return best
    for (const f of this.files.values()) {
      const d = (f.x - p.x) ** 2 + (f.y - p.y) ** 2
      if (d < bestD) {
        best = { kind: 'file', node: f }
        bestD = d
      }
    }
    for (const dir of this.dirs.values()) {
      if (!dir.parent || (dir.pass && this.layoutMode === 'graph')) continue
      const r = this.dirRadius(dir)
      const d = (dir.x - p.x) ** 2 + (dir.y - p.y) ** 2
      if (d < Math.max(bestD, r * r)) {
        best = { kind: 'dir', node: dir }
        bestD = d
      }
    }
    return best
  }

  /** Folder dot size, by how many links it has (as Obsidian sizes notes). */
  dirRadius(d) {
    return this.layoutMode === 'graph' ? 2.4 + Math.sqrt(d.deg ?? 1) * 1.1 : 0
  }

  draw(ctx, w, h, theme) {
    const cam = this.camera
    const s = cam.scale
    ctx.save()
    ctx.fillStyle = theme.bg
    ctx.fillRect(0, 0, w, h)
    ctx.translate(w / 2, h / 2 + 16)
    ctx.scale(s, s)
    ctx.translate(-cam.x, -cam.y)
    const px = 1 / s

    const graph = this.layoutMode === 'graph'
    // Hovering a node highlights it and its links, and fades the rest (as in Obsidian).
    const focus = this.hover && this.hover.kind !== 'agent' ? this.neighbours(this.hover.node) : null
    const dim = (n) => (focus && !focus.has(n) ? 0.18 : 1)

    // Links.
    ctx.lineCap = 'round'
    if (graph) {
      ctx.lineWidth = 0.9 * px
      ctx.strokeStyle = theme.edge
      ctx.globalAlpha = focus ? 0.35 : 1
      ctx.beginPath()
      for (const n of this.nodes) {
        const p = n.link
        if (!p) continue
        ctx.moveTo(p.x, p.y)
        ctx.lineTo(n.x, n.y)
      }
      ctx.stroke()
      ctx.globalAlpha = 1
      // Links of busy folders and of the hovered node stand out.
      ctx.strokeStyle = theme.fg
      ctx.lineWidth = 1.3 * px
      for (const n of this.nodes) {
        const p = n.link
        if (!p) continue
        const lit = focus ? (focus.has(n) && focus.has(p) && (n === this.hover.node || p === this.hover.node) ? 0.7 : 0) : n.heat * 0.5
        if (lit < 0.03) continue
        ctx.globalAlpha = lit
        ctx.beginPath()
        ctx.moveTo(p.x, p.y)
        ctx.lineTo(n.x, n.y)
        ctx.stroke()
      }
      ctx.globalAlpha = 1
    } else {
      for (const d of this.dirs.values()) {
        if (!d.parent) continue
        const p = d.parent
        ctx.strokeStyle = d.heat > 0.02 ? mix(theme.edge, theme.fg, d.heat * 0.6) : theme.edge
        ctx.lineWidth = Math.max(0.6, 2.2 - d.depth * 0.3) * px * Math.min(1.6, Math.max(0.7, s))
        ctx.globalAlpha = dim(d)
        ctx.beginPath()
        ctx.moveTo(p.x, p.y)
        ctx.lineTo(d.x, d.y)
        ctx.stroke()
      }
      ctx.globalAlpha = 1
    }

    // Folder dots (graph view).
    if (graph) {
      for (const d of this.dirs.values()) {
        if (!d.parent || d.pass) continue
        const r = Math.max(1.6 * px, this.dirRadius(d))
        ctx.globalAlpha = dim(d) * (d === this.hover?.node ? 1 : 0.85)
        ctx.fillStyle = d.heat > 0.05 || d === this.hover?.node ? theme.fg : theme.muted
        ctx.beginPath()
        ctx.arc(d.x, d.y, r, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    // Files.
    const glow = theme.dark
    for (const f of this.files.values()) {
      const touched = f.touches > 0
      // At least ~1.5 screen pixels, so files stay visible when zoomed far out.
      const r = Math.max((touched ? 1.5 : 1) * px, (touched ? 2.6 + Math.min(3, Math.log2(1 + f.touches) * 0.8) : 1.8) + f.heat * 3)
      ctx.globalAlpha = (f.deleted ? 0.25 : touched ? 1 : graph ? (theme.dark ? 0.55 : 0.6) : theme.dark ? 0.3 : 0.4) * dim(f)
      if (f === this.hover?.node) ctx.globalAlpha = 1
      if (f.heat > 0.05) {
        const c = OP_COLORS[f.lastOp] || f.color
        ctx.fillStyle = c
        ctx.globalAlpha = f.heat * (glow ? 0.35 : 0.22)
        ctx.beginPath()
        ctx.arc(f.x, f.y, r + 7 * f.heat + 2, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalAlpha = dim(f)
      }
      ctx.fillStyle = f.color
      ctx.beginPath()
      ctx.arc(f.x, f.y, r, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    // Beams.
    if (glow) ctx.globalCompositeOperation = 'lighter'
    for (const b of this.beams) {
      const c = b.call
      const end = this.callEnd(c)
      const fade = this.now > end ? 1 - (this.now - end) / BEAM_FADE : 1
      if (fade <= 0) continue
      const a = c.agent
      const n = b.node
      const color = OP_COLORS[c.op] || OP_COLORS.other
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.55 * fade
      ctx.lineWidth = 1.6 * px
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(n.x, n.y)
      ctx.stroke()
      // Packets run toward the agent for reads, toward the file for changes.
      const inbound = c.op === 'read' || c.op === 'search'
      ctx.fillStyle = color
      ctx.globalAlpha = 0.95 * fade
      for (let i = 0; i < 3; i++) {
        let u = ((this.now - c.start) / 700 + i / 3 + b.seed) % 1
        if (inbound) u = 1 - u
        ctx.beginPath()
        ctx.arc(a.x + (n.x - a.x) * u, a.y + (n.y - a.y) * u, 2.1 * px * Math.min(1.5, Math.max(0.8, s)), 0, Math.PI * 2)
        ctx.fill()
      }
    }
    for (const sp of this.sparks) {
      ctx.globalAlpha = Math.max(0, sp.life) * 0.9
      ctx.fillStyle = sp.color
      ctx.fillRect(sp.x - px, sp.y - px, 2.2 * px, 2.2 * px)
    }
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'

    // Agents.
    for (const a of this.agents.values()) {
      if (!this.agentVisible(a)) continue
      const idle = a.state === 'done' || a.state === 'waiting'
      ctx.globalAlpha = idle ? 0.55 : 1
      if (a.trail.length > 4) {
        ctx.strokeStyle = a.color
        ctx.lineWidth = 2 * px
        for (let i = 2; i < a.trail.length; i += 2) {
          ctx.globalAlpha = (i / a.trail.length) * (idle ? 0.15 : 0.35)
          ctx.beginPath()
          ctx.moveTo(a.trail[i - 2], a.trail[i - 1])
          ctx.lineTo(a.trail[i], a.trail[i + 1])
          ctx.stroke()
        }
      }
      ctx.globalAlpha = idle ? 0.55 : 1
      const r = 8 * px * Math.min(1.4, Math.max(0.85, s))
      const pulse = a.state === 'working' ? 1 + 0.25 * Math.sin(performance.now() / 220) : 1
      if (glow || !idle) {
        const g = ctx.createRadialGradient(a.x, a.y, r * 0.3, a.x, a.y, r * 3 * pulse)
        g.addColorStop(0, withAlpha(a.color, 0.55))
        g.addColorStop(1, withAlpha(a.color, 0))
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(a.x, a.y, r * 3 * pulse, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.fillStyle = a.color
      ctx.beginPath()
      ctx.arc(a.x, a.y, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.lineWidth = 2 * px
      ctx.strokeStyle = theme.bg
      ctx.stroke()
      if (a.state === 'blocked') {
        ctx.strokeStyle = OP_COLORS.edit
        ctx.lineWidth = 2 * px
        ctx.setLineDash([3 * px, 3 * px])
        ctx.beginPath()
        ctx.arc(a.x, a.y, r + 4 * px, 0, Math.PI * 2)
        ctx.stroke()
        ctx.setLineDash([])
      }
    }
    ctx.globalAlpha = 1
    ctx.restore()

    // Labels in screen space so they stay crisp at every zoom.
    const toScreen = (x, y) => [(x - cam.x) * s + w / 2, (y - cam.y) * s + h / 2 + 16]
    ctx.textBaseline = 'middle'
    ctx.font = `10px ${theme.font}`
    ctx.fillStyle = theme.muted
    for (const d of this.dirs.values()) {
      if (!d.parent) continue
      const lit = focus?.has(d)
      if (focus && !lit && d.heat < 0.15) continue
      if (graph) {
        if (d.pass) continue
        // Labels fade in as you zoom, bigger folders first; below the dot, centred.
        const r = this.dirRadius(d) * s
        const show = lit || d.heat > 0.15 || d.depth <= 1 ? 1 : Math.min(1, Math.max(0, (r - 3) / 3, (s - 0.9) / 0.4))
        if (show <= 0.02) continue
        const [x, y] = toScreen(d.x, d.y)
        ctx.globalAlpha = Math.min(1, show * (0.7 + d.heat))
        outlineText(ctx, d.label, x - ctx.measureText(d.label).width / 2, y + Math.max(r, 2) + 8, lit ? theme.fg : theme.muted, theme.bg)
        continue
      }
      if (!(lit || d.depth <= 1 || (d.depth <= 2 && s > 0.7) || d.heat > 0.15 || s > 1.4)) continue
      const [x, y] = toScreen(d.x, d.y)
      ctx.globalAlpha = Math.min(1, 0.55 + d.heat)
      ctx.fillText(d.name, x + d.radius * s * 0.4 + 4, y - d.radius * s * 0.4 - 4)
    }
    ctx.globalAlpha = 1
    ctx.font = `11px ${theme.font}`
    for (const f of this.files.values()) {
      const lit = focus?.has(f) && (f === this.hover.node || focus.size < 40)
      const zoomed = graph && !focus && s > 2.2 ? Math.min(1, (s - 2.2) / 0.6) * 0.8 : 0
      if (f.heat < 0.25 && !lit && zoomed <= 0) continue
      const [x, y] = toScreen(f.x, f.y)
      ctx.globalAlpha = lit ? 1 : Math.max(zoomed, Math.min(1, f.heat * 1.4))
      outlineText(ctx, f.name, x + 7, y, theme.fg, theme.bg)
    }
    ctx.globalAlpha = 1
    const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
    for (const a of this.agents.values()) {
      if (!this.agentVisible(a)) continue
      const [x, y] = toScreen(a.x, a.y)
      ctx.globalAlpha = a.state === 'done' ? 0.6 : 1
      // "both": name on top, workspace underneath in smaller muted text.
      const twoLines = this.labelMode === 'both' && a.ws
      const main = clip(twoLines ? this.labelFor(a, 'name') : this.labelFor(a), 34)
      ctx.font = `600 11px ${theme.font}`
      outlineText(ctx, main, x - ctx.measureText(main).width / 2, twoLines ? y - 30 : y - 18, a.color, theme.bg)
      if (twoLines) {
        const sub = clip(a.ws, 40)
        ctx.font = `10px ${theme.font}`
        outlineText(ctx, sub, x - ctx.measureText(sub).width / 2, y - 17, theme.muted, theme.bg)
      }
    }
    ctx.globalAlpha = 1
  }
}

function outlineText(ctx, text, x, y, fill, stroke) {
  ctx.lineWidth = 3
  ctx.strokeStyle = stroke
  ctx.lineJoin = 'round'
  ctx.strokeText(text, x, y)
  ctx.fillStyle = fill
  ctx.fillText(text, x, y)
}

function withAlpha(hsl, a) {
  return hsl.replace(/\)$/, ` / ${a})`)
}

function mix(a, b, t) {
  return t > 0.5 ? b : a
}

// Barnes-Hut quadtree. Each cell knows its total charge and charge-weighted centre, so distant
// groups of nodes push as one.
function cell(x, y, size) {
  return { x, y, size, kids: null, body: null, more: null, charge: 0, cx: 0, cy: 0 }
}

function buildQuad(nodes) {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const n of nodes) {
    if (n.x < x0) x0 = n.x
    if (n.y < y0) y0 = n.y
    if (n.x > x1) x1 = n.x
    if (n.y > y1) y1 = n.y
  }
  const root = cell(x0, y0, Math.max(x1 - x0, y1 - y0) + 1)
  for (const n of nodes) insert(root, n)
  total(root)
  return root
}

function insert(q, n) {
  for (let depth = 0; ; depth++) {
    if (q.kids) {
      const h = q.size / 2
      const i = (n.x >= q.x + h ? 1 : 0) + (n.y >= q.y + h ? 2 : 0)
      q = q.kids[i] ??= cell(q.x + (i & 1 ? h : 0), q.y + (i & 2 ? h : 0), h)
      continue
    }
    if (!q.body) {
      q.body = n
      return
    }
    // Nodes on (almost) the same spot share a leaf rather than splitting forever.
    if (depth > 30) {
      ;(q.more ??= []).push(n)
      return
    }
    const old = q.body
    q.body = null
    q.kids = [null, null, null, null]
    const h = q.size / 2
    const i = (old.x >= q.x + h ? 1 : 0) + (old.y >= q.y + h ? 2 : 0)
    q.kids[i] = cell(q.x + (i & 1 ? h : 0), q.y + (i & 2 ? h : 0), h)
    q.kids[i].body = old
  }
}

function total(q) {
  let charge = 0
  let cx = 0
  let cy = 0
  const add = (c, x, y) => {
    charge += c
    cx += x * c
    cy += y * c
  }
  if (q.kids) {
    for (const k of q.kids) if (k) add(total(k), k.cx, k.cy)
  } else {
    add(q.body.charge, q.body.x, q.body.y)
    if (q.more) for (const b of q.more) add(b.charge, b.x, b.y)
  }
  q.charge = charge
  q.cx = cx / charge
  q.cy = cy / charge
  return charge
}

function repel(n, q, alpha) {
  let dx = q.cx - n.x
  let dy = q.cy - n.y
  let l = dx * dx + dy * dy
  if (q.kids) {
    // Far enough away (cell size / distance < theta): treat the whole cell as one node.
    if (q.size * q.size < THETA2 * l) {
      if (l < MAX2) {
        if (l < MIN2) l = Math.sqrt(MIN2 * l)
        const w = (q.charge * alpha) / l
        n.vx += dx * w
        n.vy += dy * w
      }
      return
    }
    for (const k of q.kids) if (k) repel(n, k, alpha)
    return
  }
  const push = (b) => {
    if (b === n) return
    dx = b.x - n.x
    dy = b.y - n.y
    if (!dx && !dy) dx = (Math.random() - 0.5) * 1e-6
    l = dx * dx + dy * dy
    if (l >= MAX2) return
    if (l < MIN2) l = Math.sqrt(MIN2 * l)
    const w = (b.charge * alpha) / l
    n.vx += dx * w
    n.vy += dy * w
  }
  push(q.body)
  if (q.more) for (const b of q.more) push(b)
}
