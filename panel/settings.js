// The plugin's options. They are declared in orca-plugin.json (`contributes.settings`), so Orca's
// Settings page shows them too; the ⚙ menu in the panel edits the same values. Outside Orca (the
// panel opened in a plain browser) they are kept in localStorage instead.

export const DEFAULTS = {
  /** The rest of the repository, dimly: 'off', 'scope' (the project in scope) or 'all' (every project). */
  untouchedFiles: 'scope',
  effects: true,
  /** How much bigger folders near a project's root are drawn: 1 (all alike) to 4. */
  folderSize: 1,
  kubernetes: true,
  hiddenClusters: '',
  orca: true
}
/** The choices for untouched files, with their labels and hints in the menu. */
export const UNTOUCHED = [
  ['off', 'Off', 'only what agents touched'],
  ['scope', 'In scope', 'the project picked in the scope menu'],
  ['all', 'Everywhere', 'every project agents worked in']
]
const LOCAL_KEY = 'agent-swarm.settings'

export class Settings {
  /** `api`: Orca's settings API (`window.orca.settings`), or null outside Orca. */
  constructor(api) {
    this.api = api ?? null
    this.values = { ...DEFAULTS }
    this.listeners = new Set()
  }

  async load() {
    try {
      this.merge(this.api ? await this.api.get() : JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}'))
    } catch (error) {
      console.warn(`[agent-swarm] settings unavailable: ${error?.code ?? ''} ${error?.message ?? error}`)
    }
    // Someone changed one in Orca's Settings (or another panel did): follow along.
    this.api?.onDidChange?.(async ({ key }) => {
      if (!(key in DEFAULTS)) return
      try {
        this.update(key, await this.api.get(key))
      } catch {}
    })
  }

  merge(values) {
    for (const key of Object.keys(DEFAULTS)) if (typeof values?.[key] === typeof DEFAULTS[key]) this.values[key] = values[key]
    this.values.folderSize = Math.min(4, Math.max(1, this.values.folderSize || 1))
    if (!UNTOUCHED.some(([v]) => v === this.values.untouchedFiles)) this.values.untouchedFiles = DEFAULTS.untouchedFiles
  }

  get(key) {
    return this.values[key]
  }

  /** Change one and save it; listeners hear it right away. */
  async set(key, value) {
    if (!this.update(key, value)) return
    try {
      if (this.api) await this.api.set(key, value)
      else localStorage.setItem(LOCAL_KEY, JSON.stringify(this.values))
    } catch (error) {
      console.warn(`[agent-swarm] could not save ${key}: ${error?.code ?? ''} ${error?.message ?? error}`)
    }
  }

  /** Take a new value; true when it changed (and listeners were told). */
  update(key, value) {
    if (typeof value !== typeof DEFAULTS[key] || this.values[key] === value) return false
    if (key === 'folderSize' && !(value >= 1 && value <= 4)) return false
    if (key === 'untouchedFiles' && !UNTOUCHED.some(([v]) => v === value)) return false
    this.values[key] = value
    for (const fn of this.listeners) fn(key, value)
    return true
  }

  onChange(fn) {
    this.listeners.add(fn)
  }

