import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agyLaunch, claudeParams, codexLaunch, attachNative } from '../native.js'

const denied = [{ name: 'demo', path: 'C:\\project\\.agents\\skills\\folder\\SKILL.md' }]

test('Codex merges existing rules without changing the stored agent or unrelated config', () => {
  const old = { name: 'other', enabled: false }
  const source = { model: 'test', 'skills.config': [old], skills: { extra: true, config: [{ path: denied[0].path, enabled: true }] } }
  const def = { env: { CODEX_CONFIG: JSON.stringify(source), KEEP: 'yes' } }
  const { env } = codexLaunch(def, denied)
  assert.deepEqual(JSON.parse(env.CODEX_CONFIG), { model: 'test', skills: {
    extra: true, config: [old, ...source.skills.config, { path: denied[0].path, enabled: false }],
  } })
  assert.equal(env.KEEP, 'yes')
  assert.equal(def.env.CODEX_CONFIG, JSON.stringify(source))
  assert.equal(codexLaunch(def, []), def)
  assert.throws(() => codexLaunch({ env: { CODEX_CONFIG: 'invalid' } }, denied), /valid JSON/)
  assert.throws(() => codexLaunch({ env: { CODEX_CONFIG: '{"skills":{"config":1}}' } }, denied), /array/)
})

test('Claude keeps other ACP metadata, settings and existing overrides', () => {
  const settings = { skillOverrides: { demo: 'on', other: 'off' }, model: 'keep' }
  const params = { cwd: 'project', _meta: { keep: 1, claudeCode: { options: { resume: 'resume', settings } } } }
  const result = claudeParams(params, denied)
  assert.equal(result._meta.keep, 1)
  assert.equal(result._meta.claudeCode.options.resume, 'resume')
  assert.deepEqual(result._meta.claudeCode.options.settings, { ...settings, skillOverrides: { demo: 'off', other: 'off' } })
  assert.equal(settings.skillOverrides.demo, 'on')
  assert.equal(claudeParams(params, []), params)
  assert.throws(() => claudeParams({ _meta: { claudeCode: { options: { settings: 'path.json' } } } }, denied), /Claude settings/)
})

test('Agy bridge-only mode respects explicit flags and other programs', () => {
  const agy = { command: 'C:\\bin\\agy.exe', args: ['acp'] }
  assert.deepEqual(agyLaunch(agy).args, ['acp', '--include-default-customizations=false'])
  assert.deepEqual(agy.args, ['acp'])
  for (const def of [{ ...agy, args: ['acp', '--include-default-customizations=true'] },
    { ...agy, args: ['run'] }, { ...agy, command: 'not-agy' }]) assert.equal(agyLaunch(def), def)
})

test('native launch respects opt-outs, restores on failure, and skips stale startups', async t => {
  class AgentBridge {
    scope = { kind: 'chat', dshSessionId: 'test' }
    teardownEpoch = 0
    async spawnAndConnect() { this.launched = this.def; throw new Error('fixture') }
  }
  class SkillsService {}
  const config = {}
  const release = Promise.withResolvers()
  const ctx = { get: key => key === 'agents' ? { list: () => [] } : { listSkills: () => release.promise } }
  t.after(attachNative(ctx, { AgentBridge, SkillsService, skillFlavorOf: command => command,
    store: { projectRootOf: cwd => cwd } }, def => def.id !== 'excluded', config))
  const bridge = new AgentBridge()
  const def = { id: 'included', command: 'agy', args: ['acp'] }
  bridge.def = def
  await assert.rejects(bridge.spawnAndConnect(0), /fixture/)
  assert.equal(bridge.launched, def)
  config.agyBridgeOnly = true
  await assert.rejects(bridge.spawnAndConnect(0), /fixture/)
  assert.notEqual(bridge.launched, def)
  assert.equal(bridge.def, def)
  bridge.def = { ...def, id: 'excluded' }
  await assert.rejects(bridge.spawnAndConnect(0), /fixture/)
  assert.equal(bridge.launched, bridge.def)
  bridge.def = { id: 'included', command: 'codex', cwd: 'test' }
  bridge.launched = undefined
  const start = bridge.spawnAndConnect(0)
  bridge.teardownEpoch++
  release.resolve({ sources: [] })
  await start
  assert.equal(bridge.launched, undefined)
})
