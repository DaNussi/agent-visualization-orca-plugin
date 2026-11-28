import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { extract, fromCommand, guessWorkspace, normalizePath, resolveRoot } from './extract'
import { parseClaudeLine, parseCodexLine } from './transcripts'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const HOOKS = ['agent.tool.before', 'agent.tool.after']
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('classifies Claude Code tools', () => {
  assert.deepEqual(extract('Read', { file_path: 'C:\\repo\\src\\a.ts' }), { op: 'read', paths: ['C:/repo/src/a.ts'], detail: undefined })
  assert.equal(extract('Edit', { file_path: '/r/a.ts', old_string: 'x', new_string: 'y' }).op, 'edit')
  assert.equal(extract('MultiEdit', { file_path: '/r/a.ts', edits: [] }).op, 'edit')
  assert.equal(extract('Write', { file_path: '/r/new.ts', content: '...' }).op, 'write')
  assert.deepEqual(extract('Grep', { pattern: 'foo', path: '/r/src' }).paths, ['/r/src'])
  assert.equal(extract('Grep', { pattern: 'foo', path: '/r/src' }).op, 'search')
  assert.equal(extract('NotebookEdit', { notebook_path: '/r/n.ipynb' }).paths[0], '/r/n.ipynb')
})

test('tells which files a command reads and which it changes', () => {
  const ops = (cmd: string) => {
    const r = fromCommand(cmd)
    return Object.fromEntries(r.paths.map((p, i) => [p, r.ops[i]]))
  }
  assert.deepEqual(ops('cat src/a.ts src/b.ts > out/all.ts'), { 'out/all.ts': 'write', 'src/a.ts': 'read', 'src/b.ts': 'read' })
  assert.deepEqual(ops('echo done >> log/build.log'), { 'log/build.log': 'edit' })
  assert.deepEqual(ops("sed -i 's/foo/bar/' src/config.ts"), { 'src/config.ts': 'edit' })
  assert.deepEqual(ops("perl -pi -e 's/a/b/' lib/x.pm"), { 'lib/x.pm': 'edit' })
  assert.deepEqual(ops('cp templates/base.yaml k8s/app.yaml'), { 'k8s/app.yaml': 'write', 'templates/base.yaml': 'read' })
  assert.deepEqual(ops('mv old/name.ts new/name.ts'), { 'new/name.ts': 'write', 'old/name.ts': 'delete' })
  assert.deepEqual(ops('wc -l < data/rows.csv'), { 'data/rows.csv': 'read' })
  assert.equal(fromCommand('cat src/a.ts > out/all.ts').op, 'write', 'the call as a whole takes its strongest op')
  // extract() passes per-file ops only when they differ.
  const mixed = extract('Bash', { command: 'cat src/a.ts | tee out/copy.ts' })
  assert.deepEqual(mixed.paths, ['out/copy.ts', 'src/a.ts'])
  assert.deepEqual(mixed.ops, ['write', 'read'])
  assert.equal(extract('Bash', { command: 'cat src/a.ts' }).ops, undefined)
})

test('describes tools that run something rather than touch files', () => {
  assert.equal(extract('WebFetch', { url: 'https://example.com/docs', prompt: 'summarize' }).detail, 'https://example.com/docs')
  assert.equal(extract('WebSearch', { query: 'orca plugin api' }).detail, 'orca plugin api')
  assert.equal(extract('Task', { description: 'Review the  changes', prompt: 'long...' }).detail, 'Review the changes')
  assert.equal(extract('Bash', { command: 'npm test', description: 'Run tests' }).detail, 'npm test')
  assert.equal(extract('Bash', { command: 'npm run dev', run_in_background: true }).background, true)
  assert.equal(extract('Bash', { command: 'npm test' }).background, undefined)
})

test('reads Codex apply_patch bodies', () => {
  const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: src/b.ts\n+new\n*** End Patch'
  const r = extract('apply_patch', { input: patch })
  assert.deepEqual(r.paths, ['src/a.ts', 'src/b.ts'])
  assert.equal(r.op, 'write')
})

