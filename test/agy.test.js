import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { attachNative } from '../native.js'

const root = join(tmpdir(), 'test workspace')
const dir = join(root, '.agents', 'skills')
const skill = (folder, enabled = false) => ({ name: `name-${folder}`, valid: true, form: 'dir',
  modelInvocable: true, enabled, path: join(dir, folder, 'SKILL.md') })
const def = { id: 'agy', command: 'C:\\bin\\agy.exe', args: ['acp', '--add-dir', 'existing path', '--process-per-session'], cwd: root }
const read = path => JSON.parse(readFileSync(join(path, '.agents', 'skills.json'), 'utf8'))

function setup(t, config = {}) {
  class AgentBridge {
    def = def
    scope = { kind: 'chat', dshSessionId: 'one' }
    teardownEpoch = 0
    async spawnAndConnect() {
      this.launch = this.def
      if (this.fail) throw new Error('test startup failure')
      const { promise, resolve } = Promise.withResolvers()
      this.conn = { closed: promise, close: resolve }
    }
  }
  class SkillsService {}
  const source = { dir, skills: [] }
  const ctx = { get: key => key === 'agents' ? { list: () => [] } : { listSkills: () => ({ sources: [source] }) } }
  const detach = attachNative(ctx, { AgentBridge, SkillsService, skillFlavorOf: () => 'generic',
    store: { projectRootOf: cwd => cwd } }, d => d.skillsMcpEnabled !== false, config)
  t.after(detach)
  return { AgentBridge, source, detach }
}

test('Agy uses isolated folder excludes and keeps other workspace arguments', async t => {
  const { AgentBridge, source, detach } = setup(t)
  const a = new AgentBridge(), b = new AgentBridge()
  b.scope.dshSessionId = 'two'
  source.skills = [skill('red'), skill('red'), skill('blue', true), { ...skill('bad'), valid: false },
    { ...skill('hidden', true), modelInvocable: false }, { ...skill('flat'), form: 'file', path: join(dir, 'skill.md') }]
  await a.spawnAndConnect(0)
  const first = a.launch.args.at(-1)
  assert.deepEqual(a.launch.args, [...def.args, '--add-dir', first])
  assert.equal(a.def, def)
  assert.deepEqual(readdirSync(first), ['.agents'])
  assert.deepEqual(readdirSync(join(first, '.agents')), ['skills.json'])
  source.skills = [skill('blue')]
  await b.spawnAndConnect(0)
  const second = b.launch.args.at(-1)
  assert.notEqual(first, second)
  assert.deepEqual(read(first), { exclude: ['hidden', 'red'] })
  assert.deepEqual(read(second), { exclude: ['blue'] })
  a.conn.close()
  await a.conn.closed
  assert.equal(existsSync(first), false)
  assert.ok(existsSync(second))
  detach()
  assert.equal(existsSync(second), false)
})

test('Agy skips empty policies, excluded agents and non-chat scopes; cleans up failed launches', async t => {
  const { AgentBridge, source } = setup(t)
  const a = new AgentBridge()
  source.skills = [skill('blue', true)]
  await a.spawnAndConnect(0)
  assert.equal(a.launch, def)
  source.skills = [skill('red')]
  for (const kind of ['child', 'probe', 'agent']) {
    a.scope.kind = kind
    await a.spawnAndConnect(0)
    assert.equal(a.launch, def)
  }
  a.scope.kind = 'chat'
  a.def = { ...def, skillsMcpEnabled: false }
  await a.spawnAndConnect(0)
  assert.equal(a.launch, a.def)
  a.def = def
  a.fail = true
  await assert.rejects(a.spawnAndConnect(0), /test startup failure/)
  assert.equal(a.def, def)
  assert.equal(a.launch.args.at(-2), '--add-dir')
  assert.equal(existsSync(a.launch.args.at(-1)), false)
})

test('Agy legacy flag does not bypass per-skill filtering', async t => {
  const { AgentBridge, source } = setup(t, { agyBridgeOnly: true })
  const a = new AgentBridge()
  source.skills = [skill('red')]
  await a.spawnAndConnect(0)
  assert.ok(a.launch.args.includes('--include-default-customizations=false'))
  assert.deepEqual(read(a.launch.args.at(-1)), { exclude: ['red'] })
})
