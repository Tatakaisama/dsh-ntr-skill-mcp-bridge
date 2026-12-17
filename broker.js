import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

export const serverName = 'dsh-managed'
const relay = fileURLToPath(new URL('./relay.js', import.meta.url))

export async function startBroker() {
  const tickets = new Map()
  const owners = new WeakMap()
  const sockets = new Set()
  const clients = new Set()
  const listener = createServer(socket => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
    socket.setTimeout(5000, () => socket.destroy())
    // A fixed-length, single-use preamble, before any JSON-RPC processing.
    function accept() {
      const bytes = socket.read(64)
      if (!bytes) return
      socket.off('readable', accept)
      const ticket = bytes.toString('utf8')
      const grant = tickets.get(ticket)
      if (!grant) return socket.destroy()
      tickets.delete(ticket)
      clearTimeout(grant.timer)
      socket.setTimeout(0)
      grant.socket = socket
      const server = new Server({ name: serverName, version: '0.3.0' }, {
        capabilities: { tools: { listChanged: true } },
        instructions: 'Prefer native workspace skills when available. Use skills_list and skills_read for additional DSH skills. Enabled DSH MCP tools are also listed here.',
      })
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await grant.api.list() }))
      server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
        try { return await grant.api.call(params.name, params.arguments ?? {}, signal) }
        catch { return { isError: true, content: [{ type: 'text', text: 'DSH tool unavailable or request failed.' }] } }
      })
      server.oninitialized = () => clients.add(server)
      socket.once('close', () => {
        clients.delete(server)
        void server.close().catch(() => {})
      })
      server.connect(new StdioServerTransport(socket, socket)).then(() => socket.resume(), () => socket.destroy())
    }
    socket.on('readable', accept)
  })
  listener.maxConnections = 128
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = String(listener.address().port)
  return {
    issue(owner, api) {
      const previous = owners.get(owner)
      if (previous) {
        previous.socket?.destroy()
        clearTimeout(previous.timer)
        tickets.delete(previous.ticket)
      }
      const ticket = randomBytes(32).toString('hex')
      const grant = { api, ticket, timer: setTimeout(() => tickets.delete(ticket), 120000).unref() }
      owners.set(owner, grant)
      tickets.set(ticket, grant)
      return {
        name: serverName, command: process.execPath, args: [relay],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'DSH_BRIDGE_PORT', value: port },
          { name: 'DSH_BRIDGE_TICKET', value: ticket },
        ],
      }
    },
    changed() {
      for (const client of clients) void client.sendToolListChanged().catch(() => {})
    },
    close() {
      listener.close()
      for (const grant of tickets.values()) clearTimeout(grant.timer)
      tickets.clear()
      for (const socket of sockets) socket.destroy()
    },
  }
}
