import { assert, test } from 'orca/testing'
import { findResources, type Env } from '../index'
import { cleanName } from './orca'

const env: Env = {
  home: '/home/me',
  env: {},
  readText: async (p) => (p === '/work/my-plugin/orca-plugin.json' ? '{ "manifestVersion": 2, "id": "agent-visualization" }' : null),
  list: async () => null
}
const keys = async (command: string) =>
  (await findResources({ tool: 'Bash', input: { command }, command, cwd: '/work/my-plugin' }, env)).resources.map((r) => `${r.op} ${r.key}`)

test('names Orca things by what the CLI calls them', () => {
  assert.equal(cleanName('path:C:/Users/me/orca/worktrees/fix-login'), 'fix-login')
  assert.equal(cleanName('orca_session_id:bce615f6-d244-4978-b4c3-6e6dcbd6acc1'), 'bce615f6')
  assert.equal(cleanName('https://github.com/DaNussi/repo/pulls'), 'github.com')
  assert.equal(cleanName('term_7'), 'term_7')
})

test('worktrees, terminals and agents', async () => {
  assert.deepEqual(await keys('orca worktree create --name fix-login --repo homelab'), ['write orca:Orca/worktrees/fix-login'])
  assert.deepEqual(await keys('orca worktree rm --worktree path:C:/Users/me/orca/worktrees/fix-login --force'), ['delete orca:Orca/worktrees/fix-login'])
  assert.deepEqual(await keys('orca worktree list --json'), ['search orca:Orca/worktrees'])
  assert.deepEqual(await keys('orca terminal send --terminal term_7 --text "npm test"'), ['edit orca:Orca/terminals/term_7'])
  assert.deepEqual(await keys('orca terminal read --terminal term_7 2>&1 | tail -20'), ['read orca:Orca/terminals/term_7'])
  assert.deepEqual(await keys('orca agent launch --agent codex --worktree fix-login'), ['write orca:Orca/agents/codex'])
})

test('messages between agents, tasks and workers', async () => {
  assert.deepEqual(await keys('orca orchestration send --to orca_session_id:bce615f6-d244-4978-b4c3-6e6dcbd6acc1 --subject "Done" --body "…"'), [
    'write orca:Orca/agents/bce615f6'
  ])
  assert.deepEqual(await keys('orca orchestration reply --id msg_fec99cf5b695 --from orca_session_id:a1e81029'), ['write orca:Orca/messages/msg_fec99cf5b695'])
  assert.deepEqual(await keys('orca orchestration check --json'), ['search orca:Orca/messages'])
  assert.deepEqual(await keys('orca orchestration task-create --title "Fix the tests"'), ['write orca:Orca/tasks/Fix the tests'])
})

test('plugins by id, or by the folder that holds one', async () => {
  assert.deepEqual(await keys('orca plugin dev reload . >/dev/null 2>&1'), ['edit orca:Orca/plugins/agent-visualization'])
  assert.deepEqual(await keys('orca plugin shot local.agent-visualization --panel swarm --out shot.png'), ['read orca:Orca/plugins/agent-visualization'])
  assert.deepEqual(await keys('orca plugin install openproject --approve'), ['write orca:Orca/plugins/openproject'])
  assert.deepEqual(await keys('orca plugin list'), ['search orca:Orca/plugins'])
  const found = await findResources({ tool: 'Bash', input: {}, command: 'orca plugin validate .', cwd: '/work/my-plugin' }, env)
  assert.deepEqual(found.files, [{ key: '/work/my-plugin/orca-plugin.json', op: 'read' }])
})

test('the browser, apps, automations and files Orca opens', async () => {
  assert.deepEqual(await keys('orca goto --url https://example.com/docs'), ['edit orca:Orca/browser/example.com'])
  assert.deepEqual(await keys('orca screenshot --format png'), ['read orca:Orca/browser/active tab'])
  assert.deepEqual(await keys('orca computer click --app Finder --element @e3'), ['edit orca:Orca/apps/Finder'])
  assert.deepEqual(await keys('orca automations run nightly-review'), ['edit orca:Orca/automations/nightly-review'])
  const opened = await findResources({ tool: 'Bash', input: {}, command: 'orca file open src/a.ts', cwd: '/work/my-plugin' }, env)
  assert.deepEqual(opened.files, [{ key: '/work/my-plugin/src/a.ts', op: 'read' }])
})

test('help, other tools and unknown commands touch nothing', async () => {
  assert.deepEqual(await keys('orca plugin install --help 2>&1'), [])
  assert.deepEqual(await keys('orca --help'), [])
  assert.deepEqual(await keys('orca status'), [])
  assert.deepEqual(await keys('echo orca is great'), [])
  assert.deepEqual(await keys('npm run orca'), [])
})
