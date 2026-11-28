// The camera: auto-fit, and gently following an agent on a critically damped spring.

import { BEAM_FADE } from './constants.js'

// Following an agent: how long an automatic pick sticks before another agent may take over,
// and how long the current one must have been quiet for that.
const AUTO_STICK_MS = 5000
const AUTO_IDLE_MS = 3000
const AUTO_ROTATE_MS = 20_000

/** Critically damped spring towards `target` (stable at any dt): returns [value, velocity]. */
function damp(cur, target, vel, time, dt) {
  const omega = 2 / time
  const x = omega * dt
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  const change = cur - target
  const temp = (vel + omega * change) * dt
  return [target + (change + temp) * e, (vel - omega * temp) * e]
}

/** Scene methods for the camera (mixed into Scene.prototype). */
export const cameraMethods = {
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
  },

  /** Follow `key` (an agent), or stop following with null. Following starts at the usual zoom. */
  setFollow(key) {
    if (key !== this.follow.key) this.camera.followZoom = 1
    this.follow.key = key
  },

  /**
   * The agent the camera follows: the clicked one while it is on screen, else (with "follow
   * active") whoever is working, unless the user just moved the camera themselves.
   */
  followed() {
    const f = this.follow
    if (f.key) {
      const a = this.agents.get(f.key)
      if (a && this.agentVisible(a)) return a
    }
    if (!f.auto) return null
    const real = performance.now()
    if (real < this.camera.manualUntil || real < f.pausedUntil) return null
    return this.pickActive(real)
  },

  /**
   * For "follow active": the agent that worked most recently, but sticky, so the camera doesn't
   * ping-pong between agents working side by side. A pick holds for a few seconds, then gives way
   * once it has gone quiet (or, if everyone stays busy, after a longer turn).
   */
  pickActive(real = performance.now()) {
    const f = this.follow
    let cur = this.agents.get(f.autoKey)
    if (cur && !this.agentVisible(cur)) cur = null
    let best = null
    for (const a of this.agents.values()) {
      if (!a.activeAt || !this.agentVisible(a)) continue
      if (!best || a.activeAt > best.activeAt) best = a
    }
    if (!best || best === cur) return cur ?? best
    const held = real - f.autoSince
    const quiet = real - cur?.activeAt
    if (!cur || (held > AUTO_STICK_MS && (quiet > AUTO_IDLE_MS || held > AUTO_ROTATE_MS))) {
      f.autoKey = best.key
      f.autoSince = real
      return best
    }
    return cur
  },

  updateCamera(w, h, dt) {
    const cam = this.camera
    const a = (this.following = this.followed())
    if (a) return this.followCamera(a, w, h, dt)
    if (performance.now() < cam.manualUntil) {
      cam.vx = cam.vy = cam.vs = 0
      return
    }
    const b = this.bounds()
    const { top, bottom, side } = this.freeArea()
    const bw = Math.max(80, b.maxX - b.minX)
    const bh = Math.max(80, b.maxY - b.minY)
    const scale = Math.max(0.01, Math.min(2.2, Math.min((w - side * 2) / bw, (h - top - bottom) / bh)))
    const cx = (b.minX + b.maxX) / 2
    const cy = (b.minY + b.maxY) / 2 - this.centreShift(top, bottom, scale)
    // Jump when the view is far off on first load or a new scope; ease otherwise.
    if (cam.jump && Math.abs(Math.log(scale / cam.scale)) > Math.log(2.5)) {
      cam.scale = scale
      cam.x = cx
      cam.y = cy
      cam.vx = cam.vy = cam.vs = 0
      return
    }
    this.glide(cx, cy, scale, 0.45, dt)
  },

  /**
   * Keep a followed agent and what it is working on comfortably in view. The camera glides on a
   * critically damped spring (no snaps, no overshoot); when the agent heads somewhere far away,
   * it zooms out on the way and back in on arrival, as map apps do, so the flight stays readable.
   */
  followCamera(a, w, h, dt) {
    const cam = this.camera
    cam.jump = false
    const live = this.beams.filter((b) => b.call.agent === a && this.now <= this.callEnd(b.call) + BEAM_FADE).map((b) => b.node)
    const targets = live.length ? live : a.targets
    let minX = a.x - 30
    let maxX = a.x + 30
    let minY = a.y - 30
    let maxY = a.y + 30
    for (const t of targets) {
      minX = Math.min(minX, t.x - 12)
      maxX = Math.max(maxX, t.x + 12)
      minY = Math.min(minY, t.y - 12)
      maxY = Math.max(maxY, t.y + 12)
    }
    const { top, bottom } = this.freeArea()
    const pad = 70
    const bw = Math.max(320, maxX - minX)
    const bh = Math.max(320, maxY - minY)
    const fit = Math.min((w - pad * 2) / bw, (h - top - bottom - 60) / bh)
    // Only re-zoom when the work area really changed size, so each tool call doesn't breathe.
    if (!cam.fitFor || cam.fitFor !== a || fit / cam.fit > 1.3 || fit / cam.fit < 0.75) {
      cam.fit = fit
      cam.fitFor = a
    }
    let scale = Math.max(0.05, Math.min(1.6, cam.fit) * cam.followZoom)
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2 - this.centreShift(top, bottom, scale)
    const far = Math.hypot(cx - cam.x, cy - cam.y)
    const view = Math.min(w, h) * 0.4
    if (far * scale > view) scale = Math.max(0.02, Math.min(scale, view / far))
    // Zoom reacts a little quicker than the pan, so a long flight pulls out before it travels.
    this.glide(cx, cy, scale, 0.9, dt, 0.6)
  },

  /**
   * Screen pixels to keep clear when fitting: the agent list and toolbar above, the legends below,
   * and room above the topmost island for its title and worktree legend (and parked agents'
   * names), which are drawn in screen space and so aren't in the world bounds.
   */
  freeArea() {
    const ins = this.viewInsets ?? { top: 40, bottom: 30 }
    return { top: ins.top + Math.max(this.titleSpace ?? 30, 26) + 14, bottom: ins.bottom + 18, side: 40 }
  },

  /** How far to move the camera's centre so content centres in the free area, not the canvas. */
  centreShift(top, bottom, scale) {
    // The view is drawn 16px below the canvas centre (see render.js).
    return ((top - bottom) / 2 - 16) / scale
  },

  /** Move the camera towards a view on a spring; zoom springs in log space so it feels even. */
  glide(x, y, scale, time, dt, zoomTime = time) {
    const cam = this.camera
    ;[cam.x, cam.vx] = damp(cam.x, x, cam.vx, time, dt)
    ;[cam.y, cam.vy] = damp(cam.y, y, cam.vy, time, dt)
    let ls
    ;[ls, cam.vs] = damp(Math.log(cam.scale), Math.log(scale), cam.vs, zoomTime, dt)
    cam.scale = Math.exp(ls)
  },

  toWorld(sx, sy, w, h) {
    const cam = this.camera
    return { x: (sx - w / 2) / cam.scale + cam.x, y: (sy - h / 2 - 16) / cam.scale + cam.y }
  }
}
