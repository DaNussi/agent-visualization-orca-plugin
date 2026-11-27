// The animated scene: a force-directed directory tree, files clustered around their folder,
// agents that fly to the files they touch, and beams for each tool call. Pure canvas, no deps.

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

function makeDir(key, name, parent) {
  const angle = parent ? (parent.childAngle += GOLDEN) : 0
  const reach = parent ? 40 + parent.depth * 6 : 0
  return {
    key,
    name,
    parent,
    depth: parent ? parent.depth + 1 : 0,
    children: [],
    files: [],
    x: parent ? parent.x + Math.cos(angle) * reach : 0,
    y: parent ? parent.y + Math.sin(angle) * reach : 0,
    vx: 0,
    vy: 0,
    radius: 10,
    childAngle: Math.random() * Math.PI * 2,
    heat: 0
  }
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
    this.calls = new Map()
    this.now = Date.now()
    this.agentCount = 0
    this.camera = { x: 0, y: 0, scale: 1, manualUntil: 0 }
    this.hover = null
    this.labelMode ??= 'name'
  }

  dir(key) {
    let d = this.dirs.get(key)
    if (d) return d
    const slash = key.lastIndexOf('/')
    const parent = this.dir(slash < 0 ? '' : key.slice(0, slash))
    d = makeDir(key, slash < 0 ? key : key.slice(slash + 1), parent)
    parent.children.push(d)
    this.dirs.set(key, d)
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
      x: dir.x,
      y: dir.y,
      touches: 0,
      lastTouch: 0,
      lastOp: null,
      heat: 0,
      deleted: false
    }
    dir.files.push(f)
    dir.radius = 10 + Math.sqrt(dir.files.length) * 5.5
    this.files.set(key, f)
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

  /** Advance physics by `dt` seconds of animation, with the scene clock at `now`. */
  step(dt, now) {
    this.now = now
    dt = Math.min(dt, 0.05)
    const dirs = [...this.dirs.values()]
    const n = dirs.length

    // Repulsion between folders (O(n^2); fine for a few hundred folders).
    for (let i = 0; i < n; i++) {
      const a = dirs[i]
      for (let j = i + 1; j < n; j++) {
        const b = dirs[j]
        let dx = b.x - a.x
        let dy = b.y - a.y
        let d2 = dx * dx + dy * dy
        const min = a.radius + b.radius + 26
        if (d2 > min * min * 4) continue
        if (d2 < 0.01) {
          dx = Math.random() - 0.5
          dy = Math.random() - 0.5
          d2 = 0.01
        }
        const d = Math.sqrt(d2)
        const f = (min * min * 2) / (d2 + 40) - 0.5
        if (f <= 0) continue
        const fx = (dx / d) * f * 60
        const fy = (dy / d) * f * 60
        a.vx -= fx * dt
        a.vy -= fy * dt
        b.vx += fx * dt
        b.vy += fy * dt
      }
    }
    // Springs to the parent folder.
    for (const d of dirs) {
      if (!d.parent) continue
      const p = d.parent
      const dx = d.x - p.x
      const dy = d.y - p.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01
      const rest = p.radius * 0.6 + d.radius + 34
      const f = (dist - rest) * 9
      d.vx -= (dx / dist) * f * dt
      d.vy -= (dy / dist) * f * dt
    }
    for (const d of dirs) {
      if (!d.parent) {
        d.x *= 0.9
        d.y *= 0.9
        d.vx = d.vy = 0
      } else {
        d.vx *= 0.86
        d.vy *= 0.86
        const v = Math.hypot(d.vx, d.vy)
        if (v > 900) {
          d.vx *= 900 / v
          d.vy *= 900 / v
        }
        d.x += d.vx * dt
        d.y += d.vy * dt
      }
      d.heat = Math.max(0, d.heat - dt * 0.4)
    }
    // Files on a golden-angle spiral around their folder.
    const ease = 1 - Math.exp(-dt * 10)
    for (const f of this.files.values()) {
      const r = 7 + 5.2 * Math.sqrt(f.index)
      const ang = f.index * GOLDEN
      f.x += (f.dir.x + Math.cos(ang) * r - f.x) * ease
      f.y += (f.dir.y + Math.sin(ang) * r - f.y) * ease
      f.heat = Math.max(0, f.heat - dt * 0.35)
    }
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
    for (const d of this.dirs.values()) add(d.x, d.y, d.radius + 4)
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
    const scale = Math.max(0.12, Math.min(2.2, Math.min((w - pad * 2) / bw, (h - pad * 2 - 40) / bh)))
    const k = 1 - Math.exp(-dt * 2.2)
    cam.scale += (scale - cam.scale) * k
    cam.x += ((b.minX + b.maxX) / 2 - cam.x) * k
    cam.y += ((b.minY + b.maxY) / 2 - cam.y) * k
  }

  toWorld(sx, sy, w, h) {
    const cam = this.camera
    return { x: (sx - w / 2) / cam.scale + cam.x, y: (sy - h / 2 - 16) / cam.scale + cam.y }
  }

  /** The nearest file or agent under a screen point, for the tooltip. */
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
    return best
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

    // Branches.
    ctx.lineCap = 'round'
    for (const d of this.dirs.values()) {
      if (!d.parent) continue
      const p = d.parent
      ctx.strokeStyle = d.heat > 0.02 ? mix(theme.edge, theme.fg, d.heat * 0.6) : theme.edge
      ctx.lineWidth = Math.max(0.6, 2.2 - d.depth * 0.3) * px * Math.min(1.6, Math.max(0.7, s))
      ctx.beginPath()
      ctx.moveTo(p.x, p.y)
      const mx = (p.x + d.x) / 2 + (d.y - p.y) * 0.08
      const my = (p.y + d.y) / 2 - (d.x - p.x) * 0.08
      ctx.quadraticCurveTo(mx, my, d.x, d.y)
      ctx.stroke()
    }

    // Files.
    const glow = theme.dark
    for (const f of this.files.values()) {
      const touched = f.touches > 0
      const r = (touched ? 2.6 + Math.min(3, Math.log2(1 + f.touches) * 0.8) : 1.8) + f.heat * 3
      ctx.globalAlpha = f.deleted ? 0.25 : touched ? 1 : theme.dark ? 0.3 : 0.4
      if (f.heat > 0.05) {
        const c = OP_COLORS[f.lastOp] || f.color
        ctx.fillStyle = c
        ctx.globalAlpha = f.heat * (glow ? 0.35 : 0.22)
        ctx.beginPath()
        ctx.arc(f.x, f.y, r + 7 * f.heat + 2, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalAlpha = 1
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
      if (!(d.depth <= 1 || (d.depth <= 2 && s > 0.7) || d.heat > 0.15 || s > 1.4)) continue
      const [x, y] = toScreen(d.x, d.y)
      ctx.globalAlpha = Math.min(1, 0.55 + d.heat)
      ctx.fillText(d.name, x + d.radius * s * 0.4 + 4, y - d.radius * s * 0.4 - 4)
    }
    ctx.globalAlpha = 1
    ctx.font = `11px ${theme.font}`
    for (const f of this.files.values()) {
      if (f.heat < 0.25) continue
      const [x, y] = toScreen(f.x, f.y)
      ctx.globalAlpha = Math.min(1, f.heat * 1.4)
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
