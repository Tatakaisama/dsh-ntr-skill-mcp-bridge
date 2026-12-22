import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startBroker, serverName } from './broker.js'
import { catalog } from './catalog.js'
import { attachNative } from './native.js'

export const name = 'dsh-ntr-skill-mcp-bridge'
export const inject = ['agents', 'tools', 'skillMcpManager', 'acpSaveGate']

// Resolve the actual packages in the host profile, never install another copy
// of NTR: a second copy would have different class identities and no effect.
export async function loadPeers(base = import.meta.url) {
  const local = createRequire(base)
  const ntr = local.resolve('dsh-ntr/package.json')
  const manager = local.resolve('@awoodwhale/dsh-skill-mcp-manager/package.json')
  if (local(manager).version !== '0.2.0') {
    throw new Error('Expected @awoodwhale/dsh-skill-mcp-manager 0.2.0. Bridge not attached.')
  }
  const load = (pkg, file) => import(pathToFileURL(join(dirname(pkg), 'lib', file)).href)
  const { AgentBridge } = await load(ntr, 'bridge/agent-bridge.js')
  const { BridgeRegistryService } = await load(ntr, 'bridge/bridge-registry-service.js')
  const { shouldIsolateScope } = await load(ntr, 'bridge/identity.js')
  const { SkillsService } = await load(ntr, 'bridge/skills-service.js')
  const { skillFlavorOf } = await load(ntr, 'impl/skills.js')
  const { sessionAgentPreset } = await load(ntr, 'impl/session-log.js')
  const store = await load(manager, 'store.js')
  const required = {
    bridgeFor: BridgeRegistryService?.prototype?.bridgeFor,
    mcpServersForSession: AgentBridge?.prototype?.mcpServersForSession,
    spawnAndConnect: AgentBridge?.prototype?.spawnAndConnect,
    handleSessionUpdate: AgentBridge?.prototype?.handleSessionUpdate,
    agentSkills: SkillsService?.prototype?.agentSkills,
    shouldIsolateScope, skillFlavorOf, sessionAgentPreset,
  }
  for (const [key, value] of Object.entries(required)) {
    if (typeof value !== 'function') throw new Error(`Incompatible dsh-ntr: missing ${key}(). Bridge not attached.`)
  }
  return { AgentBridge, BridgeRegistryService, shouldIsolateScope, SkillsService, skillFlavorOf, sessionAgentPreset, store }
}

// Manager 0.2.0 already stores all four composer lists by DSH session ID.
// Skip just its reset callback, avoiding a clear/reapply window that would
// remount MCP servers or overwrite a concurrent manual change.
function keepComposerChoices(ctx, sessionAgentPreset) {
  const manager = ctx.reflect._getImpl?.('skillMcpManager')
  const owner = manager?.ctx.fiber
  const runtime = manager?.value.runtime
  const hooks = ctx.events._hooks?.['agent/turn-stopping'] ?? []
  const resets = hooks.filter(hook => owner && hook.ctx.fiber === owner && !hook.removed)
  if (resets.length !== 1 || typeof resets[0].callback !== 'function' || typeof runtime?.composerState !== 'function') {
    throw new Error('Cannot identify the skill-mcp-manager turn reset listener. Bridge not attached.')
  }
  const [hook] = resets
  const original = hook.callback
  const read = runtime.composerState
  function isNtrChat(session) {
    return !!session?.header?.id && session.header.origin !== 'subagent' && sessionAgentPreset(session) === 'acp'
  }
  function reset(...args) {
    const session = (args[0]?.agent ?? this)?.session
    if (isNtrChat(session)) return
    return original.apply(this, args)
  }
  function composerState(input) {
    const state = read.call(this, input)
    const agent = ctx.get('agents').list().find(a => a.session?.header?.id === state.sessionId)
    return isNtrChat(agent?.session) ? { ...state, ntrSessionChoices: true } : state
  }
  runtime.composerState = composerState
  hook.callback = reset
  return () => {
    if (hook.callback === reset) hook.callback = original
    if (runtime.composerState === composerState) runtime.composerState = read
  }
}

const installed = Symbol.for('dsh-ntr-skill-mcp-bridge.owner')

