// Drawing the scene: links, folders, files, beams and agents, then screen-space labels.

import { OP_COLORS } from './palette.js'
import { BEAM_FADE } from './constants.js'

/** The kinds of call in the pie inside a file dot, in order clockwise from the top. */
export const PIE_KINDS = ['read', 'search', 'exec', 'edit', 'write']
/** The pie's radius, as a share of the dot's. */
export const PIE_SIZE = 0.5
/** How far out (a share of the pie's radius) it stays solid before fading into the dot. */
export const PIE_SOLID = 0.6

/** `#rrggbb` with an alpha, for gradients. */
export function hexAlpha(hex, a) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

/** The pie's wedges for a file's op counts: `{ kind, from, to }` in canvas angles. */
export function pieSlices(ops) {
  const total = PIE_KINDS.reduce((n, k) => n + (ops[k] ?? 0), 0)
  const out = []
  let at = -Math.PI / 2
  for (const kind of PIE_KINDS) {
    const n = ops[kind] ?? 0
    if (!n) continue
    const span = (n / total) * Math.PI * 2
    out.push({ kind, from: at, to: at + span })
    at += span
  }
  return out
}

/** Scene methods for drawing (mixed into Scene.prototype). */
export const renderMethods = {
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
    // A worktree picked in a legend highlights the files it touched.
    const wt = this.wtHover ?? this.wtPin
    const wtDim = (n) => (!wt ? 1 : n.island !== wt.island ? 0.12 : n.dir && !n.wts?.has(wt.name) ? 0.15 : 1)
    const dim = (n) => (focus && !focus.has(n) ? 0.18 : 1) * wtDim(n)

    // Links. With the "Folder size" option, links nearer a project's root are thicker and more
    // opaque: drawn in the foreground colour, at the edge colour's opacity (about 15%) times the
    // folder's boost, a bit more than linearly.
    const edgeStyle = (scale, base) => {
      if (scale <= 1) {
        ctx.strokeStyle = theme.edge
        ctx.globalAlpha = base
      } else {
        ctx.strokeStyle = theme.fg
        ctx.globalAlpha = base * Math.min(0.7, 0.15 * scale ** 1.4)
      }
    }
    ctx.lineCap = 'round'
    if (graph) {
      // One path per depth, as thick (and opaque) as the folder they leave from is big.
      const byDepth = new Map()
      for (const n of this.nodes) {
        const p = n.link
        if (!p) continue
        let list = byDepth.get(p.depth)
        if (!list) byDepth.set(p.depth, (list = []))
        list.push(n)
      }
      for (const [, list] of byDepth) {
        const scale = this.depthScale(list[0].link)
        edgeStyle(scale, focus ? 0.35 : wt ? 0.5 : 1)
        ctx.lineWidth = 0.9 * px * scale
        ctx.beginPath()
        for (const n of list) {
          ctx.moveTo(n.link.x, n.link.y)
          ctx.lineTo(n.x, n.y)
        }
        ctx.stroke()
      }
      ctx.globalAlpha = 1
      // Links of busy folders and of the hovered node stand out.
      ctx.strokeStyle = theme.fg
      for (const n of this.nodes) {
        const p = n.link
        if (!p) continue
        ctx.lineWidth = 1.3 * px * this.depthScale(p)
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
        if (d.depth <= 1) continue // projects are separate balloons, not linked to a root
        const p = d.parent
        const scale = this.depthScale(p)
        edgeStyle(scale, dim(d))
        if (d.heat * 0.6 > 0.5) ctx.strokeStyle = theme.fg
        ctx.lineWidth = Math.max(0.6, 2.2 - d.depth * 0.3) * px * Math.min(1.6, Math.max(0.7, s)) * scale
        ctx.beginPath()
        ctx.moveTo(p.x, p.y)
        ctx.lineTo(d.x, d.y)
        ctx.stroke()
      }
      ctx.globalAlpha = 1
    }

    // Folder dots: sized by their links in the graph view, small and even in the tree view.
    {
      for (const d of this.dirs.values()) {
        if (!d.parent || (graph && d.pass)) continue
        if (!graph && d.depth <= 1) continue // a project's centre: its title says what it is
        const r = Math.max(1.6 * px, this.dirRadius(d))
        ctx.globalAlpha = dim(d) * (d === this.hover?.node ? 1 : 0.85)
        ctx.fillStyle = d.heat > 0.05 || d === this.hover?.node ? theme.fg : theme.muted
        ctx.beginPath()
        ctx.arc(d.x, d.y, r, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    // Files. Plain dots (untouched, cold, no worktree ring, not hovered) are the vast majority:
    // they are drawn in one path per colour and opacity instead of one call each.
    const glow = theme.dark
    const plainAlpha = graph ? (theme.dark ? 0.55 : 0.6) : theme.dark ? 0.3 : 0.4
    const batches = new Map() // `${color}|${alpha}` -> files
    for (const f of this.files.values()) {
      if (f.touches || f.heat > 0 || f.deleted || f === this.hover?.node) continue
      const alpha = plainAlpha * dim(f)
      const key = `${f.color}|${alpha}`
      const list = batches.get(key)
      if (list) list.push(f)
      else batches.set(key, [f])
    }
    for (const [key, list] of batches) {
      const bar = key.lastIndexOf('|')
      ctx.fillStyle = key.slice(0, bar)
      ctx.globalAlpha = Number(key.slice(bar + 1))
      ctx.beginPath()
      for (const f of list) {
        const r = this.fileRadius(f, px)
        ctx.moveTo(f.x + r, f.y)
        ctx.arc(f.x, f.y, r, 0, Math.PI * 2)
      }
      ctx.fill()
    }
    for (const f of this.files.values()) {
      if (!(f.touches || f.heat > 0 || f.deleted || f === this.hover?.node)) continue
      const touched = f.touches > 0
      const r = this.fileRadius(f, px)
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
      // Which worktrees touched it: a ring, split into one arc per worktree, once the project
      // has more than one.
      const mine = ringColors(f)
      // What happened to it: a small pie in the middle of the dot, a wedge per kind of call sized
      // by how often it happened, clockwise from the top in a fixed order. Solid in the middle, it
      // fades out at its edge into the file's type colour. Too small to see far out.
      if (f.ops && !f.deleted && r > 2.6 * px) {
        const slices = pieSlices(f.ops)
        if (slices.length) {
          ctx.globalAlpha = dim(f)
          const pr = r * PIE_SIZE
          for (const sl of slices) {
            const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, pr)
            g.addColorStop(0, OP_COLORS[sl.kind])
            g.addColorStop(PIE_SOLID, OP_COLORS[sl.kind])
            g.addColorStop(1, hexAlpha(OP_COLORS[sl.kind], 0))
            ctx.fillStyle = g
            ctx.beginPath()
            if (slices.length > 1) ctx.moveTo(f.x, f.y)
            ctx.arc(f.x, f.y, pr, sl.from, sl.to)
            ctx.fill()
          }
        }
      }
      if (mine) {
        const gap = mine.length > 1 ? 0.5 : 0
        const span = (Math.PI * 2) / mine.length
        ctx.lineWidth = 1.3 * px
        ctx.globalAlpha = dim(f) * (f.deleted ? 0.4 : 0.95)
        mine.forEach((color, i) => {
          ctx.strokeStyle = color
          ctx.beginPath()
          ctx.arc(f.x, f.y, r + 2.4 * px + 0.4, -Math.PI / 2 + i * span + gap / 2, -Math.PI / 2 + (i + 1) * span - gap / 2)
          ctx.stroke()
        })
      }
    }
    ctx.globalAlpha = 1

    // Beams. A command's beams start at its satellite, so "this command reads those files" reads
    // at a glance; other tools' beams start at the agent.
    const sats = this.satellites(px, s)
    if (glow) ctx.globalCompositeOperation = 'lighter'
    for (const b of this.beams) {
      const c = b.call
      const end = this.callEnd(c)
      const fade = this.now > end ? 1 - (this.now - end) / BEAM_FADE : 1
      if (fade <= 0) continue
      const a = sats.get(c) ?? c.satPos ?? c.agent
      const n = b.node
      const op = b.op ?? c.op
      const color = OP_COLORS[op] || OP_COLORS.other
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.55 * fade
      ctx.lineWidth = 1.6 * px
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(n.x, n.y)
      ctx.stroke()
      // Packets run toward the agent for reads, toward the file for changes.
      const inbound = op === 'read' || op === 'search'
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
    // Reads: a ring sweeping out from the file, twice, like a scan.
    ctx.strokeStyle = OP_COLORS.read
    ctx.lineWidth = 1.4 * px
    for (const rp of this.ripples) {
      const n = rp.node
      for (const k of [0, 0.35]) {
        const p = 1 - rp.life - k
        if (p <= 0 || p >= 1) continue
        ctx.globalAlpha = (1 - p) * 0.7
        ctx.beginPath()
        ctx.arc(n.x, n.y, 3 + p * 16 * Math.max(px, 0.6), 0, Math.PI * 2)
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'

    // Agents. Subagents hang off the agent that started them on a dashed tether.
    const agentDim = (a) => (wt && (a.island !== wt.island || a.worktree !== wt.name) ? 0.25 : 1)
    ctx.lineWidth = 1.2 * px
    ctx.setLineDash([4 * px, 4 * px])
    for (const a of this.agents.values()) {
      const up = a.parent && this.agents.get(a.parent)
      if (!up || !this.agentVisible(a) || !this.agentVisible(up)) continue
      ctx.strokeStyle = a.color
      ctx.globalAlpha = 0.45 * agentDim(a)
      ctx.beginPath()
      ctx.moveTo(up.x, up.y)
      ctx.lineTo(a.x, a.y)
      ctx.stroke()
    }
    ctx.setLineDash([])
    ctx.globalAlpha = 1
    for (const a of this.agents.values()) {
      if (!this.agentVisible(a)) continue
      const idle = a.state === 'done' || a.state === 'waiting'
      const fade = agentDim(a)
      ctx.globalAlpha = (idle ? 0.55 : 1) * fade
      if (a.trail.length > 4) {
        ctx.strokeStyle = a.color
        ctx.lineWidth = 2 * px
        for (let i = 2; i < a.trail.length; i += 2) {
          ctx.globalAlpha = (i / a.trail.length) * (idle ? 0.15 : 0.35) * fade
          ctx.beginPath()
          ctx.moveTo(a.trail[i - 2], a.trail[i - 1])
          ctx.lineTo(a.trail[i], a.trail[i + 1])
          ctx.stroke()
        }
      }
      ctx.globalAlpha = (idle ? 0.55 : 1) * fade
      const r = this.orbRadius(a, px, s)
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
      this.drawRunning(ctx, a, r, px, theme, fade, sats)
      if (a === this.following) {
        // The followed agent: a slowly turning dashed ring in its colour.
        ctx.globalAlpha = 1
        ctx.strokeStyle = a.color
        ctx.lineWidth = 1.6 * px
        ctx.setLineDash([5 * px, 4 * px])
        ctx.lineDashOffset = (-performance.now() / 60) * px
        ctx.beginPath()
        ctx.arc(a.x, a.y, r + 9 * px, 0, Math.PI * 2)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.lineDashOffset = 0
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
      if (d.depth <= 1) continue // projects get an island title instead
      const lit = focus?.has(d)
      if (focus && !lit && d.heat < 0.15) continue
      if (graph) {
        if (d.pass) continue
        // Labels fade in as you zoom, bigger folders first; below the dot, centred.
        const r = this.dirRadius(d) * s
        const show = lit || d.heat > 0.15 || d.depth <= 2 ? 1 : Math.min(1, Math.max(0, (r - 3) / 3, (s - 0.9) / 0.4))
        if (show <= 0.02) continue
        const [x, y] = toScreen(d.x, d.y)
        ctx.globalAlpha = Math.min(1, show * (0.7 + d.heat))
        outlineText(ctx, d.label, x - ctx.measureText(d.label).width / 2, y + Math.max(r, 2) + 8, lit ? theme.fg : theme.muted, theme.bg)
        continue
      }
      if (!(lit || d.depth <= 2 || (d.depth <= 3 && s > 0.7) || d.heat > 0.15 || s > 1.4)) continue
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
    this.drawIslandTitles(ctx, toScreen, theme, clip, wt)
    for (const a of this.agents.values()) {
      if (!this.agentVisible(a)) continue
      const [x, y] = toScreen(a.x, a.y)
      ctx.globalAlpha = (a.state === 'done' ? 0.6 : 1) * agentDim(a)
      // "both": name on top, workspace underneath in smaller muted text.
      const twoLines = this.labelMode === 'both' && a.ws
      const main = clip(twoLines ? this.labelFor(a, 'name') : this.labelFor(a), 34)
      // Stacked above the orb, clear of its outermost orbit (background processes, r + 21px), so
      // the satellites stay visible: name, workspace, then what it is running ("❯ Bash · npm test · 12s +1").
      const { running, shown } = this.activity(a)
      let lineY = y - this.orbRadius(a, 1, s) - 32
      if (shown) {
        const label = runLabel(shown, this.now, running.length - (running.includes(shown) ? 1 : 0), clip)
        ctx.font = `10px ${theme.font}`
        const alpha = ctx.globalAlpha
        ctx.globalAlpha *= running.includes(shown) ? 1 : 0.6
        outlineText(ctx, label, x - ctx.measureText(label).width / 2, lineY, shown.kind?.color ?? OP_COLORS[shown.op] ?? theme.fg, theme.bg)
        ctx.globalAlpha = alpha
        lineY -= 13
      }
      if (twoLines) {
        const sub = clip(a.ws, 40)
        ctx.font = `10px ${theme.font}`
        outlineText(ctx, sub, x - ctx.measureText(sub).width / 2, lineY, theme.muted, theme.bg)
        lineY -= 13
      }
      ctx.font = `600 11px ${theme.font}`
      outlineText(ctx, main, x - ctx.measureText(main).width / 2, lineY - 1, a.color, theme.bg)
    }
    ctx.globalAlpha = 1
  },

  /**
   * What an agent is running: a spinning arc around its orb while any call runs (in the colour of
   * the newest one), and a satellite per running process (shell, web, subagent, MCP) orbiting it.
   * Background processes orbit further out on a dashed ring.
   */
  drawRunning(ctx, a, r, px, theme, fade, sats) {
    const { running } = this.activity(a)
    if (!running.length) return
    const t = performance.now() / 1000
    const newest = running[running.length - 1]
    ctx.globalAlpha = fade
    ctx.strokeStyle = newest.kind?.color ?? OP_COLORS[newest.op] ?? OP_COLORS.other
    ctx.lineWidth = 2 * px
    ctx.beginPath()
    ctx.arc(a.x, a.y, r + 4.5 * px, t * 5, t * 5 + Math.PI * 0.7)
    ctx.stroke()
    for (const c of running) {
      const p = sats.get(c)
      if (!p) continue
      const orbit = p.orbit
      if (c.bg) {
        ctx.globalAlpha = 0.35 * fade
        ctx.strokeStyle = c.kind.color
        ctx.lineWidth = px
        ctx.setLineDash([2 * px, 3 * px])
        ctx.beginPath()
        ctx.arc(a.x, a.y, orbit, 0, Math.PI * 2)
        ctx.stroke()
        ctx.setLineDash([])
      }
      ctx.globalAlpha = fade
      ctx.fillStyle = c.kind.color
      ctx.beginPath()
      ctx.arc(p.x, p.y, 3.2 * px, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = theme.bg
      ctx.lineWidth = 1.2 * px
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  },

  /** An agent's orb radius in world units at this zoom (subagents are smaller). */
  orbRadius(a, px, s) {
    return (a.parent ? 5.5 : 8) * px * Math.min(1.4, Math.max(0.85, s))
  },

  /**
   * Where each running process orbits its agent: call -> { x, y, orbit }. Shared by the beams
   * (a command's beams start at its satellite) and the satellites themselves.
   */
  satellites(px, s) {
    const out = new Map()
    const t = performance.now() / 1000
    for (const a of this.agents.values()) {
      if (!a.runs.length || !this.agentVisible(a)) continue
      const procs = this.activity(a).running.filter((c) => c.kind)
      const r = this.orbRadius(a, px, s)
      procs.forEach((c, i) => {
        const orbit = r + (c.bg ? 21 : 14) * px
        const ang = t * (c.bg ? 0.9 : 1.8) + (i * Math.PI * 2) / procs.length
        const pos = { x: a.x + Math.cos(ang) * orbit, y: a.y + Math.sin(ang) * orbit, orbit }
        out.set(c, pos)
        c.satPos = pos // where its beams fade out from once the command has finished
      })
    }
    return out
  },

  /**
   * Each island's project name above it, with its worktrees as a legend underneath: a colour
   * swatch per worktree (the colour of its rings). Their boxes are kept for pickLegend.
   */
  drawIslandTitles(ctx, toScreen, theme, clip, wt) {
    const MAX_ROWS = 4
    // Titles and legends of islands at the edge of the view slide in to stay readable.
    const viewW = ctx.canvas?.clientWidth || Infinity
    const onScreen = (x, w) => (x + w > viewW - 8 ? Math.max(8, viewW - 8 - w) : x < 8 ? Math.min(8, viewW - 8 - w) : x)
    this.legendBoxes = []
    let titleSpace = 0
    for (const isl of this.root.children) {
      const m = isl.members
      if (!m?.length) continue
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      for (const n of m) {
        if (n.x < minX) minX = n.x
        if (n.x > maxX) maxX = n.x
        if (n.y < minY) minY = n.y
      }
      const [x0, top] = toScreen(minX, minY)
      const [x1] = toScreen(maxX, minY)
      const cx = (x0 + x1) / 2
      // A lone worktree named like its project (a plain folder) needs no legend.
      const wts = [...isl.worktrees].filter(([name]) => isl.worktrees.size > 1 || name !== isl.name)
      // The worktree legend, wrapped into centred rows about as wide as the island, with the
      // title above it. Past MAX_ROWS rows the rest are summed up as "+N more".
      ctx.font = `10px ${theme.font}`
      const maxW = Math.min(440, Math.max(260, x1 - x0))
      const rows = []
      let row = []
      let rowW = 0
      for (const [name, color] of wts) {
        const label = clip(name, 22)
        const it = { name, color, label, w: 10 + ctx.measureText(label).width }
        if (row.length && rowW + 10 + it.w > maxW) {
          rows.push(row)
          row = []
          rowW = 0
        }
        rowW += (row.length ? 10 : 0) + it.w
        row.push(it)
      }
      if (row.length) rows.push(row)
      if (rows.length > MAX_ROWS) {
        const shown = rows.slice(0, MAX_ROWS)
        const hidden = rows.slice(MAX_ROWS).reduce((n, r) => n + r.length, 0)
        const label = `+${hidden} more`
        shown[MAX_ROWS - 1].push({ label, w: ctx.measureText(label).width, more: true })
        rows.length = 0
        rows.push(...shown)
      }
      const titleY = top - (rows.length ? 16 + rows.length * 14 : 14)
      isl.titleSpace = top - titleY + 12
      titleSpace = Math.max(titleSpace, isl.titleSpace)
      ctx.globalAlpha = wt && wt.island !== isl ? 0.35 : 0.95
      ctx.font = `600 12px ${theme.font}`
      const title = clip(isl.title ?? isl.name, 32)
      outlineText(
        ctx,
        title,
        onScreen(cx - ctx.measureText(title).width / 2, ctx.measureText(title).width),
        titleY,
        isl.integration?.color ?? theme.fg,
        theme.bg
      )
      ctx.font = `10px ${theme.font}`
      rows.forEach((items, r) => {
        const total = items.reduce((sum, it) => sum + it.w, 0) + (items.length - 1) * 10
        let x = onScreen(cx - total / 2, total)
        const y = top - 13 - (rows.length - 1 - r) * 14
        for (const it of items) {
          if (it.more) {
            ctx.globalAlpha = wt ? 0.4 : 0.8
            outlineText(ctx, it.label, x, y, theme.muted, theme.bg)
            continue
          }
          const on = wt && wt.island === isl && wt.name === it.name
          ctx.globalAlpha = wt && !on ? 0.4 : 1
          ctx.fillStyle = it.color
          ctx.beginPath()
          ctx.arc(x + 3.5, y, 3.5, 0, Math.PI * 2)
          ctx.fill()
          outlineText(ctx, it.label, x + 10, y, on ? theme.fg : theme.muted, theme.bg)
          if (this.wtPin?.island === isl && this.wtPin.name === it.name) ctx.fillRect(x + 10, y + 7, it.w - 10, 1)
          this.legendBoxes.push({ x: x - 3, y: y - 7, w: it.w + 6, h: 14, island: isl, name: it.name })
          x += it.w + 10
        }
      })
    }
    this.titleSpace = titleSpace
    ctx.globalAlpha = 1
  }
}

/** "❯ Bash · npm test · 12s +1": icon, tool, detail, time so far (after a moment), others running. */
export function runLabel(c, now, others = 0, clip = (s) => s) {
  const secs = Math.floor(((c.end !== undefined && !c.bg ? Math.min(now, c.end) : now) - c.start) / 1000)
  const time = secs >= 2 ? ` · ${formatSecs(secs)}` : ''
  const icon = c.kind ? c.kind.icon + ' ' : ''
  const what = c.detail ? `${c.tool} · ${clip(c.detail, 34)}` : c.tool
  return `${icon}${what}${c.bg ? ' · background' : ''}${time}${others > 0 ? ` +${others}` : ''}`
}

export function formatSecs(secs) {
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m${String(secs % 60).padStart(2, '0')}s`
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

/**
 * The ring colours of the worktrees that touched a file, once its project has several worktrees.
 * Cached on the file; worktrees are only ever added, so their count tells when to recompute.
 */
function ringColors(f) {
  const all = f.island?.worktrees
  if (!f.wts || !all || all.size < 2) return null
  const version = all.size * 1000 + f.wts.size
  if (f.ringVersion !== version) {
    f.ringVersion = version
    f.rings = [...all].filter(([name]) => f.wts.has(name)).map(([, color]) => color)
  }
  return f.rings
}