test('guesses files from shell commands', () => {
  assert.deepEqual(fromCommand('cat src/a.ts | head -20'), { op: 'read', paths: ['src/a.ts'], ops: ['read'] })
  assert.deepEqual(fromCommand('rm -rf dist/old.js'), { op: 'delete', paths: ['dist/old.js'], ops: ['delete'] })
  assert.deepEqual(fromCommand('echo hi > notes.txt'), { op: 'write', paths: ['notes.txt'], ops: ['write'] })
  assert.equal(fromCommand('npm test').op, 'exec')
  // Patterns are not files.
  assert.deepEqual(fromCommand('grep -rn "SecurityEndpoint.SUBJECT" src/main/App.java').paths, ['src/main/App.java'])
  assert.deepEqual(fromCommand("rg '^libs/system-security/src/main' -g '*.java' backend").paths, ['backend'])
  assert.deepEqual(fromCommand('grep -e foo.bar notes.md').paths, ['notes.md'])
  assert.deepEqual(fromCommand('git diff -- a.ts').paths, [])
  const bash = extract('Bash', { command: "sed -n 1,40p 'src/main.ts'", description: 'x' })
  assert.deepEqual(bash.paths, ['src/main.ts'])
  assert.equal(bash.op, 'read')
  assert.equal(extract('shell', { command: ['bash', '-lc', 'cat README.md'] }).paths[0], 'README.md')
})

test('normalizes and resolves paths', () => {
  assert.equal(normalizePath('/c/Users/x/a.ts', true), 'C:/Users/x/a.ts')
  assert.equal(normalizePath('/c/Users/x/a.ts'), '/c/Users/x/a.ts')
  assert.equal(normalizePath('c:\\Users\\x\\'), 'C:/Users/x')
  const roots = [
    { path: 'C:/repo', name: 'repo' },
    { path: 'C:/repo/packages/web', name: 'web' }
  ]
  assert.deepEqual(resolveRoot('C:/repo/packages/web/src/a.ts', roots, null), { root: 'C:/repo/packages/web', ws: 'web', rel: 'src/a.ts' })
  assert.deepEqual(resolveRoot('c:/REPO/x.md', roots, null), { root: 'C:/repo', ws: 'repo', rel: 'x.md' })
  assert.deepEqual(resolveRoot('src/b.ts', roots, roots[0]), { root: 'C:/repo', ws: 'repo', rel: 'src/b.ts' })
})

test('records tool calls, posts batches and keeps history', async () => {
  main.config.transcripts = false
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read', 'agent:read'],
    results: {
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'repo', path: 'C:\\repo', branch: 'main', hostId: 'local' }], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host, hooks: HOOKS })
  const before = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'w1',
    terminalId: 't1',
    tool: 'Edit',
    input: { file_path: 'C:\\repo\\src\\a.ts' },
    callId: 'c1'
  })
  assert.equal(before.kind, 'continue')
  await worker.hooks.fire('agent.tool.after', {
    agent: 'claude',
    workspaceId: 'w1',
    terminalId: 't1',
    tool: 'Edit',
    input: { file_path: 'C:\\repo\\src\\a.ts' },
    callId: 'c1',
    output: {}
  })
  await wait(400)
  const posted = worker.posts.find((p) => p.event === 'activity.batch')
  assert.ok(posted, 'a batch was posted')
  const { start, end } = posted!.payload as { start: any[]; end: any[] }
  assert.equal(start.length, 1)
  assert.equal(start[0].root, 'C:/repo')
  assert.equal(start[0].ws, 'repo')
  assert.deepEqual(start[0].files, ['src/a.ts'])
  assert.equal(start[0].op, 'edit')
  assert.deepEqual(
    end.map((e) => e.id),
    ['c1']
  )

  const hist = await worker.request('activity.history', {})
  assert.equal(hist.events.length, 1)
  assert.ok(typeof hist.events[0].end === 'number')
  await worker.request('activity.clear')
  assert.equal((await worker.request('activity.history', {})).events.length, 0)
  await worker.deactivate()
})

