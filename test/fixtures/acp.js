import { createInterface } from 'node:readline'

// A real ACP stdio peer, without a model, login or network connection.
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, agentCapabilities: { loadSession: true }, authMethods: [] }
    : { sessionId: 'fixture', _meta: {
        method, settings: params._meta?.claudeCode?.options?.settings,
        rules: JSON.parse(process.env.CODEX_CONFIG || '{}').skills?.config,
      } }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
