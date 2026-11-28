// The visual guide: every element the scene draws, with a small example of each, built from the
// same palette the renderer uses so the examples always match what is on screen.

import { OP_COLORS, TOOL_KINDS, WORKTREE_COLORS, agentColor, fileType } from './palette.js'
import { PIE_SIZE, PIE_SOLID, pieSlices } from './render.js'

const FOLDER = '#c3cad6'
const EDGE = 'var(--guide-edge)'
const FG = 'var(--guide-fg)'
const BG = 'var(--guide-bg)'
const TS = fileType('a.ts').color
const JAVA = fileType('A.java').color
const YAML = fileType('a.yaml').color
const AGENT = agentColor(0)
const AGENT2 = agentColor(1)

/** One example: a 120×72 SVG. */
const svg = (body) => `<svg viewBox="0 0 120 72" width="120" height="72" aria-hidden="true">${body}</svg>`
const dot = (x, y, r, fill, extra = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${extra}/>`
const ring = (x, y, r, stroke, w = 1.5, extra = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${stroke}" stroke-width="${w}" ${extra}/>`
const line = (x1, y1, x2, y2, stroke, w = 1, extra = '') =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" ${extra}/>`
const text = (x, y, s, fill = FG, size = 8, extra = '') =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" text-anchor="middle" ${extra}>${s}</text>`
const spin = (x, y, dur = '1.2s') =>
  `<animateTransform attributeName="transform" type="rotate" from="0 ${x} ${y}" to="360 ${x} ${y}" dur="${dur}" repeatCount="indefinite"/>`
const pulse = (from, to, dur = '1.4s') => `<animate attributeName="r" values="${from};${to};${from}" dur="${dur}" repeatCount="indefinite"/>`
/** A part of a ring, from angle a0 to a1 (degrees, 0 = up, clockwise). */
function arc(x, y, r, a0, a1, stroke, w = 1.6) {
  const p = (a) => [x + r * Math.sin((a * Math.PI) / 180), y - r * Math.cos((a * Math.PI) / 180)]
  const [x0, y0] = p(a0)
  const [x1, y1] = p(a1)
  return `<path d="M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round"/>`
}
/** Packets travelling along a beam; `toEnd` runs them from (x1,y1) to (x2,y2). */
function packets(x1, y1, x2, y2, color, toEnd = true) {
  const [ax, ay, bx, by] = toEnd ? [x1, y1, x2, y2] : [x2, y2, x1, y1]
  return [0, 0.33, 0.66]
    .map(
      (k) =>
        `<circle r="2.2" fill="${color}"><animateMotion dur="1.1s" begin="${-k * 1.1}s" repeatCount="indefinite" path="M${ax} ${ay} L${bx} ${by}"/></circle>`
    )
    .join('')
}
function beam(x1, y1, x2, y2, op, toEnd) {
  return line(x1, y1, x2, y2, OP_COLORS[op], 1.6, 'stroke-opacity="0.55"') + packets(x1, y1, x2, y2, OP_COLORS[op], toEnd)
}
/** An agent orb with its glow; a working one pulses, an idle one glows faintly. */
function agent(x, y, color = AGENT, r = 8, { working = true } = {}) {
  const glow = `<circle cx="${x}" cy="${y}" r="${r * 2.4}" fill="${color}" opacity="${working ? 0.18 : 0.08}">${working ? pulse(r * 2, r * 2.8) : ''}</circle>`
  return glow + dot(x, y, r, color, `stroke="${BG}" stroke-width="2"`)
}

/** The pie over a file dot, as render.js draws it: `ops` maps each kind of call to its count. */
const pie = (x, y, dotR, ops) => {
  const r = +(dotR * PIE_SIZE).toFixed(2)
  const slices = pieSlices(ops)
  const pt = (a) => `${+(x + Math.cos(a) * r).toFixed(2)} ${+(y + Math.sin(a) * r).toFixed(2)}`
  const id = (kind) => `pie-${x}-${y}-${kind}`
  const defs = slices
    .map(
      (sl) =>
        `<radialGradient id="${id(sl.kind)}" gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${r}">` +
        `<stop offset="0" stop-color="${OP_COLORS[sl.kind]}"/><stop offset="${PIE_SOLID}" stop-color="${OP_COLORS[sl.kind]}"/>` +
        `<stop offset="1" stop-color="${OP_COLORS[sl.kind]}" stop-opacity="0"/></radialGradient>`
    )
    .join('')
  const wedges = slices
    .map((sl) =>
      slices.length === 1
        ? dot(x, y, r, `url(#${id(sl.kind)})`)
        : `<path d="M${x} ${y} L${pt(sl.from)} A${r} ${r} 0 ${sl.to - sl.from > Math.PI ? 1 : 0} 1 ${pt(sl.to)} Z" fill="url(#${id(sl.kind)})"/>`
    )
    .join('')
  return `<defs>${defs}</defs>${wedges}`
}

const swatch = (color, label) => `<span class="g-sw"><i style="background:${color}"></i>${label}</span>`

/** The guide's sections: [title, intro, items]; each item is [title, example svg, explanation]. */
function sections() {
  return [
    [
      'The graph',
      'Each project is a graph of its folders and files. Its worktrees share it, so the same file in two worktrees is one dot.',
      [
        [
          'Project island',
          svg(
            text(60, 11, 'web-app', FG, 9, 'font-weight="700"') +
              `<circle cx="33" cy="20" r="2.5" fill="${WORKTREE_COLORS[0]}"/>` +
              text(52, 23, 'main', 'var(--guide-muted)', 7) +
              `<circle cx="72" cy="20" r="2.5" fill="${WORKTREE_COLORS[1]}"/>` +
              text(90, 23, 'feature', 'var(--guide-muted)', 7) +
              line(60, 48, 38, 38, EDGE) +
              line(60, 48, 84, 40, EDGE) +
              line(60, 48, 58, 64, EDGE) +
              dot(60, 48, 5, FOLDER) +
              dot(38, 38, 2.5, TS) +
              dot(84, 40, 2.5, JAVA) +
              dot(58, 64, 2.5, YAML)
          ),
          'Every project is a separate island with its name on top. Underneath is its <b>worktree legend</b>: one colour per worktree. Hover an entry to highlight that worktree’s files and agents; click it to keep the highlight.'
        ],
        [
          'Folder',
          svg(
            line(30, 36, 60, 36, EDGE) +
              line(60, 36, 92, 22, EDGE) +
              line(60, 36, 92, 50, EDGE) +
              dot(30, 36, 3.5, FOLDER) +
              dot(60, 36, 7, FOLDER) +
              dot(92, 22, 3.5, FOLDER) +
              dot(92, 50, 3.5, FOLDER) +
              text(60, 56, '…/main/java', 'var(--guide-muted)', 7)
          ),
          'Grey dots are folders. The more files and subfolders a folder holds, the bigger its dot. A chain of folders that only lead to one subfolder (like <code>src/main/java</code>) is shown as a single dot, labelled with its last two names.'
        ],
        [
          'File',
          svg(
            line(60, 36, 28, 22, EDGE) +
              line(60, 36, 30, 52, EDGE) +
              line(60, 36, 92, 20, EDGE) +
              line(60, 36, 94, 52, EDGE) +
              dot(60, 36, 5, FOLDER) +
              dot(28, 22, 4, TS) +
              dot(30, 52, 4, JAVA) +
              dot(92, 20, 2, YAML, 'opacity="0.55"') +
              dot(94, 52, 2, TS, 'opacity="0.55"')
          ),
          'Coloured dots are files, coloured by type (the legend at the bottom left lists the types in view). Small faint dots are files no agent has touched yet; touched files are bright, and grow the more often they are used.'
        ],
        [
          'Links',
          svg(
            line(20, 36, 56, 36, EDGE) +
              line(56, 36, 100, 18, FG, 1.4, 'stroke-opacity="0.7"') +
              line(56, 36, 100, 54, EDGE) +
              dot(20, 36, 4, FOLDER) +
              dot(56, 36, 5, FOLDER) +
              dot(100, 18, 4, TS) +
              dot(100, 54, 3, JAVA)
          ),
          'Thin lines connect each file to its folder and each folder to its parent. A link lights up while the file at its end is busy, and when you hover either end.'
        ]
      ]
    ],
    [
      'Rings and marks on files',
      'Small additions to a file dot tell what happened to it.',
      [
        [
          'Activity pie',
          svg(
            dot(20, 34, 10, JAVA) +
              pie(20, 34, 10, { read: 3 }) +
              text(20, 60, 'read', 'var(--guide-muted)', 7) +
              dot(60, 34, 10, YAML) +
              pie(60, 34, 10, { read: 3, edit: 1 }) +
              text(60, 60, '3 reads, edit', 'var(--guide-muted)', 7) +
              dot(100, 34, 10, TS) +
              pie(100, 34, 10, { read: 1, edit: 2, write: 1 }) +
              text(100, 60, 'created', 'var(--guide-muted)', 7)
          ),
          'In the middle of each file is a small pie of what agents did to it: a wedge for each kind of call, sized by how often it happened, clockwise from the top: <b style="color:' +
            OP_COLORS.read +
            '">read</b>, <b style="color:' +
            OP_COLORS.search +
            '">search</b>, <b style="color:' +
            OP_COLORS.exec +
            '">run</b>, <b style="color:' +
            OP_COLORS.edit +
            '">edit</b>, <b style="color:' +
            OP_COLORS.write +
            '">write</b> (usually creating it). A file that was only read is all blue; three reads and an edit are three quarters blue, one quarter amber. The pie fades out at its edge into the file’s type colour. When zoomed far out the dots are too small for it.'
        ],
        [
          'Worktree ring, split into arcs',
          svg(
            dot(26, 36, 6, TS) +
              ring(26, 36, 9.5, WORKTREE_COLORS[0], 1.6) +
              text(26, 56, '1', 'var(--guide-muted)', 7) +
              dot(60, 36, 6, TS) +
              arc(60, 36, 9.5, 14, 166, WORKTREE_COLORS[0]) +
              arc(60, 36, 9.5, 194, 346, WORKTREE_COLORS[1]) +
              text(60, 56, '2', 'var(--guide-muted)', 7) +
              dot(94, 36, 6, TS) +
              arc(94, 36, 9.5, 14, 106, WORKTREE_COLORS[0]) +
              arc(94, 36, 9.5, 134, 226, WORKTREE_COLORS[1]) +
              arc(94, 36, 9.5, 254, 346, WORKTREE_COLORS[2]) +
              text(94, 56, '3', 'var(--guide-muted)', 7) +
              text(60, 67, 'worktrees that touched it', 'var(--guide-muted)', 7)
          ),
          'When a project has more than one worktree, each file touched in it gets a ring in the colours of the worktrees that touched it. The ring is <b>split into one arc per worktree</b>: a file worked on in two worktrees has two arcs, which shows where branches overlap (and might conflict). One unbroken ring means only one worktree touched it.'
        ],
        [
          'Activity glow',
          svg(dot(40, 36, 14, OP_COLORS.edit, 'opacity="0.3"') + dot(40, 36, 5, TS) + dot(84, 36, 9, OP_COLORS.read, 'opacity="0.18"') + dot(84, 36, 4, JAVA)),
          'A file that was just used glows in the colour of what happened (see <b>Beams</b>), then cools down over a few seconds. The brighter and bigger the glow, the more recent.'
        ],
        [
          'Deleted',
          svg(line(60, 36, 30, 36, EDGE) + dot(30, 36, 4, FOLDER) + dot(60, 36, 5, JAVA, 'opacity="0.25"') + text(60, 58, 'deleted', 'var(--guide-muted)', 7)),
          'A file an agent deleted stays in place, faded out, so you can still see where it was.'
        ]
      ]
    ],
    [
      'What agents do',
      'Every tool call an agent makes shows up as it happens.',
      [
        [
          'Beams',
          svg(
            agent(18, 36, AGENT, 6) +
              beam(18, 36, 102, 16, 'read', false) +
              beam(18, 36, 102, 36, 'edit', true) +
              beam(18, 36, 102, 56, 'write', true) +
              dot(102, 16, 3.5, TS) +
              dot(102, 36, 3.5, TS) +
              dot(102, 56, 3.5, JAVA)
          ),
          `A line from the agent to each file it uses, coloured by what it does: ${swatch(OP_COLORS.read, 'read')} ${swatch(OP_COLORS.edit, 'edit')} ${swatch(OP_COLORS.write, 'write')} ${swatch(OP_COLORS.delete, 'delete')} ${swatch(OP_COLORS.search, 'search')}. The dots on a beam show the direction: they flow <b>to the agent</b> when it reads or searches, and <b>to the file</b> when it changes it.`
        ],
        [
          'Read scan',
          svg(
            dot(60, 36, 4, TS) +
              `<circle cx="60" cy="36" r="4" fill="none" stroke="${OP_COLORS.read}" stroke-width="1.4"><animate attributeName="r" values="4;22" dur="1.2s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.8;0" dur="1.2s" repeatCount="indefinite"/></circle>` +
              `<circle cx="60" cy="36" r="4" fill="none" stroke="${OP_COLORS.read}" stroke-width="1.4"><animate attributeName="r" values="4;22" dur="1.2s" begin="-0.45s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.8;0" dur="1.2s" begin="-0.45s" repeatCount="indefinite"/></circle>`
          ),
          'Rings sweep out of a file twice when it is read, so reads stand out even when the beam is short.'
        ],
        [
          'Sparks',
          svg(
            dot(60, 36, 5, TS) +
              [0, 50, 100, 150, 200, 250, 300]
                .map((a) => {
                  const x = 60 + Math.cos((a * Math.PI) / 180) * 16
                  const y = 36 + Math.sin((a * Math.PI) / 180) * 16
                  return `<rect x="${(x - 1).toFixed(1)}" y="${(y - 1).toFixed(1)}" width="2.2" height="2.2" fill="${a % 100 ? OP_COLORS.write : OP_COLORS.edit}"/>`
                })
                .join('')
          ),
          'A burst of sparks flies off a file when it is edited, written or deleted.'
        ]
      ]
    ],
    [
      'Agents',
      'Each agent is a glowing orb in a colour of its own, flying to the files it works on.',
      [
        [
          'Agent orb',
          svg(
            agent(36, 36, AGENT, 8) +
              text(36, 14, 'Fix login', AGENT, 8, 'font-weight="700"') +
              agent(88, 36, AGENT2, 8, { working: false }) +
              text(88, 60, 'waiting', 'var(--guide-muted)', 7)
          ),
          'Its name is above it (choose name, workspace or both with <b>Label</b>). A working agent pulses; a waiting or finished one is dimmed and, after a few quiet seconds, moves out of the way to a row above its project’s title, until it works on files again. A faint trail shows where it just flew from.'
        ],
        [
          'Running a tool',
          svg(
            agent(60, 36, AGENT, 8) +
              `<g>${arc(60, 36, 13, 0, 126, TOOL_KINDS.shell.color, 2)}${spin(60, 36, '1.3s')}</g>` +
              text(60, 64, '❯ Bash · npm test · 12s', TOOL_KINDS.shell.color, 7)
          ),
          'While a tool runs, an arc spins around the orb in the colour of the tool, and a line under the orb says what it runs and for how long (<code>+1</code> means one more call is running).'
        ],
        [
          'Process satellites',
          svg(
            agent(60, 36, AGENT, 7) +
              `<g>${dot(80, 36, 3.2, TOOL_KINDS.shell.color, `stroke="${BG}" stroke-width="1.2"`)}${dot(40, 36, 3.2, TOOL_KINDS.web.color, `stroke="${BG}" stroke-width="1.2"`)}${spin(60, 36, '3.5s')}</g>` +
              ring(60, 36, 28, TOOL_KINDS.mcp.color, 1, 'stroke-dasharray="2 3" opacity="0.5"') +
              `<g>${dot(60, 8, 3.2, TOOL_KINDS.mcp.color, `stroke="${BG}" stroke-width="1.2"`)}${spin(60, 36, '7s')}</g>`
          ),
          `Each process an agent runs orbits it as a small satellite: ${swatch(TOOL_KINDS.shell.color, 'shell')} ${swatch(TOOL_KINDS.web.color, 'web')} ${swatch(TOOL_KINDS.agent.color, 'subagent')} ${swatch(TOOL_KINDS.mcp.color, 'MCP')}. Background processes circle further out on a dashed orbit. A command’s beams start at its satellite, so you can see which files that command reads or writes.`
        ],
        [
          'Subagent',
          svg(line(30, 40, 86, 26, AGENT2, 1.2, 'stroke-dasharray="4 4" opacity="0.6"') + agent(30, 40, AGENT, 8) + agent(86, 26, AGENT2, 5.5)),
          'An agent started by another agent is a smaller orb on a dashed line to the agent that started it.'
        ],
        [
          'Blocked',
          svg(agent(60, 36, AGENT, 8, { working: false }) + ring(60, 36, 12.5, OP_COLORS.edit, 2, 'stroke-dasharray="3 3"')),
          'A dashed amber ring means the agent is waiting for you, for example to approve a permission.'
        ],
        [
          'Followed',
          svg(agent(60, 36, AGENT, 8) + `<g>${ring(60, 36, 17, AGENT, 1.6, 'stroke-dasharray="5 4"')}${spin(60, 36, '6s')}</g>`),
          'The agent the camera follows has a slowly turning dashed ring in its own colour. Click an orb or its row to follow it; Esc, the <b>Following</b> chip or dragging the view stops.'
        ]
      ]
    ],
    [
      'Using it',
      '',
      [
        [
          'Hover',
          svg(
            line(60, 36, 28, 22, FG, 1.4) +
              line(60, 36, 30, 54, FG, 1.4) +
              line(60, 36, 100, 36, EDGE, 1, 'opacity="0.3"') +
              dot(60, 36, 6, FG) +
              dot(28, 22, 4, TS) +
              dot(30, 54, 4, JAVA) +
              dot(100, 36, 4, YAML, 'opacity="0.2"')
          ),
          'Hover a dot to highlight it and its links and fade everything else, with details in a tooltip.'
        ],
        [
          'Drag and zoom',
          svg(dot(60, 36, 6, FOLDER) + line(60, 36, 90, 20, EDGE) + dot(90, 20, 4, TS) + text(60, 64, 'drag · scroll · double-click', 'var(--guide-muted)', 7)),
          'In the graph layout, drag a dot to pull it around; drag the background to pan and scroll to zoom. Double-click empty space (or <b>Fit</b>) to frame everything again.'
        ],
        [
          'Open an agent’s chat',
          svg(agent(40, 36, AGENT, 8) + `<rect x="64" y="27" width="44" height="18" rx="5" fill="none" stroke="${AGENT}"/>` + text(86, 39, 'Open ↗', FG, 8)),
          'Use <b>Open ↗</b> on an agent’s row, or double-click its orb, to jump to its terminal (or to the workspace of an Orca chat).'
        ]
      ]
    ]
  ]
}

/** The guide's HTML (no outer element). */
export function guideHtml() {
  return sections()
    .map(
      ([title, intro, items]) =>
        `<section><h3>${title}</h3>${intro ? `<p class="g-intro">${intro}</p>` : ''}` +
        items.map(([name, example, body]) => `<div class="g-item"><div class="g-ex">${example}</div><div><h4>${name}</h4><p>${body}</p></div></div>`).join('') +
        `</section>`
    )
    .join('')
}

/** Wire the guide's button and overlay: open with the button or "?", close with ✕, Esc or the backdrop. */
export function setupGuide({ button, overlay, body, close }) {
  let filled = false
  const open = () => {
    if (!filled) {
      body.innerHTML = guideHtml()
      filled = true
    }
    overlay.hidden = false
    button.classList.add('on')
    close.focus()
  }
  const shut = () => {
    overlay.hidden = true
    button.classList.remove('on')
  }
  button.addEventListener('click', () => (overlay.hidden ? open() : shut()))
  close.addEventListener('click', shut)
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) shut()
  })
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !overlay.hidden) {
        e.stopImmediatePropagation()
        shut()
      } else if (e.key === '?' && !e.target.closest?.('input, select, textarea')) {
        if (overlay.hidden) open()
        else shut()
      }
    },
    { capture: true }
  )
  return { open, close: shut, isOpen: () => !overlay.hidden }
}
