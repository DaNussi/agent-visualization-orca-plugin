// The graph view: an Obsidian-style force simulation, after d3-force.

import { GOLDEN } from './constants.js'
import { pack } from './tree-layout.js'

// Force simulation, after d3-force: springs along links, Barnes-Hut repulsion, a weak pull to the
// island's centre, velocity decay, and an "alpha" temperature that cools so the graph comes to rest.
// Link lengths are the gap between the two dots' edges, so bigger dots sit further apart.
const FILE_LINK = 8
const DIR_LINK = 22
const FILE_SIZE = 2
const FILE_CHARGE = -15
const DIR_CHARGE = -40
const GRAVITY = 0.03
const VELOCITY_DECAY = 0.4
const ALPHA_DECAY = 1 - Math.pow(0.001, 1 / 300)
export const ALPHA_MIN = 0.002
const THETA2 = 0.81
const MIN2 = 1
const MAX2 = 250 * 250
const ISLAND_GAP = 90

/** Scene methods for the graph view (mixed into Scene.prototype). */
export const graphMethods = {
  /** One frame of the graph view; true while the graph is still moving. */
  stepGraph(dt) {
    if (this.layoutDirty) {
      this.layoutDirty = false
      this.index()
      this.seed()
    }
    const settling = this.alpha > ALPHA_MIN || this.alphaTarget > 0
    const gliding = this.updateIslands(dt, settling)
    // One tick per frame, a few more to catch up when frames are slow; none once it is at rest.
    const ticks = Math.min(4, Math.max(1, Math.round(dt * 60)))
    for (let i = 0; i < ticks && (this.alpha > ALPHA_MIN || this.alphaTarget); i++) this.tick()
    if (settling || gliding) this.placePasses()
    return settling || gliding
  },

  /**
   * Rebuild the graph after it changed shape. A folder with no files and a single subfolder
   * (src/main/java/...) is not a node of its own: the chain shows as one node, "main/java/com".
   * Every node links to its nearest visible parent folder. The root is not a node: each project
   * is the hub of an island of its own, with no link between islands.
   */
  index() {
    const nodes = []
    this.passes = []
    for (const isl of this.root.children) isl.members = []
    for (const d of this.dirs.values()) {
      if (!d.parent) continue
      d.pass = d.depth > 1 && !d.files.length && d.children.length === 1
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
      d.link = p === this.root ? null : p
      d.label = names.length > 2 ? '…/' + names.slice(-2).join('/') : names.join('/')
    }
    for (const f of this.files.values()) {
      f.link = f.dir === this.root ? null : f.dir
      f.deg = 0
      f.charge = FILE_CHARGE
      nodes.push(f)
    }
    for (const n of nodes) n.island?.members.push(n)
    for (const n of nodes) {
      if (!n.link) continue
      n.deg++
      n.link.deg++
    }
    for (const n of nodes) {
      n.deg ||= 1
      // Busy folders push harder, so big subtrees and separate workspaces get room of their own,
      // and so do folders the "Folder size" option draws bigger.
      if (n.children) n.charge = DIR_CHARGE * (1 + Math.sqrt(n.deg) * 0.5) * this.depthScale(n)
    }
    for (const n of nodes) n.size = n.children ? this.dirRadius(n) : FILE_SIZE * this.fileScale(n)
    // Deepest first, so each hidden folder can take the position of the node below it.
    this.passes.sort((a, b) => b.depth - a.depth)
    this.nodes = nodes
    this.focusFor = null
  },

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
      // Relative to the island's centre: a new island starts around 0,0 and is moved to its
      // packed spot by updateIslands; a known island keeps its place.
      for (const d of this.dirs.values()) {
        if (d.placed || !d.island) continue
        const isl = d.island
        d.x = (isl.ax ?? 0) + (d.tx - isl.tx) * k
        d.y = (isl.ay ?? 0) + (d.ty - isl.ty) * k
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
  },

  /** Hidden chain folders sit where the node they lead to is (beams to them still land). */
  placePasses() {
    for (const d of this.passes) {
      d.x = d.children[0].x
      d.y = d.children[0].y
    }
  },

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
      const rest = (n.dir ? FILE_LINK : DIR_LINK) + n.size + p.size
      const k = (((len - rest) / len) * alpha) / Math.min(n.deg, p.deg)
      x *= k
      y *= k
      const b = p.deg / (p.deg + n.deg)
      n.vx -= x * b
      n.vy -= y * b
      p.vx += x * (1 - b)
      p.vy += y * (1 - b)
    }
    // Repulsion between every pair of nodes in an island, approximated with a quadtree
    // (Barnes-Hut). Islands don't push each other: packing keeps them apart.
    for (const isl of this.root.children) {
      if (!isl.members.length) continue
      const tree = buildQuad(isl.members)
      for (const n of isl.members) repel(n, tree, alpha)
    }
    // A gentle pull to the island's centre keeps its branches together.
    for (const n of nodes) {
      const isl = n.island
      n.vx -= (n.x - (isl?.ax ?? 0)) * GRAVITY * alpha
      n.vy -= (n.y - (isl?.ay ?? 0)) * GRAVITY * alpha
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
  },

  /**
   * Graph view: keep the islands packed side by side. Each island's size is measured from its
   * nodes; when one outgrows (or shrinks well inside) its slot, the islands are packed again and
   * glide to their new places, each moving as a whole so its shape is undisturbed.
   */
  updateIslands(dt, settling) {
    const islands = this.root.children
    if (!islands.length) return false
    let repack = islands.length !== this.packedCount
    // Island sizes only change while the simulation runs (or the island set changes).
    for (const isl of settling || repack ? islands : []) {
      const m = isl.members
      if (!m.length) continue
      if (isl.ax === undefined) {
        // New: centre on its nodes for now; it is moved to its slot below.
        let cx = 0
        let cy = 0
        for (const n of m) {
          cx += n.x
          cy += n.y
        }
        isl.ax = cx / m.length
        isl.ay = cy / m.length
        isl.fresh = true
      }
      let r2 = 0
      for (const n of m) r2 = Math.max(r2, (n.x - isl.ax) ** 2 + (n.y - isl.ay) ** 2)
      const r = Math.sqrt(r2) + 12
      if (!isl.packR || r > isl.packR || r < isl.packR * 0.7) {
        isl.packR = r * 1.08
        repack = true
      }
    }
    if (repack) {
      this.packedCount = islands.length
      const items = this.orderIslands((isl) => isl.packR ?? 0).map((isl) => ({ isl, r: isl.packR ?? 10 }))
      pack(items, ISLAND_GAP)
      for (const { isl, px, py } of items) {
        isl.px = px
        isl.py = py
      }
    }
    const k = 1 - Math.exp(-dt * 2.5)
    let moved = false
    for (const isl of islands) {
      if (isl.px === undefined || isl.ax === undefined) continue
      const f = isl.fresh ? 1 : k
      isl.fresh = false
      const dx = (isl.px - isl.ax) * f
      const dy = (isl.py - isl.ay) * f
      if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) continue
      moved = true
      isl.ax += dx
      isl.ay += dy
      for (const n of isl.members) {
        if (n.fx !== undefined) continue
        n.x += dx
        n.y += dy
      }
    }
    return moved
  }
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
