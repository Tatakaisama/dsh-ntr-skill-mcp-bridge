// Optional Windows smoke test using a local agy.exe. No model prompts or login.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import Tools from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import * as plugin from '../index.js'

assert.equal(process.platform, 'win32')
const profile = mkdtempSync(join(tmpdir(), 'dsh-agy-check-'))
const cwd = join(profile, 'test workspace')
const skills = join(cwd, '.agents', 'skills')
const folder = join(skills, 'pasted-folder')
const file = join(folder, 'SKILL.md')
const fixture = new URL('fixtures/SKILL.md', import.meta.url)
const ctx = new Context()
const bridges = []
const masks = []

try {
  for (const key of Object.keys(process.env)) {
    if (!/^(SystemRoot|PATH|TEMP|TMP|ComSpec|PATHEXT|WINDIR)$/i.test(key)) delete process.env[key]
  }
  Object.assign(process.env, { USERPROFILE: profile, LOCALAPPDATA: profile, APPDATA: profile, DSH_HOME: join(profile, '.dsh') })
  assert.equal(homedir(), profile)
  mkdirSync(folder, { recursive: true })
  copyFileSync(fixture, file)
  const manager = await import('@awoodwhale/dsh-skill-mcp-manager')
  const peers = await plugin.loadPeers()
  const agents = ['before', 'filtered', 'restored', 'resumed'].map(id => ({ session: { header: { id, cwd, agentPreset: 'acp' } } }))
  ctx.provide('agents', { list: () => agents })
  ctx.provide('skills', { registerProvider() {} })
  ctx.provide('acpSaveGate', {})
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder() { return 1 } })
  await ctx.plugin(Tools).await()
  ctx.get('tools').setRoot(new NativeToolRegistry())
  for (const agent of agents) agent.ctx = createScope(ctx, agent).ctx
  await ctx.plugin(manager).await()
  const m = ctx.get('skillMcpManager')
  assert.equal((await m.snapshot()).defaults.dshHome, process.env.DSH_HOME)
  const project = { scope: 'project', root: cwd, source: 'agents' }
  const saved = await m.saveSkill({ ...project, name: 'keep-skill', description: 'Control skill', content: 'Test.' })
  assert.equal(saved.error, undefined)
  await ctx.plugin(plugin).await()
  const sessions = {
    sessionsOf: id => bridges.flatMap(b => [...b.sessionList, ...b.releasedList]).filter(s => s.dshSessionId === id),
    sessionAt: id => sessions.sessionsOf(id)[0],
    lockedAgentFor: () => 'agy', lockChatAgent() {}, hasChoice: () => true,
  }
  const def = { id: 'agy', command: 'agy.exe', args: ['acp', '--disable-telemetry'], cwd, allowedCwdRoots: [cwd], mcpServers: [] }
  const registry = new peers.BridgeRegistryService({
    registry: sessions, disposeTurnStreamsOf() {},
    defOf: () => def,
    makeBridge(definition, ...args) {
      const bridge = new peers.AgentBridge(definition, { broadcast() {} }, 100, () => {})
      bridge.scope = args[5]
      bridges.push(bridge)
      return bridge
    },
  })
  async function launch(id, enabled, resume) {
    const toggled = await m.setTemp({ sessionId: id, [enabled ? 'onSkills' : 'offSkills']: ['pasted-skill'] })
    assert.equal(toggled.error, undefined)
    await ctx.serial('agent/turn-stopping', { agent: agents.find(a => a.session.header.id === id) })
    const bridge = registry.bridgeFor('agy', { kind: 'chat', dshSessionId: id })
    const update = bridge.handleSessionUpdate
    let raw
    bridge.handleSessionUpdate = function (params) {
      const commands = params.update.availableCommands
      if (commands) raw = commands.map(c => c.name).filter(n => ['pasted-skill', 'keep-skill'].includes(n)).sort()
      return update.call(this, params)
    }
    await bridge.ensureReady(cwd)
    assert.equal(bridge.def, def)
    const args = bridge.child.spawnargs
    const index = args.indexOf('--add-dir')
    assert.equal(index < 0, enabled)
    if (!enabled) {
      const mask = args[index + 1]
      masks.push(mask)
      assert.deepEqual(JSON.parse(readFileSync(join(mask, '.agents', 'skills.json'), 'utf8')), { exclude: ['pasted-folder'] })
    }
    let session
    if (resume) await bridge.conn.agent.request('session/load', { cwd, mcpServers: bridge.mcpServersForSession(), sessionId: resume })
    else session = await bridge.openSession(cwd, [], { dshSessionId: id })
    for (let i = 0; i < 100 && !raw?.includes('keep-skill'); i++) await delay(50)
    assert.deepEqual(raw, enabled ? ['keep-skill', 'pasted-skill'] : ['keep-skill'])
    console.log(id, 'raw ACP skills:', raw.join(', '))
    return { bridge, session }
  }
  const first = await launch('before', true)
  const filtered = await launch('filtered', false)
  const restored = await launch('restored', true)
  assert.equal(new Set(bridges.map(b => b.child.pid)).size, 3)
  assert.ok(first.session.availableCommands.some(c => c.name === 'pasted-skill'))
  assert.ok(!filtered.session.availableCommands.some(c => c.name === 'pasted-skill'))
  assert.ok(existsSync(masks[0]))
  const boot = new peers.SessionBootService({
    registry: sessions, bridgeRegistry: registry, persistAgents() {},
    choices: { syncConversationRoute() {}, applyChatChoice() {}, applyAgentDefaultMode() {} },
  })
  for (const enabled of [false, true]) {
    const oldProcess = first.bridge.child
    const result = await m.setTemp({ sessionId: 'before', [enabled ? 'onSkills' : 'offSkills']: ['pasted-skill'] })
    assert.equal(result.error, undefined)
    const resumed = await boot.getOrCreateDshSession('before', 'agy', cwd)
    assert.equal(resumed, first.session)
    assert.notEqual(first.bridge.child, oldProcess)
    const visible = name => resumed.availableCommands?.some(cmd => cmd.name === name)
    for (let i = 0; i < 100 && (!visible('keep-skill') || visible('pasted-skill') !== enabled); i++) await delay(50)
    assert.ok(visible('keep-skill'))
    assert.equal(visible('pasted-skill'), enabled)
    console.log('Same Agy conversation after session/load, pasted-skill enabled:', enabled)
  }
  await restored.bridge.shutdown()
  await launch('resumed', false, restored.session.acpSessionId)
  assert.notEqual(masks[0], masks[1])
  assert.deepEqual(readFileSync(file), readFileSync(fixture))
  assert.equal(existsSync(join(cwd, '.agents', 'skills.json')), false)
} finally {
  await Promise.all(bridges.map(b => b.shutdown()))
  await ctx.fiber.dispose()
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
}
assert.ok(masks.every(path => !existsSync(path)), 'temporary discovery roots should be removed')
