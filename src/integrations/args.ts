// Shared by the integrations: command-line flags and path helpers.

export type Flags = Map<string, string[]>

export function parseArgs(args: string[], valueFlags: Set<string>): { pos: string[]; flags: Flags } {
  const flags: Flags = new Map()
  const pos: string[] = []
  const add = (k: string, v: string) => (flags.get(k) ?? flags.set(k, []).get(k)!).push(v)
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') break // what follows belongs to another command (kubectl exec … -- sh)
    if (a.length > 1 && a.startsWith('-')) {
      const eq = a.indexOf('=')
      if (eq > 1) add(a.slice(0, eq), a.slice(eq + 1))
      else if (valueFlags.has(a) && i + 1 < args.length) add(a, args[++i])
      else add(a, '')
      continue
    }
    pos.push(a)
  }
  return { pos, flags }
}

export const flag = (flags: Flags, ...names: string[]) => {
  for (const n of names) {
    const v = flags.get(n)
    if (v?.length) return v[v.length - 1]
  }
  return undefined
}
export const flagAll = (flags: Flags, ...names: string[]) => names.flatMap((n) => flags.get(n) ?? [])
export const has = (flags: Flags, ...names: string[]) => names.some((n) => flags.has(n))

/** Joins a path onto a folder ('/'-separated), resolving `.` and `..`; absolute paths stay as they are. */
export function joinPath(base: string, p: string): string {
  const s = p.replace(/\\/g, '/')
  const abs = s.startsWith('/') || /^[A-Za-z]:\//.test(s) || !base
  const parts = (abs ? s : `${base}/${s}`).split('/')
  const out: string[] = []
  for (const part of parts) {
    if (part === '.' || (part === '' && out.length)) continue
    if (part === '..' && out.length > 1) out.pop()
    else out.push(part)
  }
  return out.join('/')
}

/** A name made safe as one key segment. */
export const part = (s: string) => s.replaceAll('/', '∕')
