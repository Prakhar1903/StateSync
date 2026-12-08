import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as decoding from 'lib0/decoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { WebSocketServer } from 'ws'
import { setupWSConnection, docs as wsDocs } from '@y/websocket-server/utils'
import { createAuthStore } from './permissions.js'
import { createStore } from './store.js'

const validRoom = /^(dashboard|session|log|private):[A-Za-z0-9_.-]{1,96}$/
const maxPayloadBytes = 16 * 1024 * 1024
const wsMessageSync = 0
const wsMessageAwareness = 1
const wsMessageQueryAwareness = 3

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
})

function hasYjsOperations(update, serverDoc) {
  try {
    const decoded = Y.decodeUpdate(update)
    if (decoded.structs.length > 0) return true
    if (decoded.ds.clients.size === 0) return false
    if (!serverDoc) return true
    const serverDs = Y.createDeleteSetFromStructStore(serverDoc.store)
    for (const [client, items] of decoded.ds.clients.entries()) {
      const serverItems = serverDs.clients.get(client) || []
      for (const item of items) {
        const covered = serverItems.some(
          s => s.clock <= item.clock && s.clock + s.len >= item.clock + item.len,
        )
        if (!covered) return true
      }
    }
    return false
  } catch {
    return true
  }
}

function inspectWsMessage(raw, auth, userId, room) {
  try {
    const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    const decoder = decoding.createDecoder(data)
    const messageType = decoding.readVarUint(decoder)

    if (messageType === wsMessageAwareness || messageType === wsMessageQueryAwareness) {
      const access = auth.authorizeRoom(userId, room, 'read')
      return access.allowed
        ? { allowed: true }
        : { allowed: false, shouldLog: true, reason: access.reason }
    }

    if (messageType === wsMessageSync) {
      const syncType = decoding.readVarUint(decoder)
      if (syncType === syncProtocol.messageYjsSyncStep1) {
        const access = auth.authorizeRoom(userId, room, 'read')
        return access.allowed
          ? { allowed: true }
          : { allowed: false, shouldLog: true, reason: access.reason }
      }
      if (syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate) {
        const access = auth.authorizeRoom(userId, room, 'write')
        if (access.allowed) return { allowed: true }
        const update = decoding.readVarUint8Array(decoder)
        const shouldLog = syncType === syncProtocol.messageYjsUpdate || hasYjsOperations(update, wsDocs.get(room))
        return { allowed: false, shouldLog, syncType, updateBytes: update.length, reason: access.reason }
      }
      return { allowed: false, shouldLog: true, reason: `Unknown sync message type ${syncType}` }
    }

    return { allowed: false, shouldLog: true, reason: `Unknown WS message type ${messageType}` }
  } catch {
    return { allowed: false, shouldLog: true, reason: 'Malformed WebSocket message' }
  }
}

