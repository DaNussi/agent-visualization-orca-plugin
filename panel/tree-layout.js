// The tree view: a balloon layout, one balloon per project, packed side by side.

import { GOLDEN } from './constants.js'

export /** Radius of a folder's file cluster (files sit on a golden-angle spiral around it). */
function clusterRadius(n) {
  return n ? 10 + 5.2 * Math.sqrt(n - 1) : 6
}

export /**
 * Shelf-pack circles ({ r }) side by side in rows, centred on 0,0, so islands never overlap.
 * Sets each item's px/py. Rows are a bit wider than tall, as panels usually are.
 */
function pack(items, gap) {
  // Small projects get a slot of at least a fraction of the biggest, so their titles still have
  // room when the view is zoomed out to fit a huge one.
  let biggest = 0
  for (const it of items) biggest = Math.max(biggest, it.r)
  for (const it of items) it.r = Math.max(it.r, biggest * 0.2)
  let area = 0
  let widest = 0
  for (const it of items) {
    const d = it.r * 2 + gap
    area += d * d
    widest = Math.max(widest, d)
  }
  const rowW = Math.max(widest, Math.sqrt(area) * 1.6)
  const rows = []
  let row = null
  for (const it of items) {
    const d = it.r * 2 + gap
    if (!row || (row.w + d > rowW && row.items.length)) rows.push((row = { items: [], w: 0, h: 0 }))
    row.items.push(it)
    row.w += d
    row.h = Math.max(row.h, d)
  }
  let y = -rows.reduce((sum, r) => sum + r.h, 0) / 2
  for (const r of rows) {
    let x = -r.w / 2
    for (const it of r.items) {
      const d = it.r * 2 + gap
      it.px = x + d / 2
      it.py = y + r.h / 2
      x += d
    }
    y += r.h
  }
}

/** Scene methods for the tree view (mixed into Scene.prototype). */
export const treeMethods = {
  /**
   * One frame of the tree view: folders glide to the places the balloon layout gives them, files
   * sit on a golden-angle spiral around their folder. True while anything is still gliding.
   */
  stepTree(rawDt, dt) {
    if (this.layoutDirty) {
      this.layout()
      this.index()
    }
    let moving = false
    const glide = 1 - Math.exp(-rawDt * 3.5)
    for (const d of this.dirs.values()) {
      const dx = (d.tx - d.x) * glide
      const dy = (d.ty - d.y) * glide
      d.x += dx
      d.y += dy
      if (Math.abs(dx) + Math.abs(dy) > 0.01) moving = true
    }
    const ease = 1 - Math.exp(-dt * 10)
    for (const f of this.files.values()) {
      const r = (7 + 5.2 * Math.sqrt(f.index)) * this.fileScale(f) + this.dotGrowth(f.dir)
      const ang = f.index * GOLDEN
      const dx = (f.dir.x + Math.cos(ang) * r - f.x) * ease
      const dy = (f.dir.y + Math.sin(ang) * r - f.y) * ease
      f.x += dx
      f.y += dy
      if (Math.abs(dx) + Math.abs(dy) > 0.01) moving = true
    }
    // The balloon's centre is the project folder; switching to the graph starts from here.
    for (const isl of this.root.children) {
      isl.ax = isl.x
      isl.ay = isl.y
    }
    return moving
  },

  /**
   * Balloon tree layout. Every folder's subtree is wrapped in a bounding circle. Bottom-up, a folder
   * puts its children's circles side by side on a ring around itself, in a wedge facing away from
   * its parent (the root uses the whole circle), then wraps its own file cluster and those circles
   * in the smallest circle centred on its heading. That circle sits `shift` ahead of the folder,
   * towards its children, which keeps deep chains growing linearly, not doubling per level.
   * Top-down, children are placed so their circles touch the ring without overlapping each other
   * or the parent's files. Branches cannot cross. Children are ordered by name so the shape is
   * stable as the tree grows. Each project is a balloon of its own; the balloons are packed side
   * by side.
   */
  layout() {
    this.layoutDirty = false
    this.layoutAt = performance.now()
    const GAP = 12
    const WEDGE = Math.PI * 1.5
    const PASS_STEP = 9
    // A folder's file cluster (its files grow with the "Folder size" option), plus room for its dot when the "Folder size" option makes it bigger.
    const R = (d) => d.radius * (1 + (this.depthScale(d) - 1) * 0.5) + this.dotGrowth(d)
    const measure = (d) => {
      for (const c of d.children) measure(c)
      if (d.children.length > 1) d.children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      d.shift = 0
      if (!d.children.length) {
        d.extent = R(d)
        return
      }
      // A folder with no files and one subfolder (src/main/java/...) is just a short step.
      // A project (depth 1) is the centre of its balloon, like the root used to be.
      const top = d.depth <= 1
      if (!top && !d.files.length && d.children.length === 1) {
        const c = d.children[0]
        d.ring = PASS_STEP + c.shift
        c.dist = d.ring
        c.rel = 0
        d.shift = d.ring
        d.extent = Math.max(c.extent, d.ring + R(d))
        return
      }
      let widest = 0
      for (const c of d.children) widest = Math.max(widest, c.extent)
      const wedge = top ? Math.PI * 2 : WEDGE
      // Exact angular width of a child circle on a ring (chord, not arc), plus a gap.
      const width = (c, ring) => 2 * Math.asin(Math.min(1, (c.extent + GAP / 2) / ring))
      const total = (ring) => d.children.reduce((sum, c) => sum + width(c, ring), 0)
      // The ring only has to fit the children side by side; each child then sits at least far
      // enough out to clear this folder's files (further out only narrows its angle, so it stays safe).
      let lo = R(d) + GAP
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
      const share = top ? (Math.PI * 2) / used : 1
      let a = -(used * share) / 2
      for (const c of d.children) {
        const w = width(c, d.ring) * share
        c.rel = d.children.length === 1 ? 0 : a + w / 2
        c.dist = Math.max(d.ring, R(d) + c.extent + GAP)
        a += w
      }
      // Smallest enclosing circle centred on the heading axis (the root stays centred).
      const radiusAt = (s) => {
        let r = R(d) + s
        for (const c of d.children) {
          const x = Math.cos(c.rel) * c.dist - s
          const y = Math.sin(c.rel) * c.dist
          r = Math.max(r, Math.hypot(x, y) + c.extent)
        }
        return r
      }
      if (top) {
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
    const islands = this.root.children
    for (const isl of islands) measure(isl)
    const items = this.orderIslands((isl) => isl.extent).map((isl) => ({ isl, r: isl.extent }))
    pack(items, GAP * 5)
    for (const { isl, px, py } of items) place(isl, px, py, -Math.PI / 2)
  },

  /**
   * Islands in packing order: biggest first, but sticky, so an island growing doesn't make the
   * others swap places. New islands join at the end.
   */
  orderIslands(size) {
    const all = this.root.children
    const known = new Set(all)
    const order = this.islandOrder.filter((isl) => known.has(isl))
    if (order.length !== all.length) {
      const had = new Set(order)
      order.push(...all.filter((isl) => !had.has(isl)).sort((a, b) => size(b) - size(a)))
    }
    this.islandOrder = order
    return order
  }
}
