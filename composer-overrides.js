// Manager 0.2.0 persists session.temp in its own atomic store. Rehydrate all
// rows, including archived chats which have no live agent at plugin startup.
// Only an active ACP root may retain a choice across a turn boundary.
export function attachComposerOverrides(ctx, manager, active, store) {
  const runtime = manager.runtime
  const { setTemp, composerState, deleteScope } = runtime
  const remembered = new Map()
  for (const row of runtime.view().sessions) {
    if (store.hasTemp(row)) remembered.set(row.id, row.temp)
  }

  function choices(id) {
    return active(id) ? remembered.get(id) : undefined
  }

  // Wrap the synchronous commit under the public RPC facade. This also covers
  // RPC handlers bound before the bridge was installed. A failed write throws
  // before the in-memory mirror changes.
  function save(input) {
    const result = setTemp(input)
    const id = input.sessionId
    const temp = store.normalizeTemp(input)
    if (active(id) && store.hasTemp({ temp })) remembered.set(id, temp)
    else remembered.delete(id)
    return result
  }

  function remove(input) {
    const result = deleteScope(input)
    if (input.scope === 'session') remembered.delete(input.sessionId)
    return result
  }

  function state(input) {
    const result = composerState(input)
    if (active(result.sessionId)) result.ntrSessionChoices = true
    return result
  }

  runtime.setTemp = save
  runtime.deleteScope = remove
  runtime.composerState = state
  const off = ctx.on('agent/turn-stopping', function (payload) {
    const agent = payload?.agent ?? this
    const id = (agent?.session?.header ?? agent?.session ?? agent)?.id
    const temp = remembered.get(id)
    if (!temp) return
    if (!active(id)) {
      remembered.delete(id)
      return
    }
    // Registered after the manager's one-turn cleanup. Commit immediately,
    // before any following listener or the next prompt reads the catalog.
    setTemp({ sessionId: id, ...temp })
  })

  function detach() {
    off()
    remembered.clear()
    if (runtime.setTemp === save) runtime.setTemp = setTemp
    if (runtime.deleteScope === remove) runtime.deleteScope = deleteScope
    if (runtime.composerState === state) runtime.composerState = composerState
  }
  return { choices, detach }
}
