import { join, relative } from 'node:path'
import { agyOverlay, isAgy } from './agy.js'

// CLI startup settings last for a whole process. Never turn a composer-only
// exception into a permanent grant (or denial) for the rest of that process.
export async function deniedSkills(ctx, store, sessionId, fallback, menu) {
  const sessions = ctx.get('agents').list().map(agent => agent.session?.header ?? agent.session ?? agent)
  const session = sessions.find(row => row.id === sessionId)
  const cwd = session?.cwd || fallback
  if (!cwd) return []
  const root = store.projectRootOf(cwd)
  const manager = ctx.get('skillMcpManager')
  const { sources } = await manager.listSkills({ scope: 'project', root })
  if (!sources) throw new Error('dsh-managed: cannot read project skill switches')
  const source = sources.find(row => relative(join(root, '.agents', 'skills'), row.dir) === '')
  if (!source) return []
  const valid = source.skills.filter(item => item.valid)
  if (!menu || !session) return valid.filter(item => !item.enabled || !item.modelInvocable)
  const effective = new Map(menu.skills.map(row => [row.name, row]))
  return valid.filter(item => {
    const row = effective.get(item.name)
    return row?.scope === 'project' && row.dir === source.dir
      ? !row.enabled || !row.modelInvocable : !item.enabled || !item.modelInvocable
  })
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

export function attachNative(ctx, peers, active, config) {
  const { AgentBridge, SkillsService, skillFlavorOf, store } = peers
  const bridge = AgentBridge.prototype
  const service = SkillsService.prototype
  const originalSpawn = bridge.spawnAndConnect
  const originalUpdate = bridge.handleSessionUpdate
  const originalMenu = service.agentSkills
  const connections = new Set()
  const originals = new WeakMap()
  const blockedCommands = new WeakMap()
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
    const denied = await deniedSkills(ctx, store, id, this.host.workspaceRoot(id), state)
    // The composer also controls names outside the project's .agents directory.
    const names = new Set(state.ntrSessionChoices ? state.temp.offSkills : [])
    for (const item of denied) names.add(item.name)
    // NTR caches by workspace, not by session. Do not modify the shared rows.
    return { ...result, skills: result.skills.filter(row => !names.has(row.name)) }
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
        const denied = await deniedSkills(ctx, store, id, params.cwd)
        if (!disposed) params = claudeParams(params, denied)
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
    let launch = def, overlay
    if (flavor === 'codex' || agy) {
      const denied = await deniedSkills(ctx, store, id, this.wantedSpawnCwd || def.cwd)
      if (this.teardownEpoch !== epoch) return
      if (!disposed && active(def)) {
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
  bridge.handleSessionUpdate = update
  service.agentSkills = menu
  return () => {
    disposed = true
    if (bridge.spawnAndConnect === spawn) bridge.spawnAndConnect = originalSpawn
    if (bridge.handleSessionUpdate === update) bridge.handleSessionUpdate = originalUpdate
    if (service.agentSkills === menu) service.agentSkills = originalMenu
    for (const restore of connections) restore()
  }
}
