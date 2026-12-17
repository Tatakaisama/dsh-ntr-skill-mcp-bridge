import { randomUUID } from 'node:crypto'

const skillTools = [
  {
    name: 'skills_list',
    description: 'Discover enabled DSH skills for this conversation. Prefer native skills when available; use skills_read for additional instructions.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'skills_read',
    description: 'Read one enabled DSH skill by its exact skills_list name. Resolve linked resources relative to resourceDir.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
  },
]

const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], isError })
const unavailable = () => text('Not available in this DSH session. Refresh the tool or skill list.', true)
const header = agent => agent.session?.header ?? agent.session ?? {}

// The manager resolves the project, overrides, model-invocation flag and temporary
// switches. Do not read store.json or accept a directory/scope from the CLI.
export function catalog(ctx, id, { projectRootOf, mountNameOf }, access) {
  const manager = ctx.get('skillMcpManager')
  const live = () => ctx.get('agents').list().find(agent => (header(agent).id || agent.id) === id)
  const target = { scope: 'session', sessionId: id }

  async function skills(agent) {
    const view = await manager.skillCatalog(target)
    const visible = view.names.filter(row => row.modelInvocable === true && row.enabled === true)
    const groups = new Map()
    const entries = new Map()
    for (const row of visible) {
      const scope = row.scope
      const request = scope === 'session' ? target : scope === 'project'
        ? { scope, root: projectRootOf(header(agent).cwd) } : { scope: 'global' }
      if (!groups.has(scope)) groups.set(scope, (await manager.listSkills(request)).sources)
      const source = groups.get(scope).find(s => s.id === row.source && s.dir === row.dir)
      const item = source?.skills.find(s => s.name === row.name && s.valid && s.modelInvocable)
      if (item) entries.set(row.name, { request: { ...request, source: source.key, name: row.name }, item })
    }
    return entries
  }

  async function mounted(agent) {
    const result = new Map()
    if (!access.mcp) return result
    const [state, status] = await Promise.all([manager.composerState({ sessionId: id }), manager.mcpStatus()])
    if (state.sessionId !== id || !status.sessions.includes(id)) return result
    const allowed = new Set()
    const seen = new Set()
    // composerState lists session, project, global, including shadowed servers.
    for (const row of state.servers) {
      if (seen.has(row.name)) continue
      seen.add(row.name)
      if (!row.effective) continue
      const mount = mountNameOf(row.name)
      for (const entry of status.servers) {
        if (!entry.mounted || entry.error || entry.scope !== row.scope || entry.serverName !== row.name || entry.mountName !== mount) continue
        if (entry.scope === 'session' && entry.sessionId !== id) continue
        for (const tool of entry.tools) if (tool.startsWith(`mcp__${mount}__`)) allowed.add(tool)
      }
    }
    // mcpStatus may aggregate tools across sessions. Intersect with the actual
    // scoped registry, including its restrictions. Never dispatch by prefix alone.
    for (const tool of ctx.get('tools').getAll(agent)) {
      if (!allowed.has(tool.name) || tool.parameters?.type !== 'object') continue
      result.set(tool.name, { name: tool.name, description: tool.description, inputSchema: tool.parameters })
    }
    return result
  }

  return {
    async list() {
      const agent = live()
      if (!agent) return []
      const result = access.skills ? [...skillTools] : []
      try { result.push(...(await mounted(agent)).values()) } catch { /* unavailable MCP registry */ }
      return result
    },
    async call(name, args, signal) {
      const agent = live()
      if (!agent || !access.active()) return unavailable()
      if (access.skills && (name === 'skills_list' || name === 'skills_read')) {
        const entries = await skills(agent)
        if (name === 'skills_list') {
          return text(JSON.stringify([...entries.values()].map(({ item: { name, description, whenToUse } }) => ({ name, description, whenToUse }))))
        }
        const entry = entries.get(args.name)
        if (!entry) return unavailable()
        const skill = await manager.readSkill(entry.request)
        if (skill.name !== args.name || skill.path !== entry.item.path || !skill.modelInvocable || skill.problem || typeof skill.content !== 'string') return unavailable()
        return text(JSON.stringify({ name: skill.name, resourceDir: entry.item.resourceDir, content: skill.content }))
      }
      if (!(await mounted(agent)).has(name) || !access.active() || live() !== agent) return unavailable()
      signal.throwIfAborted()
      const batch = await ctx.get('tools').execute({
        agent, signal, calls: [{ id: randomUUID(), name, arguments: JSON.stringify(args) }],
      })
      const result = batch.results[0]?.result
      if (!result) return unavailable()
      const blocks = result.content.filter(block => block.type === 'text').map(({ text }) => ({ type: 'text', text }))
      return { content: blocks.length ? blocks : [{ type: 'text', text: 'No text result.' }], isError: !!result.isError }
    },
  }
}
