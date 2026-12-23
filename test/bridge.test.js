import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import Tools from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import * as plugin from '../index.js'

test('real manager, DSH ToolRuntime, NTR registry and ACP launch → stdio → echo', { timeout: 25000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-test-'))
  process.env.DSH_HOME = join(dir, '.dsh')
  process.env.USERPROFILE = dir
  assert.equal(homedir(), dir, 'This integration fixture requires an isolated Windows user profile')
  const manager = await import('@awoodwhale/dsh-skill-mcp-manager')
  const peers = await plugin.loadPeers()
  const ctx = new Context()
  const agents = ['a', 'b'].map(id => ({ session: { header: { id, cwd: dir } } }))
  agents[0].session.header.agentPreset = 'acp'
  agents[1].session.header.agentPreset = 'standard'
  const clients = []
  const fixtures = []
  t.after(async () => {
    await Promise.all(fixtures.map(bridge => bridge.shutdown()))
    for (const c of clients) await c.close()
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  ctx.provide('agents', { list: () => agents })
  ctx.provide('skills', { registerProvider() {} })
  ctx.provide('acpSaveGate', {})
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder() { return 1 } })
  await ctx.plugin(Tools).await()
  ctx.get('tools').setRoot(new NativeToolRegistry())
  for (const a of agents) a.ctx = createScope(ctx, a).ctx
  await ctx.plugin(manager).await()
  const m = ctx.get('skillMcpManager')
  assert.ok(m)
  assert.equal((await m.snapshot()).defaults.dshHome, process.env.DSH_HOME)
  const saved = await m.saveServers({ scope: 'session', sessionId: 'a', mcpServers: [{
    name: 'example', transport: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('echo.js', import.meta.url))], env: { MARKER: 'never-pass-through' },
  }] })
  assert.equal(saved.error, undefined)
  const tool = 'mcp__example__echo'
  for (let n = 0; n < 100 && !ctx.get('tools').get(tool, agents[0]); n++) await delay(50)
  assert.ok(ctx.get('tools').get(tool, agents[0]), JSON.stringify(await m.mcpStatus()))
  const addSkill = async (scope, content, modelInvocable = true) => {
    const root = scope === 'global' ? process.env.DSH_HOME : join(dir, '.dsh-project')
    mkdirSync(join(root, 'skills'), { recursive: true })
    const target = { scope, root: dir, source: 'dsh' }
    await m.saveSource({ ...target, dir: join(root, 'skills'), enabled: true })
    const result = await m.saveSkill({ ...target, name: 'sample', description: 'test', content, modelInvocable })
    assert.equal(result.error, undefined)
  }
  await addSkill('global', 'GLOBAL')
  await addSkill('project', 'PROJECT')
  const original = peers.AgentBridge.prototype.mcpServersForSession
  const originalMenu = peers.SkillsService.prototype.agentSkills
  const originalSpawn = peers.AgentBridge.prototype.spawnAndConnect
  const originalAcquire = peers.SessionBootService.prototype.getOrCreateDshSession
  const fiber = ctx.plugin(plugin)
  await fiber.await()
  assert.notEqual(peers.AgentBridge.prototype.mcpServersForSession, original)
  const def = { id: 'codex', command: 'npx', cwd: dir, allowedCwdRoots: [dir], mcpServers: [{ name: 'private', transport: 'stdio', command: 'local' }] }
  const registry = new peers.BridgeRegistryService({
    defOf: () => def,
    makeBridge(definition, ...args) {
      const b = new peers.AgentBridge(definition, { broadcast() {} }, 100, () => {})
      b.scope = args[5]
      return b
    },
  })
  const chat = id => registry.bridgeFor(def.id, { kind: 'chat', dshSessionId: id })
  const a = chat('a'), b = chat('b')
  assert.equal(a, chat('a'))
  assert.notEqual(a, b)
  assert.equal(a.def, def)
  assert.equal(def.allowChatDelegate, undefined)
  assert.equal(registry.bridgeFor(def.id, { kind: 'probe' }).mcpServersForSession().length, 1)
  assert.equal(registry.bridgeFor(def.id, { kind: 'child', dshSessionId: 'a' }).mcpServersForSession().length, 1)
  async function launch(bridge) {
    const client = new Client({ name: 'test-agent', version: '1' })
    clients.push(client)
    const dshSessionId = bridge.scope.dshSessionId
    bridge.conn = { agent: { async request(_method, { mcpServers }) {
      assert.deepEqual(mcpServers.map(s => s.name), ['private', 'dsh-managed'])
      assert.ok(!JSON.stringify(mcpServers).includes('never-pass-through'))
      const { command, args, env } = mcpServers[1]
      await client.connect(new StdioClientTransport({ command, args, env: Object.fromEntries(env.map(e => [e.name, e.value])) }))
      return { sessionId: 'acp-' + dshSessionId }
    } } }
    const session = await bridge.openSession(dir, [], { dshSessionId })
    bridge.pendingPrompts.set(session.sessionId, 1)
    return client
  }
  const ca = await launch(a), cb = await launch(b)
  const call = (client, name, args = {}) => client.callTool({ name, arguments: args })
  const read = client => call(client, 'skills_read', { name: 'sample' })
  assert.deepEqual((await ca.listTools()).tools.map(x => x.name), ['skills_list', 'skills_read', tool])
  assert.equal((await cb.listTools()).tools.some(x => x.name === tool), false)
  assert.equal((await call(cb, tool)).isError, true)
  assert.equal((await call(ca, tool, { value: 'ok' })).content[0].text, 'heard:ok')
  const restore = ctx.get('tools').guard(exec => exec.name === tool ? 'guard-test' : undefined)
  const denied = await call(ca, tool, { value: 'no' })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /guard-test/)
  restore()
  assert.equal((await call(ca, 'shell')).isError, true)
  assert.equal((await call(ca, 'skills_read', { name: '../outside' })).isError, true)
  assert.match((await call(ca, 'skills_list')).content[0].text, /sample/)
  assert.match((await read(ca)).content[0].text, /PROJECT/)
  let changes = 0
  ca.setNotificationHandler(ToolListChangedNotificationSchema, () => { changes++ })
  await m.setTemp({ sessionId: 'a', offSkills: ['sample'], offServers: ['example'] })
  assert.equal((await read(ca)).isError, true)
  assert.equal((await call(ca, tool)).isError, true)
  assert.match((await read(cb)).content[0].text, /PROJECT/)
  for (let n = 0; n < 50 && !changes; n++) await delay(20)
  assert.ok(changes > 0)
  assert.equal((await ca.listTools()).tools.some(x => x.name === tool), false)
  const state = async sessionId => (await m.composerState({ sessionId })).temp
  const off = { offSkills: ['sample'], offServers: ['example'], onSkills: [], onServers: [] }
  const on = { offSkills: [], offServers: [], onSkills: ['sample'], onServers: ['example'] }
  const empty = { offSkills: [], offServers: [], onSkills: [], onServers: [] }
  let observed = 0
  const stopObserving = ctx.on('agent/turn-stopping', () => { observed++ })
  for (let turn = 0; turn < 3; turn++) {
    await ctx.serial(agents[0], 'agent/turn-stopping', { agent: agents[0] })
    assert.deepEqual(await state('a'), off)
    assert.equal((await read(ca)).isError, true)
    assert.equal((await call(ca, tool)).isError, true)
    assert.doesNotMatch((await call(ca, 'skills_list')).content[0].text, /sample/)
  }
  assert.equal(observed, 3)
  stopObserving()
  await m.setTemp({ sessionId: 'b', ...off })
  ctx.emit('agent/turn-stopping', { agent: agents[1] })
  assert.deepEqual(await state('b'), empty)
  assert.deepEqual(await state('a'), off)
  agents[1].session.events = [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }]
  await m.setTemp({ sessionId: 'b', ...off })
  ctx.emit(agents[1], 'agent/turn-stopping')
  assert.deepEqual(await state('b'), off)
  agents[1].session.header.origin = 'subagent'
  ctx.emit(agents[1], 'agent/turn-stopping')
  assert.deepEqual(await state('b'), empty)
  delete agents[1].session.header.origin
  await m.setTemp({ sessionId: 'b', ...off })
  agents[1].session.events.push({ type: 'agent-preset/selected', data: { agentPreset: 'standard' } })
  ctx.emit(agents[1], 'agent/turn-stopping')
  assert.deepEqual(await state('b'), empty)
  await m.setTemp({ sessionId: 'a', ...on })
  ctx.emit('agent/turn-stopping', { agent: agents[0] })
  assert.deepEqual(await state('a'), on)
  for (let n = 0; n < 100 && !ctx.get('tools').get(tool, agents[0]); n++) await delay(50)
  assert.match((await read(ca)).content[0].text, /PROJECT/)
  assert.equal((await call(ca, tool, { value: 'back' })).content[0].text, 'heard:back')
  await m.setTemp({ sessionId: 'a', ...empty })
  ctx.emit('agent/turn-stopping', { agent: agents[0] })
  assert.deepEqual(await state('a'), empty)
  def.sharedMcpEnabled = false
  assert.equal((await call(ca, tool)).isError, true)
  def.skillsMcpEnabled = false
  assert.deepEqual((await ca.listTools()).tools, [])
  delete def.sharedMcpEnabled
  delete def.skillsMcpEnabled
  await addSkill('project', 'HIDDEN', false)
  assert.equal((await read(cb)).isError, true)

  const folder = join(dir, '.agents', 'skills', 'pasted-folder')
  const manifest = join(folder, 'SKILL.md')
  mkdirSync(folder, { recursive: true })
  copyFileSync(new URL('fixtures/SKILL.md', import.meta.url), manifest)
  const target = { scope: 'project', root: dir, source: 'agents', names: ['pasted-skill'] }
  const toggle = async enabled => assert.equal((await m.toggleSkills({ ...target, enabled })).error, undefined)
  const service = new peers.SkillsService({ defOf: () => ({ id: 'agy', command: 'agy', args: ['acp'] }), workspaceRoot: () => dir })
  const menu = async id => (await service.agentSkills(id, 'agy')).skills.map(row => row.name)
  const codexFolder = join(dir, '.codex', 'skills', 'another-folder')
  mkdirSync(codexFolder, { recursive: true })
  copyFileSync(new URL('fixtures/SKILL.md', import.meta.url), join(codexFolder, 'SKILL.md'))
  const codexMenu = new peers.SkillsService({ defOf: () => ({ id: 'codex', command: 'codex', args: [] }), workspaceRoot: () => dir })
  const codexNames = async () => (await codexMenu.agentSkills('a', 'codex')).skills.map(row => row.name)
  assert.ok((await codexNames()).includes('pasted-skill'))
  assert.ok((await menu('a')).includes('pasted-skill'))
  await m.setTemp({ sessionId: 'a', offSkills: ['pasted-skill', 'sample'] })
  ctx.emit('agent/turn-stopping', { agent: agents[0] })
  assert.equal((await menu('a')).includes('pasted-skill'), false)
  assert.equal((await codexNames()).includes('pasted-skill'), false)
  assert.ok((await menu('b')).includes('pasted-skill'))
  await m.setTemp({ sessionId: 'a', onSkills: ['pasted-skill'] })
  ctx.emit('agent/turn-stopping', { agent: agents[0] })
  assert.ok((await menu('a')).includes('pasted-skill'))
  assert.ok((await codexNames()).includes('pasted-skill'))
  await m.setTemp({ sessionId: 'a', ...empty })
  await toggle(false)
  assert.equal((await menu('a')).includes('pasted-skill'), false)
  assert.doesNotMatch((await call(ca, 'skills_list')).content[0].text, /pasted-skill/)
  await m.setTemp({ sessionId: 'b', onSkills: ['pasted-skill'] })
  assert.ok((await menu('b')).includes('pasted-skill'))
  assert.equal((await menu('a')).includes('pasted-skill'), false)
  assert.match((await call(cb, 'skills_list')).content[0].text, /pasted-skill/)
  await m.setTemp({ sessionId: 'b', onSkills: [] })

  const fixture = async (program, scope = 'chat') => {
    const definition = { id: program, command: process.execPath, cwd: dir, allowedCwdRoots: [dir],
      args: [fileURLToPath(new URL(`fixtures/${program}`, import.meta.url))], env: { CODEX_CONFIG: '{}' } }
    const bridge = new peers.AgentBridge(definition, { broadcast() {} }, 100, () => {})
    bridge.scope = { kind: scope, dshSessionId: 'a' }
    fixtures.push(bridge)
    await bridge.ensureReady(dir)
    assert.equal(bridge.def, definition)
    assert.equal(definition.env.CODEX_CONFIG, '{}')
    return bridge
  }
  const inspect = async (bridge, method = 'session/new') => (await bridge.conn.agent.request(method, {
    cwd: dir, mcpServers: [], ...(method === 'session/load' ? { sessionId: 'fixture' } : {}),
  }))._meta
  const codex = await fixture('codex-acp')
  assert.deepEqual((await inspect(codex)).rules, [{ path: manifest, enabled: false }])
  const opened = await codex.openSession(dir, [], { dshSessionId: 'a' })
  const commands = ['$pasted-skill', '$other', 'pasted-skill', 'plan'].map(name => ({ name }))
  codex.handleSessionUpdate({ sessionId: opened.acpSessionId, update: {
    sessionUpdate: 'available_commands_update', availableCommands: commands,
  } })
  assert.deepEqual(opened.availableCommands, commands.slice(1))
  assert.equal(commands.length, 4)
  assert.equal((await inspect(await fixture('codex-acp', 'child'))).rules, undefined)
  const claude = await fixture('claude-agent-acp')
  for (const method of ['session/new', 'session/load']) {
    assert.deepEqual((await inspect(claude, method)).settings, { skillOverrides: { 'pasted-skill': 'off' } })
  }
  await toggle(true)
  assert.equal((await inspect(claude)).settings, undefined)
  assert.equal((await inspect(await fixture('codex-acp'))).rules, undefined)
  assert.ok((await menu('a')).includes('pasted-skill'))

  // Use NTR's real menu release and turn acquisition paths, including the
  // parked session record, process replacement and session/load handshake.
  const sessions = {
    sessionAt: () => opened, sessionsOf: () => [opened], lockedAgentFor: () => opened.agentId,
    lockChatAgent() {}, hasChoice: () => true,
  }
  const holder = new peers.BridgeRegistryService({
    registry: sessions, defOf: () => codex.def, makeBridge: () => codex, disposeTurnStreamsOf() {},
  })
  holder.bridgeFor(opened.agentId, codex.scope)
  const boot = new peers.SessionBootService({
    registry: sessions, bridgeRegistry: holder, persistAgents() {},
    choices: { syncConversationRoute() {}, applyChatChoice() {}, applyAgentDefaultMode() {} },
  })
  const acquire = () => boot.getOrCreateDshSession('a', opened.agentId, dir)
  const first = codex.conn
  await m.setTemp({ sessionId: 'a', onSkills: ['pasted-skill'] })
  assert.equal(await acquire(), opened)
  assert.notEqual(codex.conn, first)
  assert.equal((await inspect(codex)).rules, undefined)
  const second = codex.conn
  await m.setTemp({ sessionId: 'a', offSkills: ['pasted-skill'] })
  assert.deepEqual((await inspect(claude, 'session/load')).settings.skillOverrides, { 'pasted-skill': 'off' })
  assert.equal((await menu('b')).includes('pasted-skill'), true)
  codex.pendingPrompts.set(opened.sessionId, 1)
  await assert.rejects(acquire(), /正忙/)
  codex.pendingPrompts.clear()
  assert.equal(codex.conn, second)
  const caps = codex.initResult.agentCapabilities
  caps.loadSession = false
  await assert.rejects(acquire(), /session\/load/)
  assert.equal(codex.conn, second)
  caps.loadSession = true
  assert.equal(await acquire(), opened)
  assert.notEqual(codex.conn, second)
  const filtered = codex.conn
  const rules = (await inspect(codex)).rules
  assert.deepEqual(rules.map(rule => rule.path).sort(), [manifest, join(codexFolder, 'SKILL.md')].sort())
  ctx.emit('agent/turn-stopping', { agent: agents[0] })
  assert.equal(await acquire(), opened)
  assert.equal(codex.conn, filtered)
  await m.setTemp({ sessionId: 'a', ...empty })
  assert.equal(await acquire(), opened)
  assert.equal((await inspect(codex)).rules, undefined)
  await toggle(false)
  b.pendingPrompts.clear()
  assert.equal((await call(cb, 'skills_list')).isError, true)
  await fiber.dispose()
  assert.equal(peers.SessionBootService.prototype.getOrCreateDshSession, originalAcquire)
  assert.equal((await m.composerState({ sessionId: 'a' })).ntrSessionChoices, undefined)
  await m.setTemp({ sessionId: 'a', offSkills: ['sample'] })
  ctx.emit('agent/turn-stopping', { agent: agents[0] })
  assert.deepEqual(await state('a'), empty)
  assert.equal((await inspect(claude)).settings, undefined)
  assert.equal(peers.SkillsService.prototype.agentSkills, originalMenu)
  assert.equal(peers.AgentBridge.prototype.spawnAndConnect, originalSpawn)
  assert.equal(peers.AgentBridge.prototype.mcpServersForSession, original)
})