  /** Kubernetes contexts not to draw, from the comma-separated setting. */
  hiddenClusters() {
    return new Set(
      this.values.hiddenClusters
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  }

  setClusterShown(name, shown) {
    const hidden = this.hiddenClusters()
    if (shown) hidden.delete(name)
    else hidden.add(name)
    return this.set('hiddenClusters', [...hidden].sort().join(', '))
  }

  /** Should a scene key be drawn? Files always are; Orca and cluster objects per their options. */
  shows(key) {
    if (key.startsWith('orca:')) return this.values.orca
    if (!key.startsWith('k8s:')) return true
    if (!this.values.kubernetes) return false
    const slash = key.indexOf('/')
    return !this.hiddenClusters().has(key.slice(4, slash < 0 ? undefined : slash))
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/**
 * The ⚙ menu: view options and, per cluster seen so far, whether to show it.
 * `clusters()` returns [name, calls][] for the clusters agents have touched.
 */
export function setupSettingsMenu({ button, menu, settings, clusters }) {
  const render = () => {
    const hidden = settings.hiddenClusters()
    const seen = new Map(clusters())
    // A hidden cluster stays listed even when no recent call touched it, so it can be shown again.
    for (const name of hidden) if (!seen.has(name)) seen.set(name, 0)
    const k8s = settings.get('kubernetes')
    const rows = [...seen]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(
        ([name, n]) =>
          `<label class="opt sub-opt${k8s ? '' : ' off'}"><input type="checkbox" data-cluster="${esc(name)}"${hidden.has(name) ? '' : ' checked'}${k8s ? '' : ' disabled'} /><span>⎈ ${esc(name)}</span><span class="hint">${n ? `${n} call${n === 1 ? '' : 's'}` : 'hidden'}</span></label>`
      )
      .join('')
    const box = (key, label, hint) =>
      `<label class="opt"><input type="checkbox" data-key="${key}"${settings.get(key) ? ' checked' : ''} /><span>${label}</span><span class="hint">${hint}</span></label>`
    menu.innerHTML = `
      <h3>View</h3>
      <p class="label">Untouched files <span class="hint">the rest of the repo, dimly</span></p>
      ${UNTOUCHED.map(([value, label, hint]) => `<label class="opt sub-opt"><input type="radio" name="untouchedFiles" data-key="untouchedFiles" value="${value}"${settings.get('untouchedFiles') === value ? ' checked' : ''} /><span>${label}</span><span class="hint">${hint}</span></label>`).join('')}
      <label class="opt"><span>Folder size</span><input type="range" min="1" max="4" step="0.25" data-key="folderSize" value="${settings.get('folderSize')}" /><span class="hint">${settings.get('folderSize') > 1 ? `×${settings.get('folderSize')} at the root` : 'all alike'}</span></label>
      ${box('effects', 'Ripples and sparks', 'on reads and changes')}
      <h3>Orca</h3>
      ${box('orca', 'Show Orca', 'worktrees, terminals, messages…')}
      <h3>Kubernetes</h3>
      ${box('kubernetes', 'Show clusters', 'from kubectl and helm')}
      ${rows || `<p class="empty">No clusters yet: they appear once an agent runs kubectl or helm.</p>`}
      <p class="foot">Also in Orca's Settings, under this plugin.</p>`
  }
  const open = () => {
    render()
    menu.hidden = false
    button.classList.add('on')
    button.setAttribute('aria-expanded', 'true')
  }
  const close = () => {
    menu.hidden = true
    button.classList.remove('on')
    button.setAttribute('aria-expanded', 'false')
  }
  button.addEventListener('click', () => (menu.hidden ? open() : close()))
  // A slider applies while it is dragged; the menu redraws only once it is let go (or the thumb would jump).
  menu.addEventListener('input', (e) => {
    if (e.target.type === 'range') void settings.set(e.target.dataset.key, Number(e.target.value))
  })
  menu.addEventListener('change', (e) => {
    const input = e.target
    if (input.type === 'range') render()
    else if (input.dataset.key) void settings.set(input.dataset.key, input.type === 'radio' ? input.value : input.checked)
    else if (input.dataset.cluster) void settings.setClusterShown(input.dataset.cluster, input.checked)
  })
  // Changed here or in Orca's Settings: redraw the open menu (the cluster rows follow "Show clusters").
  settings.onChange(() => {
    if (!menu.hidden && document.activeElement?.type !== 'range') render()
  })
  window.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close()
  })
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !menu.hidden) {
        e.stopImmediatePropagation()
        close()
      }
    },
    { capture: true }
  )
  return { open, close, isOpen: () => !menu.hidden }
}
