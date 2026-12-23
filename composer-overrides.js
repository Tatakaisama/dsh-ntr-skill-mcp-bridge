const keys = ['offSkills', 'onSkills', 'offServers', 'onServers']

function names(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(value => String(value)).filter(Boolean))].sort()
}

function tempOf(input = {}) {
  return Object.fromEntries(keys.map(key => [key, names(input[key])]))
}

function hasOverrides(temp) {
  return keys.some(key => temp[key].length > 0)
}

function sessionIdOf(agent) {
  const session = agent?.session?.header ?? agent?.session ?? agent
  return typeof session?.id === 'string' ? session.id : ''
}

// The manager deliberately clears its composer switches when a turn stops.
// Keep an NTR-chat-only copy in this bridge and restore it after that cleanup,
// without depending on the manager's private event-hook implementation.
export function attachComposerOverrides(ctx, manager, active) {
  const original = manager.setTemp
  if (typeof original !== 'function') throw new Error('dsh-managed: setTemp is unavailable')
  const remembered = new Map()
  let closed = false

  async function restore(sessionId) {
    const temp = remembered.get(sessionId)
    if (closed || !temp || !active(sessionId)) return
    try {
      await original.call(manager, { sessionId, ...temp })
    } catch {
      // A session can disappear while the turn-end notification is in flight.
    }
  }

  async function setTemp(input) {
    const result = await original.call(manager, input)
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : ''
    if (!closed && sessionId && active(sessionId) && !result?.error) {
      const temp = tempOf(input)
      if (hasOverrides(temp)) remembered.set(sessionId, temp)
      else remembered.delete(sessionId)
    }
    return result
  }

  manager.setTemp = setTemp
  ctx.on('agent/turn-stopping', function (payload) {
    const sessionId = sessionIdOf(payload?.agent ?? this)
    if (!sessionId) return
    if (active(sessionId)) void restore(sessionId)
    else remembered.delete(sessionId)
  })

  return () => {
    closed = true
    remembered.clear()
    if (manager.setTemp === setTemp) manager.setTemp = original
  }
}