export function attach(ctx, peers, broker, config = {}) {
  const { AgentBridge, BridgeRegistryService, shouldIsolateScope, store } = peers
  const registry = BridgeRegistryService.prototype
  const bridge = AgentBridge.prototype
  const originalRoute = registry.bridgeFor
  const originalServers = bridge.mcpServersForSession
  if (bridge[installed] || typeof originalRoute !== 'function' || typeof originalServers !== 'function') {
    throw new Error('NTR already bridged or incompatible')
  }
  const enabled = def => def && (config.agents === undefined || config.agents.includes(def.id))
  const accessFor = def => ({
    skills: config.skills !== false && def.skillsMcpEnabled !== false,
    mcp: config.mcp !== false && def.sharedMcpEnabled !== false,
  })
  let disposed = false

  function route(id, scope) {
    const def = this.host.defOf(id)
    if (disposed || scope.kind !== 'chat' || !scope.dshSessionId || !enabled(def) || shouldIsolateScope(def, scope)) {
      return originalRoute.call(this, id, scope)
    }
    const { skills, mcp } = accessFor(def)
    if (!skills && !mcp) return originalRoute.call(this, id, scope)
    // NTR may multiplex chats. Only the registry's key selection
    // needs an isolated scope. Never enable delegation on the constructed bridge
    // or mutate the real definition, registry or saved agent configuration.
    const view = Object.create(this)
    view.host = Object.create(this.host)
    view.host.defOf = () => ({ ...def, allowChatDelegate: true })
    view.host.makeBridge = (_routingDef, ...args) => this.host.makeBridge(def, ...args)
    try {
      return originalRoute.call(view, id, scope)
    } finally {
      // The registry's callbacks retain their receiver after creation.
      view.host = this.host
    }
  }

  function servers(...args) {
    const base = originalServers.apply(this, args)
    const id = this.scope?.dshSessionId
    if (disposed || this.scope?.kind !== 'chat' || !id || !enabled(this.def) || base.some(s => s.name === serverName)) return base
    const owner = this
    const access = {
      get skills() { return accessFor(owner.def).skills },
      get mcp() { return accessFor(owner.def).mcp },
      active: () => !disposed && owner.sessionList.some(s => s.dshSessionId === id && owner.pendingPrompts.has(s.sessionId)),
    }
    if (!access.skills && !access.mcp) return base
    return [...base, broker.issue(this, catalog(ctx, id, store, access))]
  }

  const detachNative = config.nativeSkills !== false && config.skills !== false
    ? attachNative(ctx, peers, def => enabled(def) && accessFor(def).skills, config) : undefined
  bridge[installed] = true
  bridge.mcpServersForSession = servers
  registry.bridgeFor = route
  return () => {
    disposed = true
    detachNative?.()
    if (bridge.mcpServersForSession === servers) bridge.mcpServersForSession = originalServers
    if (registry.bridgeFor === route) registry.bridgeFor = originalRoute
    delete bridge[installed]
  }
}

export async function apply(ctx, config = {}) {
  if (config.agents !== undefined && (!Array.isArray(config.agents) || config.agents.some(id => typeof id !== 'string'))) {
    throw new TypeError('agents must be a list of NTR agent IDs')
  }
  for (const key of ['skills', 'mcp', 'nativeSkills', 'agyBridgeOnly']) {
    if (config[key] !== undefined && typeof config[key] !== 'boolean') throw new TypeError(`${key} must be boolean`)
  }
  const peers = await loadPeers()
  const broker = await startBroker()
  let timer, detach, restoreComposer
  try {
    restoreComposer = keepComposerChoices(ctx, peers.sessionAgentPreset)
    detach = attach(ctx, peers, broker, config)
    const changed = () => {
      clearTimeout(timer)
      timer = setTimeout(() => broker.changed(), 100).unref()
    }
    ctx.on('tools/change', changed)
    ctx.on('plugin-manager/changed', event => {
      if (event?.reason?.startsWith('skill-mcp-manager/')) changed()
    })
    ctx.effect(() => () => {
      clearTimeout(timer)
      restoreComposer()
      detach()
      broker.close()
    })
  } catch (error) {
    restoreComposer?.()
    detach?.()
    broker.close()
    throw error
  }
}
