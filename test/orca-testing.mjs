// A minimal stand-in for Orca's `orca/testing` kit, so the worker tests run on CI where Orca is
// not installed. It covers what src/*.test.ts uses (test/assert, mockHost, hostError, mountWorker)
// and mimics the host's checks that matter for a worker: capabilities, JSON-only payloads, the
// hook deadline and unknown request names. `orca plugin test .` still runs the real kit locally.
import assertStrict from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import * as nodeTest from 'node:test'

export const { test, describe, beforeEach, afterEach } = nodeTest
export const assert = assertStrict

const HOOK_DEADLINE_MS = 2000
const CONTINUE = Symbol('hookContinue')

/** The orca-plugin.json of the plugin under test: nearest one at or above the working directory. */
function readManifest() {
  let dir = process.cwd()
  for (;;) {
    const file = path.join(dir, 'orca-plugin.json')
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
    const up = path.dirname(dir)
    if (up === dir) return {}
    dir = up
  }
}

export function hostError(code, message = code, retryAfterMs) {
  const error = new Error(message)
  error.code = code
  error.retryable = code === 'rate_limited' || code === 'unavailable' || code === 'timeout'
  if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs
  return error
}

/** The capability kind a host method needs, as Orca checks it. */
function capabilityFor(method) {
  const [domain] = method.split('.')
  if (domain === 'storage') return 'storage:own'
  if (domain === 'settings') return 'settings:own'
  if (domain === 'secrets') return 'secrets:own'
  // Showing or changing things in Orca's window needs workspace:write, as Orca checks it.
  if (method === 'workspace.open' || method === 'terminal.focus') return 'workspace:write'
  if (domain === 'workspace') return 'workspace:read'
  if (method === 'agent.listSessions' || method === 'agent.resume') return 'history:read'
  if (domain === 'agent') return 'agent:read'
  return null
}

const json = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

export function mockHost(options = {}) {
  const manifest = readManifest()
  const granted = new Set(options.capabilities ?? (manifest.capabilities ?? []).map((c) => c.kind))
  const data = {
    storage: { ...(options.storage ?? {}) },
    settings: { ...(options.settings ?? {}) },
    secrets: { ...(options.secrets ?? {}) }
  }
  const calls = []
  const refusals = []
  const results = new Map(Object.entries(options.results ?? {}))

  const refuse = (method, code, message) => {
    refusals.push({ method, code, message })
    throw hostError(code, message)
  }

  const builtIn = (method, params = {}) => {
    const [domain, op] = method.split('.')
    const store = data[domain]
    if (!store) return refuse(method, 'unknown_method', `no mock result for ${method}`)
    if (op === 'get') return { value: store[params.key] ?? null }
    if (op === 'set') {
      store[params.key] = json(params.value)
      return { ok: true }
    }
    if (op === 'delete') {
      delete store[params.key]
      return { ok: true }
    }
    if (op === 'keys') return { keys: Object.keys(store) }
    return refuse(method, 'unknown_method', `unknown method ${method}`)
  }

  const host = {
    calls,
    refusals,
    callsOf: (method) => calls.filter((c) => c.method === method).map((c) => c.params),
    respond: (method, result) => results.set(method, result),
    data: () => json(data),
    /** Used by mountWorker: one host call, checked as Orca checks it. */
    async call(method, params) {
      calls.push({ method, params: json(params) })
      const cap = capabilityFor(method)
      if (cap && !granted.has(cap)) refuse(method, 'capability_denied', `${method} needs ${cap}`)
      if (results.has(method)) {
        const r = results.get(method)
        return json(typeof r === 'function' ? await r(json(params)) : r)
      }
      return builtIn(method, json(params))
    },
    granted
  }
  return host
}