test('parses Claude Code and Codex transcript lines', () => {
  const ctx = { sessionId: 'file-id', agent: 'claude' as const }
  const use = JSON.stringify({
    type: 'assistant',
    timestamp: '2026-11-27T10:00:00.000Z',
    sessionId: 's1',
    cwd: 'C:\\repo',
    message: {
      content: [
        { type: 'text', text: 'hi' },
        { type: 'tool_use', id: 'toolu_1', name: 'Edit', input: { file_path: 'C:\\repo\\a.ts' } }
      ]
    }
  })
  const [start] = parseClaudeLine(use, ctx)
  assert.equal(start.phase, 'start')
  assert.equal(start.id, 'toolu_1')
  assert.equal(start.sessionId, 's1')
  assert.equal(start.cwd, 'C:\\repo')
  const res = JSON.stringify({
    type: 'user',
    timestamp: '2026-11-27T10:00:02.000Z',
    sessionId: 's1',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] }
  })
  const [end] = parseClaudeLine(res, ctx)
  assert.equal(end.phase, 'end')
  assert.equal(end.t - start.t, 2000)
  assert.deepEqual(parseClaudeLine('{"type":"user","message":{"content":"plain text"}}', ctx), [])
  // Request blobs repeat earlier calls without a cwd; they are not new calls.
  const blob = { type: 'api-request-blob', sessionId: 's1', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Edit', input: {} }] } }
  assert.deepEqual(parseClaudeLine(JSON.stringify(blob), ctx), [])

  const cctx = { sessionId: 'rollout', agent: 'codex' as const }
  parseCodexLine(JSON.stringify({ type: 'session_meta', payload: { id: 'c1', cwd: '/home/me/repo' } }), cctx)
  const [call] = parseCodexLine(
    JSON.stringify({
      type: 'response_item',
      timestamp: '2026-11-27T10:00:00Z',
      payload: { type: 'function_call', name: 'shell', arguments: '{"command":["bash","-lc","cat a.ts"]}', call_id: 'call_1' }
    }),
    cctx
  )
  assert.equal(call.sessionId, 'c1')
  assert.equal(call.cwd, '/home/me/repo')
  assert.deepEqual(call.input, { command: ['bash', '-lc', 'cat a.ts'] })
})

test('reads agent transcripts from disk', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-'))
  const project = path.join(tmp, 'projects', 'C--repo')
  fs.mkdirSync(project, { recursive: true })
  const now = Date.now()
  const iso = (ms: number) => new Date(ms).toISOString()
  const lines = [
    { type: 'user', timestamp: iso(now - 5000), sessionId: 'sess-1', cwd: '/work/repo', message: { content: 'please fix' } },
    {
      type: 'assistant',
      timestamp: iso(now - 4000),
      sessionId: 'sess-1',
      cwd: '/work/repo',
      message: { content: [{ type: 'tool_use', id: 'toolu_a', name: 'Read', input: { file_path: '/work/repo/src/a.ts' } }] }
    },
    { type: 'user', timestamp: iso(now - 3500), sessionId: 'sess-1', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a', content: '...' }] } },
    {
      type: 'assistant',
      timestamp: iso(now - 3000),
      sessionId: 'sess-1',
      cwd: '/work/repo',
      message: { content: [{ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'cat README.md' } }] }
    }
  ]
  fs.writeFileSync(path.join(project, 'sess-1.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  main.config.transcripts = true
  main.config.roots = { claude: [path.join(tmp, 'projects')], codex: path.join(tmp, 'codex') }
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read', 'agent:read', 'history:read'],
    results: {
      'workspace.list': {
        workspaces: [{ id: 'w9', kind: 'worktree', name: 'fix-bug', project: 'repo', path: '/work/repo', branch: 'fix', hostId: 'local' }],
        truncated: false
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'sess-1',
            agent: 'claude',
            title: 'Fix the bug',
            workspaceId: 'w9',
            hostId: 'local',
            branch: 'fix',
            createdAt: now,
            updatedAt: now,
            messageCount: 3,
            totalTokens: 10,
            running: true
          }
        ],
        truncated: false
      }
    }
  })
  const worker = await mountWorker(main, { host, hooks: HOOKS })
  const first = await worker.request('activity.history', {})
  assert.equal(first.events.length, 2)
  const [read, bash] = first.events
  assert.equal(read.sessionId, 'sess-1')
  assert.equal(read.ws, 'repo › fix-bug')
  assert.equal(read.workspaceId, 'w9')
  assert.deepEqual(read.files, ['src/a.ts'])
  assert.equal(read.end, now - 3500)
  assert.deepEqual(bash.files, ['README.md'])
  assert.equal(bash.end, undefined)
  assert.deepEqual(first.sessions['sess-1'], { title: 'Fix the bug', running: true, workspaceId: 'w9' }, worker.logs.join('; '))

  // A line appended later arrives through activity.since.
  fs.appendFileSync(
    path.join(project, 'sess-1.jsonl'),
    JSON.stringify({
      type: 'user',
      timestamp: iso(now - 1000),
      sessionId: 'sess-1',
      message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_b', content: '' }] }
    }) + '\n'
  )
  await wait(1000)
  const next = await worker.request('activity.since', { rev: first.rev })
  assert.deepEqual(
    next.events.map((e) => [e.id, e.end]),
    [['toolu_b', now - 1000]]
  )
  await worker.deactivate()
  main.config.roots = undefined
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('drops gitignored paths', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-git-'))
  const cp: any = await import('node:child_process')
  cp.execFileSync('git', ['init', '-q'], { cwd: repo })
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n*.log\n')
  const root = repo.split(path.sep).join('/')
  main.config.transcripts = false
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read', 'agent:read'],
    results: { 'workspace.list': { workspaces: [{ id: 'g1', kind: 'worktree', name: 'g', path: repo, branch: 'main', hostId: 'local' }], truncated: false } }
  })
  const worker = await mountWorker(main, { host, hooks: HOOKS })
  for (const [i, file] of ['dist/app.js', 'src/main.ts', 'debug.log', '.git/config'].entries()) {
    await worker.hooks.fire('agent.tool.before', {
      agent: 'claude',
      workspaceId: 'g1',
      terminalId: 't',
      tool: 'Read',
      input: { file_path: `${root}/${file}` },
      callId: `g${i}`
    })
  }
  await wait(1500)
  const { events } = await worker.request('activity.history', {})
  assert.deepEqual(
    events.map((e) => e.files),
    [[], ['src/main.ts'], [], []]
  )
  await worker.deactivate()
  fs.rmSync(repo, { recursive: true, force: true })
})

