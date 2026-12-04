import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as Y from 'yjs'
import WebSocket from 'ws'
import { createStateSyncServer } from '../server/src/app.js'

async function startTempServer(directory) {
  const { server, auth, store, close } = await createStateSyncServer({ directory })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    server,
    auth,
    store,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}`,
    close,
  }
}

function makeUpdateDoc(key, value) {
  const doc = new Y.Doc()
  doc.getMap('meta').set(key, value)
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

function encodeWsSyncUpdate(update) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0)
  syncProtocol.writeUpdate(encoder, update)
  return encoding.toUint8Array(encoder)
}

function encodeWsSyncStep2(update) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0)
  encoding.writeVarUint(encoder, syncProtocol.messageYjsSyncStep2)
  encoding.writeVarUint8Array(encoder, update)
  return encoding.toUint8Array(encoder)
}

function encodeWsSyncStep1(doc) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0)
  syncProtocol.writeSyncStep1(encoder, doc)
  return encoding.toUint8Array(encoder)
}

test('Stage 2: room-access policy, session ownership, WS and HTTP write rejection, live downgrade', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-s2-'))
  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args)

  try {
    const srv = await startTempServer(dir)

    async function login(userId) {
      const res = await fetch(`${srv.baseUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      })
      return res.json()
    }

    const alice = await login('alice')
    const bob = await login('bob')
    const carol = await login('carol')

    // Alice writes initial dashboard state via POST /durable/dashboard:studio
    const initialUpdate = makeUpdateDoc('dataset', 'sales')
    const aliceDurable = await fetch(`${srv.baseUrl}/durable/dashboard:studio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: initialUpdate,
    })
    assert.equal(aliceDurable.status, 204)

    // Session ownership: Bob cannot connect to session:alice or POST to session:alice
    const bobSessionPost = await fetch(`${srv.baseUrl}/durable/session:alice`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bob.token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: makeUpdateDoc('workflowStep', 4),
    })
    assert.equal(bobSessionPost.status, 403)

    await assert.rejects(
      () => new Promise((resolve, reject) => {
        const ws = new WebSocket(`${srv.wsUrl}/session:alice?token=${encodeURIComponent(bob.token)}`)
        ws.on('open', () => { ws.close(); resolve() })
        ws.on('unexpected-response', (_req, res) => {
          ws.terminate()
          reject(new Error(`HTTP ${res.statusCode}`))
        })
        ws.on('error', reject)
      }),
      /403/
    )

    // Bob can read dashboard:studio over WS and send awareness, but WS updates & syncStep2 writes are dropped
    const bobDoc = new Y.Doc()
    const bobWs = new WebSocket(`${srv.wsUrl}/dashboard:studio?token=${encodeURIComponent(bob.token)}`)
    await new Promise((resolve, reject) => {
      bobWs.on('open', resolve)
      bobWs.on('error', reject)
    })
    // Wait for initial sync from server
    bobWs.send(encodeWsSyncStep1(bobDoc))
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Bob sync timeout')), 2000)
      bobWs.on('message', data => {
        const buf = new Uint8Array(data)
        const d = Y.decodeUpdate ? buf : buf
        // Apply any sync messages to bobDoc
        const dec = new Uint8Array(d)
        if (dec[0] === 0 && dec[1] === 1) {
          // syncStep2
          let offset = 2
          // Read varUint length
          let len = 0
          let shift = 0
          while (true) {
            const b = dec[offset++]
            len |= (b & 0x7f) << shift
            if ((b & 0x80) === 0) break
            shift += 7
          }
          Y.applyUpdate(bobDoc, dec.slice(offset, offset + len))
          clearTimeout(timeout)
          resolve()
        }
      })
    })
    assert.equal(bobDoc.getMap('meta').get('dataset'), 'sales')

    // Bob sends awareness (allowed)
    const awareness = new awarenessProtocol.Awareness(bobDoc)
    awareness.setLocalState({ user: 'bob' })
    const awEnc = encoding.createEncoder()
    encoding.writeVarUint(awEnc, 1)
    encoding.writeVarUint8Array(awEnc, awarenessProtocol.encodeAwarenessUpdate(awareness, [bobDoc.clientID]))
    bobWs.send(encoding.toUint8Array(awEnc))

    // Bob attempts WS update write and WS syncStep2 write (must be dropped and logged)
    bobWs.send(encodeWsSyncUpdate(makeUpdateDoc('dataset', 'hacked-ws-update')))
    bobWs.send(encodeWsSyncStep2(makeUpdateDoc('dataset', 'hacked-ws-step2')))

    // Bob attempts HTTP durable write (must be rejected with 403 and logged)
    const bobDurable = await fetch(`${srv.baseUrl}/durable/dashboard:studio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bob.token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: makeUpdateDoc('dataset', 'hacked-http'),
    })
    assert.equal(bobDurable.status, 403)

    // Bob attempts HTTP durable write to log:studio (must be rejected with 403)
    const bobLogDurable = await fetch(`${srv.baseUrl}/durable/log:studio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bob.token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: makeUpdateDoc('tamper', true),
    })
    assert.equal(bobLogDurable.status, 403)

    // Alice opens WS BEFORE downgrade, then Carol downgrades Alice -> viewer
    const aliceWs = new WebSocket(`${srv.wsUrl}/dashboard:studio?token=${encodeURIComponent(alice.token)}`)
    await new Promise((resolve, reject) => {
      aliceWs.on('open', resolve)
      aliceWs.on('error', reject)
    })

    const downgrade = await fetch(`${srv.baseUrl}/admin/role`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${carol.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ userId: 'alice', role: 'viewer' }),
    })
    assert.equal(downgrade.status, 200)

    // Alice tries to write on her pre-downgrade WS connection AND HTTP durable
    aliceWs.send(encodeWsSyncUpdate(makeUpdateDoc('dataset', 'alice-stale-ws')))
    const alicePostAfterDowngrade = await fetch(`${srv.baseUrl}/durable/dashboard:studio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: makeUpdateDoc('dataset', 'alice-stale-http'),
    })
    assert.equal(alicePostAfterDowngrade.status, 403)

    await new Promise(r => setTimeout(r, 100))

    // Fresh check on server doc confirms dataset is still 'sales'
    const serverRoom = await srv.store.open('dashboard:studio')
    assert.equal(serverRoom.doc.getMap('meta').get('dataset'), 'sales')

    // Server logs recorded rejections with user, room, and reason
    const authLogs = warnings.filter(w => typeof w[0] === 'string' && w[0].includes('[auth] Rejected'))
    assert.ok(authLogs.some(w => w[1]?.user === 'bob' && w[1]?.room === 'dashboard:studio' && w[1]?.reason))
    assert.ok(authLogs.some(w => w[1]?.user === 'alice' && w[1]?.room === 'dashboard:studio' && w[1]?.reason))

    bobWs.terminate()
    aliceWs.terminate()
    awareness.destroy()
    bobDoc.destroy()
    await srv.close()
  } finally {
    console.warn = origWarn
    rmSync(dir, { recursive: true, force: true })
  }
})