export async function mountWorker(module, options = {}) {
  const manifest = readManifest()
  const host = options.host ?? mockHost()
  const allowedHooks = new Set((options.hooks ?? manifest.contributes?.hooks ?? []).map((h) => (typeof h === 'string' ? h : h.event)))
  const allowedEvents = new Set(options.events ?? manifest.contributes?.events ?? [])
  const allowedCommands = new Set(options.commands ?? (manifest.contributes?.commands ?? []).map((c) => c.id ?? c))

  const logs = []
  const posts = []
  const hooks = new Map()
  const events = new Map()
  const commands = new Map()
  const handlers = new Map()

  const register = (map, key, fn) => {
    const list = map.get(key) ?? []
    list.push(fn)
    map.set(key, list)
    return {
      dispose: () =>
        map.set(
          key,
          (map.get(key) ?? []).filter((f) => f !== fn)
        )
    }
  }
  const storageApi = (domain) => ({
    get: async (key) => (await host.call(`${domain}.get`, { key })).value,
    set: async (key, value) => void (await host.call(`${domain}.set`, { key, value })),
    delete: async (key) => void (await host.call(`${domain}.delete`, { key })),
    keys: async () => (await host.call(`${domain}.keys`, {})).keys,
    onDidChange: () => ({ dispose() {} })
  })

  const orca = {
    api: { major: 1, minor: 99 },
    commands: {
      register(id, fn) {
        if (!allowedCommands.has(id)) throw hostError('not_permitted', `command ${id} is not in contributes.commands`)
        return register(commands, id, fn)
      }
    },
    events: {
      on: (event, fn) => (allowedEvents.has(event) ? register(events, event, fn) : { dispose() {} })
    },
    hooks: {
      on: (hook, fn) => (allowedHooks.has(hook) ? register(hooks, hook, fn) : { dispose() {} })
    },
    host: { call: (method, params) => host.call(method, params), has: () => true },
    panels: {
      handle(name, fn) {
        handlers.set(name, fn)
        return { dispose: () => handlers.get(name) === fn && handlers.delete(name) }
      },
      post(event, payload, opts) {
        posts.push({ event, payload: json(payload), ...(opts?.panel ? { panel: opts.panel } : {}) })
      }
    },
    storage: storageApi('storage'),
    settings: storageApi('settings'),
    secrets: storageApi('secrets'),
    grantedCapabilities: [...host.granted],
    log: (message) => void logs.push(String(message))
  }

  await module.default?.(orca)

  return {
    host,
    logs,
    posts,
    get refusals() {
      return host.refusals
    },
    async emit(event, payload) {
      for (const fn of events.get(event) ?? []) await fn(json(payload))
    },
    hooks: {
      async fire(hook, event) {
        let current = json(event)
        for (const fn of hooks.get(hook) ?? []) {
          const next = (changed) => {
            if (changed !== undefined) current = json(changed)
            return CONTINUE
          }
          let result
          try {
            result = await Promise.race([
              Promise.resolve(fn(json(current), next)),
              new Promise((_, reject) => setTimeout(() => reject(new Error(`hook ${hook} timed out`)), HOOK_DEADLINE_MS).unref?.())
            ])
          } catch (error) {
            logs.push(`hook ${hook} failed: ${String(error)}`)
            continue
          }
          if (result && typeof result === 'object' && typeof result.deny === 'string') return { kind: 'deny', reason: result.deny }
        }
        return { kind: 'continue', event: current }
      }
    },
    async command(id, args) {
      const [fn] = commands.get(id) ?? []
      if (!fn) throw hostError('unknown_method', `no command ${id}`)
      return json(await fn(json(args), { signal: new AbortController().signal }))
    },
    async request(name, input, caller = {}) {
      const fn = handlers.get(name)
      if (!fn) throw hostError('unknown_method', `no handler for ${name}`)
      const panel = { id: 'test-panel', surface: 'panel', contributionId: caller.panel ?? manifest.contributes?.panels?.[0]?.id ?? 'panel' }
      return json(await fn(json(input), { panel, signal: new AbortController().signal }))
    },
    async deactivate() {
      await module.deactivate?.()
      hooks.clear()
      events.clear()
      commands.clear()
      handlers.clear()
    }
  }
}