test('opens an agent: focuses its terminal, finds it by session, else shows the workspace', async () => {
  main.config.transcripts = false
  const ws = { workspaces: [{ id: 'w1', kind: 'worktree', name: 'repo', path: 'C:/repo', branch: 'main', hostId: 'local' }], truncated: false }
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read', 'agent:read', 'history:read', 'workspace:write'],
    results: {
      'workspace.list': ws,
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'chat-1',
            agent: 'claude',
            title: 'Chat',
            workspaceId: 'w1',
            hostId: 'local',
            branch: 'main',
            createdAt: 1,
            updatedAt: 2,
            messageCount: 3,
            totalTokens: 4,
            running: true
          }
        ],
        truncated: false
      },
      'agents.list': { agents: [{ terminalId: 't-9', title: 'claude', agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: 'term-session' }] },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true }
    }
  })
  const worker = await mountWorker(main, { host, hooks: HOOKS })
  // A terminal agent: straight to its pane.
  assert.deepEqual(await worker.request('agent.open', { terminalId: 't-1' }), { shown: 'terminal' })
  assert.deepEqual(host.callsOf('terminal.focus').at(-1), { terminalId: 't-1' })
  // Known only by session, but Orca lists a terminal running it.
  assert.deepEqual(await worker.request('agent.open', { sessionId: 'term-session' }), { shown: 'terminal' })
  assert.deepEqual(host.callsOf('terminal.focus').at(-1), { terminalId: 't-9' })
  // An Orca chat session: no terminal, so its workspace (from the session history) is shown.
  assert.deepEqual(await worker.request('agent.open', { sessionId: 'chat-1' }), { shown: 'workspace' })
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'w1' })
  await worker.deactivate()

  // Without workspace:write, the panel learns why.
  const denied = await mountWorker(main, {
    host: mockHost({ capabilities: ['storage:own', 'workspace:read', 'agent:read'], results: { 'workspace.list': ws } }),
    hooks: HOOKS
  })
  assert.deepEqual(await denied.request('agent.open', { terminalId: 't-1', workspaceId: 'w1' }), { shown: 'none', reason: 'capability_denied' })
  await denied.deactivate()
})

