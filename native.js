import { join, relative } from 'node:path'
import { agyOverlay, isAgy } from './agy.js'

// Project .agents defaults remain authoritative unless this chat selected
// an exception. Other native sources are opt-in by name: the manager disables
// entire CLI-specific sources by default, even when the CLI uses them.
export async function deniedSkills(ctx, store, sessionId, fallback, temp, flavor) {
  const sessions = ctx.get('agents').list().map(agent => agent.session?.header ?? agent.session ?? agent)
  const session = sessions.find(row => row.id === sessionId)
  const cwd = session?.cwd || fallback
  if (!cwd) return []
  const root = store.projectRootOf(cwd)
  const manager = ctx.get('skillMcpManager')
  const { sources } = await manager.listSkills({ scope: 'project', root })
  if (!sources) throw new Error('dsh-managed: cannot read project skill switches')
  const off = new Set(temp?.offSkills)
  const on = new Set(temp?.onSkills)
  const denied = new Map()
  const project = sources.find(row => relative(join(root, '.agents', 'skills'), row.dir) === '')
  for (const item of project?.skills ?? []) {
    if (!item.valid) continue
    if (!item.modelInvocable || off.has(item.name) || (!item.enabled && !on.has(item.name))) {
      denied.set(item.path, item)
    }
  }
  if (flavor && off.size) {
    const global = await manager.listSkills({ scope: 'global' })
    if (!global.sources) throw new Error('dsh-managed: cannot read global skill switches')
    for (const source of [...sources, ...global.sources]) {
      if (source.id !== 'agents' && source.id !== flavor) continue
      for (const item of source.skills) {
        if (item.valid && off.has(item.name)) denied.set(item.path, item)
      }
    }
  }
  return [...denied.values()]
}

function policyKey(denied) {
  return JSON.stringify(denied.map(item => [item.path, item.name]).sort())
}

function record(value, key) {
  if (value === undefined) return {}
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  throw new Error(`dsh-managed: cannot merge ${key}; expected an object`)
}

export function codexLaunch(def, denied) {
  if (!denied.length) return def
  const raw = def.env?.CODEX_CONFIG ?? process.env.CODEX_CONFIG
  let parsed
  try { parsed = raw ? JSON.parse(raw) : {} } catch {
    throw new Error('dsh-managed: CODEX_CONFIG must be valid JSON to filter skills')
  }
  const config = record(parsed, 'CODEX_CONFIG')
  const skills = record(config.skills, 'CODEX_CONFIG.skills')
  const flat = config['skills.config'] ?? []
  const nested = skills.config ?? []
  if (!Array.isArray(flat) || !Array.isArray(nested)) throw new Error('dsh-managed: skills.config must be an array')
  delete config['skills.config']
  // The adapter passes this table to each Codex thread. Match the actual
  // manifest, not a path guessed from the frontmatter name.
  const rules = denied.map(({ path }) => ({ path, enabled: false }))
  config.skills = { ...skills, config: [...flat, ...nested, ...rules] }
  return { ...def, env: { ...def.env, CODEX_CONFIG: JSON.stringify(config) } }
}

export function claudeParams(params, denied) {
  if (!denied.length) return params
  const meta = record(params._meta, '_meta')
  const claude = record(meta.claudeCode, 'claudeCode')
  const options = record(claude.options, 'claudeCode.options')
  const settings = record(options.settings, 'Claude settings')
  const overrides = record(settings.skillOverrides, 'skillOverrides')
  const skillOverrides = { ...overrides, ...Object.fromEntries(denied.map(item => [item.name, 'off'])) }
  const updated = { ...options, settings: { ...settings, skillOverrides } }
  return { ...params, _meta: { ...meta, claudeCode: { ...claude, options: updated } } }
}

export function agyLaunch(def) {
  const flag = '--include-default-customizations'
  if (!isAgy(def)
    || def.args.some(arg => arg === flag || arg.startsWith(`${flag}=`))) return def
  return { ...def, args: [...def.args, `${flag}=false`] }
}

