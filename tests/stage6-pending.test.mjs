import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as Y from 'yjs'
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
    close,
  }
}

test('Stage 6: server persists durable action receipts and idempotent retry clears action without duplication', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-s6-'))
  try {
    const srv = await startTempServer(dir)
    const loginRes = await fetch(`${srv.baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'alice' }),
    })
    const alice = await loginRes.json()

    const doc = new Y.Doc()
    doc.getArray('widgets').push([new Y.Map([['id', 'w1'], ['type', 'chart'], ['title', 'Chart 1']])])
    const update = Y.encodeStateAsUpdate(doc)

    // First upload persists update & receipt (simulating lost 204 before client sees it)
    const res1 = await fetch(`${srv.baseUrl}/durable/dashboard:studio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.token}`,
        'Content-Type': 'application/octet-stream',
        'X-StateSync-Action-Ids': JSON.stringify(['act-add-1']),
      },
      body: update,
    })
    assert.equal(res1.status, 204)

    // Retry same update & actionId (must remain idempotent: still 1 widget)
    const res2 = await fetch(`${srv.baseUrl}/durable/dashboard:studio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.token}`,
        'Content-Type': 'application/octet-stream',
        'X-StateSync-Action-Ids': JSON.stringify(['act-add-1']),
      },
      body: update,
    })
    assert.equal(res2.status, 204)

    const room = await srv.store.open('dashboard:studio')
    assert.equal(room.doc.getArray('widgets').length, 1)

    const receiptsRes = await fetch(`${srv.baseUrl}/durable/receipts?actions=act-add-1,act-missing`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    })
    assert.equal(receiptsRes.status, 200)
    const { receipts } = await receiptsRes.json()
    assert.ok(receipts['act-add-1'])
    assert.deepEqual(receipts['act-add-1'].rooms, ['dashboard:studio'])
    assert.equal(receipts['act-missing'], undefined)

    const persistedFile = JSON.parse(readFileSync(join(dir, 'receipts.json'), 'utf8'))
    assert.ok(persistedFile['act-add-1'])

    doc.destroy()
    await srv.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
