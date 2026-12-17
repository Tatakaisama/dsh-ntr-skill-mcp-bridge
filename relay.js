// The ACP child only runs this stdio relay. It receives neither server
// definitions nor permissions to select another DSH session.
import { connect } from 'node:net'

const socket = connect({ host: '127.0.0.1', port: Number(process.env.DSH_BRIDGE_PORT) })
socket.on('error', () => socket.destroy())
socket.on('close', () => process.exit())
process.stdout.on('error', () => socket.destroy())
process.stdin.on('error', () => socket.destroy())
socket.once('connect', () => {
  socket.write(process.env.DSH_BRIDGE_TICKET)
  process.stdin.pipe(socket).pipe(process.stdout)
})