export function attachNative(ctx, peers, active, config, choices = () => undefined) {
  const { AgentBridge, SkillsService, skillFlavorOf, store } = peers
  const bridge = AgentBridge.prototype
  const service = SkillsService.prototype
  const boot = peers.SessionBootService?.prototype
  const originalAcquire = boot?.getOrCreateDshSession
  const originalSpawn = bridge.spawnAndConnect
  const originalUpdate = bridge.handleSessionUpdate
  const originalMenu = service.agentSkills
  const connections = new Set()
  const originals = new WeakMap()
  const blockedCommands = new WeakMap()
  const applied = new WeakMap()
  let disposed = false

  function retainOverlay(conn, overlay) {
    function release() {
      connections.delete(release)
      overlay.close()
    }
    connections.add(release)
    void conn.closed.then(release, release)
  }

  async function menu(id, agentId) {
    const result = await originalMenu.call(this, id, agentId)
    if (disposed || !id || !active(this.host.defOf(agentId)) || !result.skills.length) return result
    const state = await ctx.get('skillMcpManager').composerState({ sessionId: id })
    if (state.sessionId !== id || !state.skills) throw new Error('dsh-managed: cannot read session skill switches')
    const denied = await deniedSkills(ctx, store, id, this.host.workspaceRoot(id), state.temp)
    // The composer also controls names outside the project's .agents directory.
    const names = new Set(state.ntrSessionChoices ? state.temp.offSkills : [])
    for (const item of denied) names.add(item.name)
    // NTR caches by workspace, not by session. Do not modify the shared rows.
    return { ...result, skills: result.skills.filter(row => !names.has(row.name)) }
  }

  // NTR owns the transition from a live session to a parked record and back.
  // Do this before turn acquisition, never in the middle of an ACP prompt.
  async function refreshNative({ registry, bridgeRegistry }, id, agentId) {
    const session = registry.sessionAt(id, agentId)
    if (!session || bridgeRegistry.isStopping(agentId)) return
    const owner = bridgeRegistry.bridgeOwning(agentId, session.sessionId)
    if (owner?.scope?.kind !== 'chat' || owner.scope.dshSessionId !== id || !active(owner.def)) return
    const conn = owner.conn
    const live = () => owner.conn === conn && owner.hasSession(session.sessionId) === session
    if (!conn || !live()) return
    const current = applied.get(conn)
    if (current) {
      const denied = await deniedSkills(ctx, store, id, session.cwd, choices(id), current.flavor)
      if (current.key === policyKey(denied)) return
    } else {
      // A plugin reload leaves existing NTR processes alive. Reconnect once
      // so the new bridge owns both their policy and the new MCP connection.
      const { command, args } = owner.def
      if (!isAgy(owner.def) && !['codex', 'claude'].includes(skillFlavorOf(command, args))) return
    }
    if (disposed || !live() || bridgeRegistry.isStopping(agentId)) return
    if (owner.sessionList.length !== 1 || registry.sessionsOf(id).some(row => row !== session)) {
      throw new Error('dsh-managed: cannot refresh native skills on a shared CLI process')
    }
    const result = bridgeRegistry.releaseChatSession(id)
    if (result.status === 'no-resume') {
      throw new Error('dsh-managed: 此 CLI 不支持 session/load，请新建会话以应用原生技能开关。')
    }
    if (result.status === 'busy') throw new Error('dsh-managed: CLI 正忙，请等待当前任务完成后重试。')
  }

  async function acquire(id, agentId, ...rest) {
    if (!disposed && id) await refreshNative(this.host, id, agentId)
    return originalAcquire.call(this, id, agentId, ...rest)
  }

  // codex-acp builds $name completions from skills/list independently of
  // thread settings. Only remove those entries; leave slash commands intact.
  function update(params) {
    const blocked = blockedCommands.get(this)
    const event = params.update
    if (!disposed && blocked?.size && event.sessionUpdate === 'available_commands_update') {
      const availableCommands = event.availableCommands.filter(row => !blocked.has(row.name))
      params = { ...params, update: { ...event, availableCommands } }
    }
    return originalUpdate.call(this, params)
  }

  function hookClaude(conn, id, owner) {
    const client = conn.agent
    const original = client.request
    async function request(method, params, ...rest) {
      if (!disposed && (method === 'session/new' || method === 'session/load') && active(owner.def)) {
        const denied = await deniedSkills(ctx, store, id, params.cwd, choices(id), 'claude')
        if (!disposed) {
          const result = await original.call(this, method, claudeParams(params, denied), ...rest)
          applied.set(conn, { flavor: 'claude', key: policyKey(denied) })
          return result
        }
      }
      return original.call(this, method, params, ...rest)
    }
    function restore() {
      if (client.request === request) client.request = original
      connections.delete(restore)
    }
    client.request = request
    connections.add(restore)
    void conn.closed.then(restore, restore)
  }

  async function spawn(epoch) {
    const id = this.scope?.dshSessionId
    const def = originals.get(this.def) ?? this.def
    if (disposed || this.scope?.kind !== 'chat' || !id || !active(def)) return originalSpawn.call(this, epoch)
    const flavor = skillFlavorOf(def.command, def.args)
    const agy = isAgy(def)
    let launch = def, overlay, policy
    if (flavor === 'codex' || agy) {
      const kind = agy ? 'agy' : 'codex'
      const denied = await deniedSkills(ctx, store, id, this.wantedSpawnCwd || def.cwd, choices(id), kind)
      if (this.teardownEpoch !== epoch) return
      if (!disposed && active(def)) {
        policy = { flavor: kind, key: policyKey(denied) }
        if (agy) {
          // Keep the old opt-in flag for compatibility; it is NOT the filter.
          if (config.agyBridgeOnly) launch = agyLaunch(def)
          overlay = agyOverlay(denied)
          if (overlay) launch = { ...launch, args: [...launch.args, '--add-dir', overlay.root] }
        } else {
          launch = codexLaunch(def, denied)
          blockedCommands.set(this, new Set(denied.map(item => `$${item.name}`)))
        }
      }
    }

    // Keep the real bridge receiver for NTR's child/connection identity guards.
    // A replacement start must never inherit a stale start's temporary env.
    if (launch !== def) originals.set(launch, def)
    this.def = launch
    try {
      await originalSpawn.call(this, epoch)
      if (!disposed && this.teardownEpoch === epoch && this.conn) {
        if (policy) applied.set(this.conn, policy)
        if (flavor === 'claude') hookClaude(this.conn, id, this)
        if (overlay) {
          retainOverlay(this.conn, overlay)
          overlay = undefined // Ownership transferred to this exact connection.
        }
      }
    } finally {
      overlay?.close()
      if (this.def === launch) this.def = def
    }
  }

  bridge.spawnAndConnect = spawn
  if (boot) boot.getOrCreateDshSession = acquire
  bridge.handleSessionUpdate = update
  service.agentSkills = menu
  return () => {
    disposed = true
    if (boot?.getOrCreateDshSession === acquire) boot.getOrCreateDshSession = originalAcquire
    if (bridge.spawnAndConnect === spawn) bridge.spawnAndConnect = originalSpawn
    if (bridge.handleSessionUpdate === update) bridge.handleSessionUpdate = originalUpdate
    if (service.agentSkills === menu) service.agentSkills = originalMenu
    for (const restore of connections) restore()
  }
}
