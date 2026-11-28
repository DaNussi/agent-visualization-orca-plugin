import { assert, test } from 'orca/testing'
import { createPopout, type Address } from './popout'

const panelDir = new URL('../panel/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

test('the popout serves the panel with a shim, answers requests, and turns everyone else away', async () => {
  const memory: { saved: Address | null } = { saved: null }
  const handlers = new Map<string, (input: any) => unknown>([['echo', (input: any) => ({ got: input })]])
  const popout = createPopout(panelDir, handlers, async (method) => ({ method }), {
    load: async () => memory.saved,
    save: async (a) => void (memory.saved = a)
  })
  const url = await popout.url()
  try {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}\/$/)
    const { saved } = memory
    assert.equal(saved && `http://127.0.0.1:${saved.port}/${saved.token}/`, url)

    const page = await fetch(url).then((r) => r.text())
    assert.ok(page.includes('window.orca = { popout: true'), 'index.html gets the shim')
    assert.equal((await fetch(url + 'main.js')).headers.get('content-type'), 'text/javascript; charset=utf-8')

    const rpc = (body: unknown) => fetch(url + 'rpc', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
    assert.deepEqual(await rpc({ name: 'echo', input: { a: 1 } }), { result: { got: { a: 1 } } })
    assert.deepEqual(await rpc({ name: 'host:agents.list' }), { result: { method: 'agents.list' } })
    assert.equal((await rpc({ name: 'nope' })).code, 'unknown_method')

    const origin = url.replace(/\/[^/]+\/$/, '')
    assert.equal((await fetch(origin + '/wrong-token/index.html')).status, 404)
    assert.equal((await fetch(url + '..%2F..%2Fpackage.json')).status, 404)
    assert.equal((await fetch(url + 'worker.ts')).status, 404, 'only panel file types')
  } finally {
    popout.close()
  }

  // After a restart it comes back on the same address, so an open window reconnects.
  const again = createPopout(panelDir, handlers, async () => null, { load: async () => memory.saved, save: async () => {} })
  try {
    assert.equal(await again.url(), url)
  } finally {
    again.close()
  }
})
