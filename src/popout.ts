// Serves the panel to a browser window of its own. Orca has no API to pop a plugin panel out, so
// the worker serves panel/ on 127.0.0.1 under a random token and the panel opens that address
// with shell.openExternal. A small shim stands in for `window.orca` there: requests go to the same
// handlers the Orca panel uses, over fetch; the window polls like the panel does, so it needs no
// pushed events. Only this machine can connect, and only with the token.

type Handler = (input: any) => unknown
type Server = { url: string; close(): void }
/** Where the window last found the server; reused after a worker restart so an open window reconnects. */
export type Address = { port: number; token: string }

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  json: 'application/json'
}

/** The shim the served index.html gets before its own scripts: `window.orca` over fetch. */
export const SHIM = `<script>
(() => {
  const call = async (name, input) => {
    const res = await fetch('rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, input: input ?? {} }) })
    const body = await res.json().catch(() => ({ error: 'worker unavailable', code: 'unavailable' }))
    if (body.error) throw Object.assign(new Error(body.error), { code: body.code })
    return body.result
  }
  const none = () => ({ dispose() {} })
  const settings = {
    get: async (key) => {
      const { values } = await call('settings.read')
      return key === undefined ? values : values[key]
    },
    set: async (key, value) => void (await call('settings.write', { key, value })),
    onDidChange: none
  }
  window.orca = { popout: true, plugin: { request: call, on: none }, host: { call: (m, p) => call('host:' + m, p) }, settings, on: none }
})()
</script>`

/**
 * Starts the server on first use and returns its address. `handlers` are the panel requests the
 * window may make; `host` answers the host calls the panel makes itself (`host:<method>`).
 */
export function createPopout(
  panelDir: string,
  handlers: Map<string, Handler>,
  host: (method: string, params: unknown) => Promise<unknown>,
  memory: { load(): Promise<Address | null>; save(address: Address): Promise<void> }
) {
  let server: Promise<Server> | null = null

  async function start(): Promise<Server> {
    const last = await memory.load().catch(() => null)
    const http: any = await import('node:http')
    const fs: any = await import('node:fs')
    const path: any = await import('node:path')
    const crypto: any = await import('node:crypto')
    const token = last?.token && /^[\w-]{20,}$/.test(last.token) ? last.token : crypto.randomBytes(18).toString('base64url')
    const prefix = `/${token}/`
    let port = 0

    const send = (res: any, status: number, type: string, body: string | Uint8Array) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(body)
    }
    const json = (res: any, body: unknown) => send(res, 200, TYPES.json, JSON.stringify(body))

    const srv = http.createServer(async (req: any, res: any) => {
      // Only this address, so another site's page can't reach it through a DNS name of its own.
      if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, 'text/plain', 'forbidden')
      const url = new URL(req.url, `http://127.0.0.1:${port}`)
      if (!url.pathname.startsWith(prefix)) return send(res, 404, 'text/plain', 'not found')
      const rel = url.pathname.slice(prefix.length) || 'index.html'

      if (rel === 'rpc' && req.method === 'POST') {
        let raw = ''
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 64 * 1024) return send(res, 413, 'text/plain', 'too large')
        }
        try {
          const { name, input } = JSON.parse(raw) as { name: string; input: unknown }
          if (name.startsWith('host:')) return json(res, { result: await host(name.slice(5), input) })
          const handler = handlers.get(name)
          if (!handler) return json(res, { error: `unknown request ${name}`, code: 'unknown_method' })
          return json(res, { result: await handler(input ?? {}) })
        } catch (error) {
          return json(res, { error: String((error as Error)?.message ?? error), code: (error as { code?: string })?.code ?? 'failed' })
        }
      }

      if (req.method !== 'GET' || !/^[\w.-]+$/.test(rel)) return send(res, 404, 'text/plain', 'not found')
      const type = TYPES[rel.split('.').pop() ?? '']
      if (!type) return send(res, 404, 'text/plain', 'not found')
      try {
        const file = await fs.promises.readFile(path.join(panelDir, rel))
        if (rel !== 'index.html') return send(res, 200, type, file)
        return send(res, 200, type, String(file).replace('<head>', `<head>\n${SHIM}`))
      } catch {
        return send(res, 404, 'text/plain', 'not found')
      }
    })

    const listen = (at: number) =>
      new Promise<void>((resolve, reject) => {
        srv.once('error', reject)
        srv.listen(at, '127.0.0.1', () => {
          srv.off('error', reject)
          resolve()
        })
      })
    // The same port as last time when it is free, so a window left open finds the server again.
    await listen(last?.port ?? 0).catch(() => listen(0))
    port = srv.address().port
    srv.unref?.()
    await memory.save({ port, token }).catch(() => {})
    return { url: `http://127.0.0.1:${port}${prefix}`, close: () => srv.close() }
  }

  /** Brings the server back after a restart, when a window was opened before. */
  async function resume(): Promise<void> {
    if (await memory.load().catch(() => null)) await url().catch(() => {})
  }

  async function url(): Promise<string> {
    server ??= start().catch((error) => {
      server = null
      throw error
    })
    return (await server).url
  }

  return {
    url,
    resume,
    close(): void {
      void server?.then((s) => s.close()).catch(() => {})
      server = null
    }
  }
}
