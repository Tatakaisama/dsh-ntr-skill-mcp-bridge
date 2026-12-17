import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server({ name: 'echo', version: '1' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [{
  name: 'echo', description: 'Test echo', inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
}] }))
server.setRequestHandler(CallToolRequestSchema, req => ({ content: [{ type: 'text', text: `heard:${req.params.arguments.value}` }] }))
await server.connect(new StdioServerTransport())
