import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { setupWSConnection } from '@y/websocket-server/utils'
import { createStore } from './store.js'

const port = Number(process.env.PORT || 1234)
const directory = process.env.STATESYNC_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url))
const store = createStore(directory)
const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 })
const validRoom = /^(dashboard|session|log):[A-Za-z0-9_-]{1,64}$/

async function readUpdate(request) {
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > 16 * 1024 * 1024) throw new Error('Update exceeds size limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

const server = createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', '*')
  response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  const url = new URL(request.url, 'http://localhost')
  if (url.pathname === '/health' && request.method === 'GET') {
    response.writeHead(200).end('ok')
    return
  }

  const [, prefix, room] = url.pathname.split('/')
  if (prefix !== 'durable' || !validRoom.test(room || '')) {
    response.writeHead(404).end()
    return
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204).end()
    return
  }
  if (request.method !== 'POST') {
    response.writeHead(405).end()
    return
  }

  try {
    const update = await readUpdate(request)
    const { persist } = await store.open(room)
    await persist(update)
    response.writeHead(204).end()
  } catch (error) {
    console.error('Could not persist room', room, error)
    response.writeHead(500).end()
  }
})

server.on('upgrade', async (request, socket, head) => {
  const url = new URL(request.url, 'http://localhost')
  const room = url.pathname.slice(1)
  if (!validRoom.test(room)) {
    socket.destroy()
    return
  }
  function onSocketError() { socket.destroy() }
  socket.on('error', onSocketError)
  try {
    await store.open(room)
    if (socket.destroyed) return
    socket.off('error', onSocketError)
    sockets.handleUpgrade(request, socket, head, connection => {
      setupWSConnection(connection, request, { docName: room })
    })
  } catch (error) {
    console.error('Could not restore room', room, error)
    socket.destroy()
  }
})

server.listen(port, '0.0.0.0', () => console.log(`StateSync listening on port ${port}`))