async function readBody(request, limit = maxPayloadBytes) {
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > limit) {
      const err = new Error('Payload exceeds size limit')
      err.status = 413
      throw err
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(request) {
  const buf = await readBody(request, 64 * 1024)
  try {
    return JSON.parse(buf.toString('utf8'))
  } catch {
    const err = new Error('Invalid JSON body')
    err.status = 400
    throw err
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}

function extractBearerToken(request) {
  const header = request.headers.authorization || ''
  if (!header.startsWith('Bearer ')) return null
  return header.slice('Bearer '.length).trim() || null
}

export async function createStateSyncServer({
  directory = process.env.STATESYNC_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url)),
  staticDir = null,
  loanStaticDir = null,
  handoffTtlMs = 2 * 60 * 1000,
  accessGate = process.env.STATESYNC_ACCESS_KEY || '',
} = {}) {
  const auth = await createAuthStore(directory)
  const store = createStore(directory, auth)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes })
  const handoffs = new Map()
  const resolvedStaticDir = staticDir ? resolve(staticDir) : null
  const resolvedLoanStaticDir = loanStaticDir ? resolve(loanStaticDir) : null

  async function readDemoEpoch() {
    try {
      const value = await readFile(join(directory, 'demo-epoch'), 'utf8')
      return value.trim() || null
    } catch {
      return null
    }
  }

  function pruneExpiredHandoffs() {
    const now = Date.now()
    for (const [code, entry] of handoffs.entries()) {
      if (now > entry.expiresAt) handoffs.delete(code)
    }
  }

  async function tryServeFromRoot(rootDir, cleanPath, response) {
    if (!rootDir) return false
    const candidate = resolve(rootDir, '.' + cleanPath)
    if (candidate !== rootDir && !candidate.startsWith(rootDir + sep)) {
      return false
    }
    let filePath = candidate
    try {
      const info = await stat(filePath)
      if (!info.isFile()) throw new Error('Not a file')
    } catch {
      filePath = join(rootDir, 'index.html')
    }
    try {
      const data = await readFile(filePath)
      const ext = extname(filePath)
      const mime = MIME_TYPES[ext] || 'application/octet-stream'
      const cacheControl = filePath.includes(`${sep}assets${sep}`)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache'
      response.writeHead(200, { 'Content-Type': mime, 'Cache-Control': cacheControl })
      response.end(data)
      return true
    } catch {
      return false
    }
  }

  async function tryServeStatic(pathname, response) {
    if (resolvedLoanStaticDir && (pathname === '/loan' || pathname.startsWith('/loan/'))) {
      const subPath = pathname === '/loan' || pathname === '/loan/' ? '/index.html' : pathname.slice('/loan'.length)
      return tryServeFromRoot(resolvedLoanStaticDir, subPath, response)
    }
    if (!resolvedStaticDir) return false
    const clean = pathname === '/' ? '/index.html' : pathname
    return tryServeFromRoot(resolvedStaticDir, clean, response)
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-StateSync-Action-Ids, X-Demo-Gate')

    if (request.method === 'OPTIONS') {
      response.writeHead(204).end()
      return
    }

    const url = new URL(request.url, 'http://localhost')

    if (url.pathname === '/health' && request.method === 'GET') {
      response.writeHead(200).end('ok')
      return
    }

    if (url.pathname === '/ping' && request.method === 'GET') {
      sendJson(response, 200, { ok: true, t: Date.now() })
      return
    }

    if (url.pathname === '/stress-report' && request.method === 'GET') {
      const candidates = [
        process.env.STATESYNC_STRESS_REPORT,
        join(directory, 'stress-report.json'),
        fileURLToPath(new URL('../stress-report.json', import.meta.url)),
      ].filter(Boolean)
      let report = null
      for (const candidate of candidates) {
        try {
          const text = await readFile(candidate, 'utf8')
          report = JSON.parse(text)
          break
        } catch (err) {
          if (err.code !== 'ENOENT') break
        }
      }
      sendJson(response, 200, { report })
      return
    }

    if (url.pathname === '/login' && request.method === 'POST') {
      try {
        const body = await readJson(request)
        if (accessGate) {
          const provided = body?.accessKey || request.headers['x-demo-gate'] || ''
          if (provided !== accessGate) {
            sendJson(response, 403, { error: 'Demo access key required' })
            return
          }
        }
        const userId = typeof body?.userId === 'string' ? body.userId.trim() : ''
        const user = auth.getUser(userId)
        if (!user) {
          sendJson(response, 401, { error: 'Unknown user' })
          return
        }
        const token = auth.issueToken(user.userId)
        const epoch = await readDemoEpoch()
        sendJson(response, 200, {
          token,
          userId: user.userId,
          name: user.name,
          role: user.role,
          ...(epoch ? { epoch } : {}),
        })
      } catch (error) {
        sendJson(response, error.status || 400, { error: error.message })
      }
      return
    }

    if (url.pathname === '/handoff' && request.method === 'POST') {
      const token = extractBearerToken(request)
      const user = auth.verifyToken(token)
      if (!user) {
        sendJson(response, 401, { error: 'Invalid or missing token' })
        return
      }
      try {
        const body = await readJson(request).catch(() => ({}))
        pruneExpiredHandoffs()
        const code = randomBytes(24).toString('base64url')
        const now = Date.now()
        const expiresAt = now + handoffTtlMs
        handoffs.set(code, {
          code,
          userId: user.userId,
          appId: typeof body?.appId === 'string' ? body.appId : 'dashboard',
          dashboardId: typeof body?.dashboardId === 'string' ? body.dashboardId : 'studio',
          sourceDeviceId: typeof body?.deviceId === 'string' ? body.deviceId : null,
          createdAt: now,
          expiresAt,
          redeemed: false,
        })
        sendJson(response, 200, {
          code,
          userId: user.userId,
          expiresAt,
          ttlSeconds: Math.round(handoffTtlMs / 1000),
        })
      } catch (error) {
        sendJson(response, error.status || 400, { error: error.message })
      }
      return
    }

    if (url.pathname === '/handoff/redeem' && request.method === 'POST') {
      try {
        const body = await readJson(request)
        const code = typeof body?.code === 'string' ? body.code.trim() : ''
        if (!code) {
          sendJson(response, 400, { error: 'Missing handoff code' })
          return
        }
        const entry = handoffs.get(code)
        if (!entry) {
          sendJson(response, 404, { error: 'Invalid or already used handoff code' })
          return
        }
        if (entry.redeemed) {
          sendJson(response, 409, { error: 'Handoff code has already been redeemed' })
          return
        }
        if (Date.now() > entry.expiresAt) {
          handoffs.delete(code)
          sendJson(response, 410, { error: 'Handoff code has expired' })
          return
        }
        // Mark redeemed and delete synchronously before any await so concurrent redemptions are atomic.
        entry.redeemed = true
        handoffs.delete(code)

        const user = auth.getUser(entry.userId)
        if (!user) {
          sendJson(response, 404, { error: 'User no longer exists' })
          return
        }
        const token = auth.issueToken(user.userId)
        const epoch = await readDemoEpoch()
        sendJson(response, 200, {
          token,
          userId: user.userId,
          name: user.name,
          role: user.role,
          appId: entry.appId || 'dashboard',
          dashboardId: entry.dashboardId,
          ...(epoch ? { epoch } : {}),
        })
      } catch (error) {
        sendJson(response, error.status || 400, { error: error.message })
      }
      return
    }

    if (url.pathname === '/me' && request.method === 'GET') {
      const token = extractBearerToken(request)
      const user = auth.verifyToken(token)
      if (!user) {
        sendJson(response, 401, { error: 'Invalid or missing token' })
        return
      }
      const epoch = await readDemoEpoch()
      const payload = {
        userId: user.userId,
        name: user.name,
        role: user.role,
        ...(epoch ? { epoch } : {}),
      }
      if (user.role === 'admin') {
        payload.users = auth.listUsers()
      }
      sendJson(response, 200, payload)
      return
    }

    if (url.pathname === '/admin/role' && request.method === 'POST') {
      const token = extractBearerToken(request)
      const caller = auth.verifyToken(token)
      if (!caller) {
        sendJson(response, 401, { error: 'Invalid or missing token' })
        return
      }
      if (caller.role !== 'admin') {
        sendJson(response, 403, { error: 'Admin role required' })
        return
      }
      try {
        const body = await readJson(request)
        const targetUserId = typeof body?.userId === 'string' ? body.userId.trim() : ''
        const nextRole = typeof body?.role === 'string' ? body.role.trim() : ''
        const updated = await auth.setRole(targetUserId, nextRole)
        await store.syncSessionRole(updated.userId, updated.role)
        sendJson(response, 200, {
          ok: true,
          userId: updated.userId,
          role: updated.role,
          users: auth.listUsers(),
        })
      } catch (error) {
        sendJson(response, error.status || 400, { error: error.message })
      }
      return
    }

    if (url.pathname === '/durable/receipts' && request.method === 'GET') {
      const token = extractBearerToken(request)
      const user = auth.verifyToken(token)
      if (!user) {
        sendJson(response, 401, { error: 'Invalid or missing token' })
        return
      }
      const rawActions = url.searchParams.get('actions') || ''
      const actionIds = rawActions.split(',').map(s => s.trim()).filter(Boolean)
      const receipts = await store.getReceipts(actionIds, user.userId)
      sendJson(response, 200, { receipts })
      return
    }

    const [, prefix, room] = url.pathname.split('/')
    if (prefix !== 'durable' || !validRoom.test(room || '')) {
      if (request.method === 'GET' && await tryServeStatic(url.pathname, response)) {
        return
      }
      response.writeHead(404).end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }

    const token = extractBearerToken(request)
    const user = auth.verifyToken(token)
    if (!user) {
      sendJson(response, 401, { error: 'Invalid or missing token' })
      return
    }

    const access = auth.authorizeRoom(user.userId, room, 'write')
    if (!access.allowed) {
      console.warn('[auth] Rejected HTTP durable write', {
        user: user.userId,
        role: user.role,
        room,
        reason: access.reason,
      })
      sendJson(response, 403, { error: access.reason })
      return
    }

    try {
      const update = await readBody(request)
      let actionIds = []
      const rawActionHeader = request.headers['x-statesync-action-ids']
      if (typeof rawActionHeader === 'string' && rawActionHeader.trim()) {
        try {
          const parsed = JSON.parse(rawActionHeader)
          if (Array.isArray(parsed)) actionIds = parsed.filter(id => typeof id === 'string')
        } catch {
          actionIds = rawActionHeader.split(',').map(s => s.trim()).filter(Boolean)
        }
      }
      const { persist } = await store.open(room)
      await persist(update, true, { userId: user.userId, actionIds })
      response.writeHead(204).end()
    } catch (error) {
      console.error('Could not persist room', room, error)
      response.writeHead(error.status || 500).end()
    }
  })

  server.on('upgrade', async (request, socket, head) => {
    const url = new URL(request.url, 'http://localhost')
    const room = url.pathname.slice(1)
    if (!validRoom.test(room)) {
      socket.destroy()
      return
    }
    const token = url.searchParams.get('token')
    const user = auth.verifyToken(token)
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const readAccess = auth.authorizeRoom(user.userId, room, 'read')
    if (!readAccess.allowed) {
      console.warn('[auth] Rejected WS room access', {
        user: user.userId,
        role: user.role,
        room,
        reason: readAccess.reason,
      })
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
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
        const registerListener = connection.on.bind(connection)
        connection.on = (event, listener) => {
          if (event !== 'message') return registerListener(event, listener)
          return registerListener('message', raw => {
            const gate = inspectWsMessage(raw, auth, user.userId, room)
            if (!gate.allowed) {
              if (gate.shouldLog) {
                console.warn('[auth] Rejected WS write', {
                  user: user.userId,
                  role: auth.roleFor(user.userId),
                  room,
                  syncType: gate.syncType,
                  updateBytes: gate.updateBytes,
                  reason: gate.reason,
                })
              }
              return
            }
            listener(raw)
          })
        }
        setupWSConnection(connection, request, { docName: room })
      })
    } catch (error) {
      console.error('Could not restore room', room, error)
      socket.destroy()
    }
  })

  return {
    server,
    auth,
    store,
    async close() {
      for (const client of sockets.clients) client.terminate()
      sockets.close()
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}
