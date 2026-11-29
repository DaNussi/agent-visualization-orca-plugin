// The animated scene: the repository as a graph (an Obsidian-style force simulation, or a tidy
// balloon tree), agents that fly to the files they touch, and beams for each tool call.
// Pure canvas, no deps. The layouts, camera and drawing live in their own modules and are mixed
// into Scene.prototype at the bottom of this file.

import { OP_COLORS, agentColor, fileType, hash, integrationOf, resourceType, toolKind, toolLabel, WORKTREE_COLORS } from './palette.js'
import { BACKGROUND_MS, BEAM_FADE, DEFAULT_CALL_MS, GOLDEN, PARK_AFTER_MS, PARK_STALE_MS, RUN_LINGER_MS, RUN_MAX_MS, SUPERSEDED_MS } from './constants.js'
import { graphMethods } from './physics.js'
import { clusterRadius, treeMethods } from './tree-layout.js'
import { cameraMethods } from './camera.js'
import { renderMethods } from './render.js'

export { OP_COLORS, fileType }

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
  const d = {
    key,
    name,
    parent,
    depth: parent ? parent.depth + 1 : 0,
    children: [],
    files: [],
    x,
    y,
    vx: 0,
    vy: 0,
    tx: x,
    ty: y,
    radius: clusterRadius(0),
    ring: 0,
    arc: 0,
    extent: 0,
    heat: 0
  }
  // Each project (a child of the hidden root) is an island of its own; everything below it
  // belongs to that island.
  d.island = !parent ? null : parent.parent ? parent.island : d
  if (d.island === d) {
    d.worktrees = new Map() // worktree name -> colour
    d.members = []
  }
  return d
}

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
    this.ripples = []
    this.calls = new Map()
    this.now = Date.now()
    this.agentCount = 0
    // The camera survives a reset (scope change, replay seek), so a followed agent never jumps;
    // `jump` lets the plain auto-fit snap to the new content once, as it did before.
    this.camera ??= { x: 0, y: 0, scale: 1, manualUntil: 0, vx: 0, vy: 0, vs: 0, followZoom: 1 }
    this.camera.jump = true
    // { key: clicked agent or null, auto: follow whoever is working, autoKey/autoSince: its pick }
    this.follow ??= { key: null, auto: false, autoKey: null, autoSince: 0, pausedUntil: 0 }
    this.following = null
    this.islandOrder = []
    this.wtHover = null // { island, name }: a worktree legend entry under the pointer
    this.wtPin = null // the same, clicked to keep it highlighted
    this.legendBoxes = []
    this.hover = null
    this.labelMode ??= 'name'
    this.layoutMode ??= 'graph'
    this.layoutDirty = true
    this.dirty = true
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
    this.dirty = true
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
    // An integration's island (`k8s:homelab`) is titled with its icon: "⎈ homelab".
    const integration = slash < 0 && integrationOf(key)
    if (integration) {
      d.integration = integration
      d.title = `${integration.icon} ${key.slice(integration.scheme.length + 1)}`
    }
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
    // A resource (a Kubernetes object, ...) is typed by its kind instead of an extension.
    const resource = integrationOf(key)
    const type = resource ? resourceType(resource, key) : fileType(name)
    f = {
      key,
      name,
      dir,
      island: dir.island,
      wts: null, // worktrees that touched it (Set), when the project has several
      index: dir.files.length,
      type: type.label,
      color: type.color,
      resource,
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

  /** Note that `name` worktree works in `island` (a project), giving it a colour. */
  addWorktree(island, name) {
    if (!island || !name || island.worktrees.has(name)) return
    island.worktrees.set(name, WORKTREE_COLORS[island.worktrees.size % WORKTREE_COLORS.length])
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

  /** `info` is { name?, ws?, kind?, worktree?, parent? }; known fields update an existing agent. */
  agent(key, info = {}) {
    let a = this.agents.get(key)
    if (a) {
      if (info.parent) a.parent = info.parent
      if (info.name) a.name = info.name
      if (info.ws) a.ws = info.ws
      if (info.worktree) a.worktree = info.worktree
      return a
    }
    const angle = this.agentCount * GOLDEN
    a = {
      key,
      name: info.name || '',
      ws: info.ws || '',
      worktree: info.worktree || '',
      parent: info.parent || null, // key of the agent that started this subagent
      runs: [], // its recent tool calls, for the running-tool ring, satellites and label
      island: null,
      activeAt: 0, // wall-clock time of its last animated call (picks whom "follow active" follows)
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
   * The first key segment is the project; `agentInfo.worktree` says which of its worktrees.
   * `instant` applies its effect on the tree without animating (seek / backfill).
   */
  apply(call, { agentKey, agentInfo = {}, targets, instant = false }) {
    const isNew = !this.agents.has(agentKey)
    const a = this.agent(agentKey, { kind: call.agent, ...agentInfo })
    const wt = agentInfo.worktree
    const nodes = []
    const ops = [] // per node: how it is touched (a command can read one file and write another)
    targets.forEach((key, i) => {
      const op = call.ops?.[i] ?? call.op
      // A bare project key is the project itself (a folder), never a file at the root.
      if ((op === 'search' && !/\.[A-Za-z0-9]{1,8}$/.test(key)) || !key.includes('/')) nodes.push(this.dir(key))
      else {
        const f = this.file(key)
        // How often each kind of thing happened to it, for the pie inside its dot.
        const kind = op === 'other' ? 'exec' : op
        f.ops ??= {}
        f.ops[kind] = (f.ops[kind] ?? 0) + 1
        if (op !== 'search') {
          if (!f.touches) this.touchedVersion = (this.touchedVersion ?? 0) + 1
          f.touches++
          if (op === 'read') f.reads = (f.reads ?? 0) + 1
          if (op === 'edit' || op === 'write') f.changes = (f.changes ?? 0) + 1
          f.lastTouch = call.t
          f.lastOp = op
          f.deleted = op === 'delete'
          if (wt && !f.resource) (f.wts ??= new Set()).add(wt)
        }
        nodes.push(f)
      }
      ops.push(op)
    })
    if (nodes.length) {
      a.island = nodes[0].island ?? a.island
      if (!a.island?.integration) this.addWorktree(a.island, wt)
      if (isNew) {
        // Appear beside the first file, not somewhere central: islands can be far apart.
        const n = nodes[0]
        const ang = Math.atan2(n.y - (a.island?.ay ?? 0), n.x - (a.island?.ax ?? 0)) || this.agentCount * GOLDEN
        a.x = n.x + Math.cos(ang) * 60
        a.y = n.y + Math.sin(ang) * 60
      }
    }
    this.dirty = true
    if (!instant) a.activeAt = performance.now()
    a.lastStart = Math.max(a.lastStart ?? 0, call.t)
    const first = targets[0] ? targets[0].split('/').pop() : ''
    a.action = `${call.tool}${first ? ' ' + first : call.detail ? ' ' + call.detail : ''}`
    a.lastActive = Math.max(a.lastActive, call.end ?? call.t)
    if (nodes.length) a.targets = nodes
    if (instant) return
    for (const n of nodes) {
      n.heat = 1
      if (n.dir) n.dir.heat = Math.max(n.dir.heat, 0.6)
    }
    this.warm = true
    const record = {
      id: call.id,
      agent: a,
      start: call.t,
      end: call.end,
      op: call.op,
      nodes,
      tool: toolLabel(call.tool),
      kind: toolKind(call.tool),
      detail: call.detail ?? (targets[0] ? targets[0].split('/').pop() : ''),
      bg: !!call.bg
    }
    this.calls.set(call.id, record)
    a.runs.push(record)
    if (a.runs.length > 12) a.runs.splice(0, a.runs.length - 12)
    nodes.forEach((n, i) => this.beams.push({ call: record, node: n, op: ops[i], seed: Math.random() }))
    // Changes throw sparks; reads send a ripple across the file, like a scan.
    // (Off in the options: `effects`.)
    if (this.effects !== false)
      nodes.slice(0, 8).forEach((n, i) => {
        const op = ops[i]
        if (op === 'edit' || op === 'write' || op === 'delete') this.burst(n, OP_COLORS[op], op === 'write' ? 14 : 9)
        else if (op === 'read') this.ripples.push({ node: n, life: 1 })
      })
    if (this.ripples.length > 200) this.ripples.splice(0, this.ripples.length - 200)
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
    if (state !== a.state || (name && name !== a.name)) this.dirty = true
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

  /** Is this call still running? Background processes count for a while after they return. */
  isRunning(c) {
    if (c.bg) return this.now - c.start < BACKGROUND_MS
    if (c.end !== undefined) return this.now < c.end
    // No end seen. An agent only starts its next turn once all its calls have returned, so a later
    // call means this one is over (its end was lost, or the agent was interrupted).
    if (c.agent.lastStart > c.start + SUPERSEDED_MS) return false
    return this.now - c.start < RUN_MAX_MS
  }

  /** An agent's running calls, oldest first, plus the label to show: the newest running call,
   * or one that just finished (so quick calls can still be read). */
  activity(a) {
    const running = a.runs.filter((c) => this.isRunning(c))
    const latest = a.runs[a.runs.length - 1]
    const shown = running[running.length - 1] ?? (latest && this.now - (latest.end ?? latest.start) < RUN_LINGER_MS ? latest : null)
    return { running, shown }
  }

  /**
   * Advance by `dt` seconds of animation, with the scene clock at `now`. Sets `this.busy` when
   * anything is still moving or fading, so the panel can stop redrawing a picture at rest.
   */
  step(dt, now) {
    this.now = now
    // Real frame time, so the layout settles even when frames are throttled.
    const rawDt = Math.min(dt, 0.5)
    dt = Math.min(dt, 0.05)
    const moving = this.layoutMode === 'graph' ? this.stepGraph(rawDt) : this.stepTree(rawDt, dt)
    const hot = this.coolDown(dt)
    const flying = this.stepAgents(dt)
    for (const s of this.sparks) {
      s.x += s.vx * dt
      s.y += s.vy * dt
      s.vx *= 0.94
      s.vy *= 0.94
      s.life -= dt * 1.4
    }
    if (this.sparks.length) this.sparks = this.sparks.filter((s) => s.life > 0)
    for (const r of this.ripples) r.life -= dt * 1.3
    if (this.ripples.length) this.ripples = this.ripples.filter((r) => r.life > 0)
    if (this.beams.length) this.beams = this.beams.filter((b) => this.now <= this.callEnd(b.call) + BEAM_FADE && this.now >= b.call.start - 50)
    this.busy = moving || hot || flying || this.beams.length > 0 || this.sparks.length > 0 || this.ripples.length > 0
  }

  /** Let touched files and folders cool down; true while any is still glowing. */
  coolDown(dt) {
    if (!this.warm) return false
    let warm = false
    for (const d of this.dirs.values()) {
      if (d.heat <= 0) continue
      d.heat = Math.max(0, d.heat - dt * 0.4)
      warm = true
    }
    for (const f of this.files.values()) {
      if (f.heat <= 0) continue
      f.heat = Math.max(0, f.heat - dt * 0.35)
      warm = true
    }
    this.warm = warm
    return warm
  }

  /**
   * Agents glide toward what they work on and keep a little distance from each other. True while
   * any visible agent is working (its orb pulses) or still moving.
   */
  stepAgents(dt) {
    const live = this.liveTargets()
    const agents = [...this.agents.values()]
    const parking = this.parkingSpots(agents, live)
    let busy = false
    for (const a of agents) {
      const targets = live.get(a) ?? a.targets
      const spot = parking.get(a)
      if (spot) {
        // Idle: out of the way, above its project's title.
        a.vx += (spot.x - a.x) * 5 * dt
        a.vy += (spot.y - a.y) * 5 * dt
      } else if (targets.length) {
        let tx = 0
        let ty = 0
        for (const t of targets) {
          tx += t.x
          ty += t.y
        }
        tx /= targets.length
        ty /= targets.length
        // Hover beside the target, on the side away from its island's centre.
        const isl = targets[0].island
        const away = Math.atan2(ty - (isl?.ay ?? 0), tx - (isl?.ax ?? 0)) || 0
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
      // Forget calls well past their end; keep animating while any is running or lingering.
      if (a.runs.length) {
        a.runs = a.runs.filter((c) => this.isRunning(c) || this.now - (c.end ?? c.start) < RUN_LINGER_MS + 500)
        if (a.runs.length) busy = true
      }
      if (this.agentVisible(a) && (a.state === 'working' || Math.abs(a.vx) + Math.abs(a.vy) > 0.5)) busy = true
    }
    return busy
  }

  /** Each agent's live targets (what its beams point at now), gathered in one pass over the beams. */
  liveTargets() {
    const live = new Map()
    for (const b of this.beams) {
      if (this.now > this.callEnd(b.call) + BEAM_FADE) continue
      const list = live.get(b.call.agent)
      if (list) list.push(b.node)
      else live.set(b.call.agent, [b.node])
    }
    return live
  }

  /**
   * Where idle agents wait: in a row above their project's title (more rows when many are idle),
   * clear of the files that working agents fly to. An agent is idle when it is done or waiting
   * for you, has nothing running and nothing in flight, and has been quiet for a moment; blocked
   * agents stay where they are, since they need you. Spacing is in screen pixels, so names
   * don't overlap at any zoom.
   */
  parkingSpots(agents, live) {
    const spots = new Map()
    const scale = this.camera?.scale || 1
    const byIsland = new Map()
    for (const a of agents) {
      if (!a.island || !this.agentVisible(a)) continue
      const quiet = this.now - a.lastActive
      // Done or waiting for you: a call still "running" (and its beam) is one whose end never
      // arrived, so it doesn't hold the agent at its files.
      const settled = a.state === 'done' || a.state === 'waiting'
      const resting = settled ? quiet > PARK_AFTER_MS : a.state !== 'blocked' && quiet > PARK_STALE_MS
      if (!resting || (!settled && (live.has(a) || a.runs.some((c) => this.isRunning(c))))) continue
      const list = byIsland.get(a.island)
      if (list) list.push(a)
      else byIsland.set(a.island, [a])
    }
    for (const [isl, list] of byIsland) {
      const box = this.islandBox(isl)
      if (!box) continue
      list.sort((a, b) => (a.key < b.key ? -1 : 1))
      const gap = 150 / scale
      const perRow = Math.max(3, Math.floor((box.maxX - box.minX) / gap) + 1)
      // Above the title and worktree legend (drawn in screen space, measured by render.js).
      const base = box.minY - ((isl.titleSpace ?? 30) + 30) / scale
      list.forEach((a, i) => {
        const row = Math.floor(i / perRow)
        const inRow = Math.min(perRow, list.length - row * perRow)
        const col = i % perRow
        spots.set(a, { x: (box.minX + box.maxX) / 2 + (col - (inRow - 1) / 2) * gap, y: base - row * (46 / scale) })
      })
    }
    return spots
  }

  /** An island's extent in world units, from its nodes (as its title is placed). */
  islandBox(isl) {
    const m = isl.members
    if (m?.length) {
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      for (const n of m) {
        if (n.x < minX) minX = n.x
        if (n.x > maxX) maxX = n.x
        if (n.y < minY) minY = n.y
      }
      return { minX, maxX, minY }
    }
    if (isl.x === undefined) return null
    const r = isl.radius ?? 40
    return { minX: isl.x - r, maxX: isl.x + r, minY: isl.y - r }
  }

  agentVisible(a) {
    return this.now - a.lastActive < 5 * 60_000 || a.state === 'working' || a.state === 'blocked'
  }

  /** The nearest file, folder or agent under a screen point, for the tooltip and dragging. */
  /**
   * The node under a screen point, by the size it is drawn at: anywhere on its dot counts, plus a
   * few pixels around it so small dots are easy to hit. Where dots overlap, the one the point is
   * deepest inside wins. Agents come first.
   */
  pick(sx, sy, w, h) {
    const p = this.toWorld(sx, sy, w, h)
    const s = this.camera.scale
    const px = 1 / s
    const slack = 6 * px
    const graph = this.layoutMode === 'graph'
    let best = null
    let bestEdge = slack
    const consider = (kind, node, r) => {
      const edge = Math.hypot(node.x - p.x, node.y - p.y) - r
      if (edge < bestEdge) {
        best = { kind, node }
        bestEdge = edge
      }
    }
    for (const a of this.agents.values()) if (this.agentVisible(a)) consider('agent', a, this.orbRadius(a, px, s) + 4 * px)
    if (best) return best
    for (const f of this.files.values()) consider('file', f, this.fileRadius(f, px))
    for (const dir of this.dirs.values()) {
      if (!dir.parent || (graph && dir.pass) || (!graph && dir.depth <= 1)) continue
      consider('dir', dir, Math.max(1.6 * px, this.dirRadius(dir)))
    }
    return best
  }

  /** A file dot's radius in world units at this zoom: bigger the more it is used, and while hot. */
  fileRadius(f, px) {
    const touched = f.touches > 0
    // At least ~1.5 screen pixels, so files stay visible when zoomed far out.
    const size = (touched ? 2.6 + Math.min(3, Math.log2(1 + f.touches) * 0.8) : 1.8) * this.fileScale(f)
    return Math.max((touched ? 1.5 : 1) * px, size + (f.heat ?? 0) * 3)
  }

  /** Files take after their folder with the "Folder size" option, at half its boost. */
  fileScale(f) {
    return f.dir ? 1 + (this.depthScale(f.dir) - 1) * 0.5 : 1
  }

  /** The worktree legend entry under a screen point (legends are drawn in screen space). */
  pickLegend(sx, sy) {
    for (const b of this.legendBoxes) {
      if (sx >= b.x && sx <= b.x + b.w && sy >= b.y && sy <= b.y + b.h) return { island: b.island, name: b.name }
    }
    return null
  }

  /** Folder dot size, by how many links it has (as Obsidian sizes notes). */
  dirRadius(d) {
    return (this.layoutMode === 'graph' ? 2.4 + Math.sqrt(d.deg ?? 1) * 1.1 : 2.2) * this.depthScale(d)
  }

  /**
   * How much bigger the "Folder size" option makes a folder: the full amount for a project's
   * own node, half of it one level down, and so on, so the structure reads at a glance.
   */
  depthScale(d) {
    const boost = (this.folderSize ?? 1) - 1
    return boost > 0 && d.depth >= 1 ? 1 + boost * 0.5 ** (d.depth - 1) : 1
  }

  /** How much bigger a folder's dot is than without the option (the tree view makes room for it). */
  dotGrowth(d) {
    if (this.layoutMode !== 'graph' && d.depth <= 1) return 0 // the tree view draws no dot for a project
    return this.dirRadius(d) * (1 - 1 / this.depthScale(d))
  }

  /** The "Folder size" option changed: lay out again so the spacing follows the new sizes. */
  setFolderSize(size) {
    if (size === this.folderSize) return
    this.folderSize = size
    this.changed()
    this.alpha = Math.max(this.alpha, 0.5)
  }
}

Object.assign(Scene.prototype, graphMethods, treeMethods, cameraMethods, renderMethods)