test('integrations add the cluster objects a command touched', async () => {
  main.config.transcripts = false
  main.config.gitignore = false
  main.config.env = {
    home: '/home/me',
    env: {},
    readText: async (p: string) =>
      p === '/home/me/.kube/config'
        ? 'contexts:\n- context:\n    namespace: shop\n  name: homelab\ncurrent-context: homelab\n'
        : p === 'C:/repo/k8s/app.yaml'
          ? 'kind: Deployment\nmetadata:\n  name: api\n'
          : null,
    list: async () => null
  }
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read', 'agent:read'],
    results: {
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'repo', path: 'C:\\repo', branch: 'main', hostId: 'local' }], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host, hooks: HOOKS })
  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'w1',
    terminalId: 't1',
    tool: 'Bash',
    input: { command: 'kubectl apply -f k8s/app.yaml && kubectl get pods' },
    callId: 'k1'
  })
  await wait(400)
  const [a] = (await worker.request('activity.history', {})).events
  // The manifest is named once, though both the shell parser and the integration found it.
  assert.deepEqual(a.files, ['k8s/app.yaml'])
  assert.deepEqual(a.ops, ['read'])
  assert.equal(a.op, 'edit')
  assert.deepEqual(a.resources, [
    { key: 'k8s:homelab/shop/Deployment/api', op: 'edit' },
    { key: 'k8s:homelab/shop/Pod', op: 'search' }
  ])
  assert.deepEqual(
    (await worker.request('integrations.list')).integrations.map((i) => i.scheme),
    ['k8s', 'orca']
  )
  main.config.env = undefined
  main.config.gitignore = true
  await worker.deactivate()
})

test('a removed worktree joins the project whose worktrees sit next to it', () => {
  const known = [
    { path: 'C:/Users/me/Documents/GitHub/homelab', name: 'homelab › main' },
    { path: 'C:/Users/me/orca/workspaces/homelab/phase2-metrics', name: 'homelab › phase2-metrics' },
    { path: 'C:/Users/me/orca/workspaces/homelab/crs-drift', name: 'homelab › crs-drift' },
    { path: 'C:/Users/me/orca/workspaces/TheExpansionist/feature-observability', name: 'TheExpansionist › feature-observability' },
    { path: 'C:/Users/me/orca/mcp-openproject', name: 'mcp-openproject › main' },
    { path: 'C:/Users/me/orca/TheExpansionist', name: 'TheExpansionist › master' }
  ]
  assert.deepEqual(guessWorkspace('C:/Users/me/orca/workspaces/homelab/grafana-dashboards', known), {
    path: 'C:/Users/me/orca/workspaces/homelab/grafana-dashboards',
    name: 'homelab › grafana-dashboards'
  })
  // From a subfolder too, and into a folder named after the project with one worktree in it.
  assert.equal(guessWorkspace('C:/Users/me/orca/workspaces/homelab/traefik-metrics/k8s/apps', known)?.name, 'homelab › traefik-metrics')
  assert.equal(guessWorkspace('C:/Users/me/orca/workspaces/TheExpansionist/old-branch', known)?.name, 'TheExpansionist › old-branch')
  // Next to several projects, or next to a project's only checkout: no guess.
  assert.equal(guessWorkspace('C:/Users/me/orca/scratch', known), null)
  assert.equal(guessWorkspace('C:/Users/me/Documents/GitHub/other-repo', known), null)
})

test('contexts of one cluster share its island', async () => {
  const { shortContext } = await import('./integrations/kubernetes/kubernetes')
  assert.equal(shortContext('milkyway-admin@milkyway'), 'milkyway')
  assert.equal(shortContext('milkyway'), 'milkyway')
  assert.equal(shortContext('arn:aws:eks:eu-west-1:123456789012:cluster/prod'), 'prod')
  assert.equal(shortContext('gke_project_zone_name'), 'gke_project_zone_name')
})

test('serves the options to the pop-out window, and only the declared ones', async () => {
  main.config.transcripts = false
  const host = mockHost({
    capabilities: ['storage:own', 'settings:own', 'workspace:read', 'agent:read'],
    settings: { kubernetes: true },
    results: { 'workspace.list': { workspaces: [], truncated: false } }
  })
  const worker = await mountWorker(main, { host, hooks: HOOKS })
  await worker.request('settings.write', { key: 'hiddenClusters', value: 'spark' })
  const { values } = await worker.request('settings.read')
  assert.equal(values.hiddenClusters, 'spark')
  assert.equal(values.kubernetes, true)
  await assert.rejects(worker.request('settings.write', { key: 'somethingElse', value: true }))
  await worker.deactivate()
})
