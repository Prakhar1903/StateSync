import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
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

test('Stage 1: seeded users, signed tokens, role updates, invalid token rejection, restart persistence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-s1-'))
  try {
    let srv = await startTempServer(dir)

    // Verify users.json seeded on first startup
    const seeded = JSON.parse(readFileSync(join(dir, 'users.json'), 'utf8'))
    assert.equal(seeded.alice.role, 'editor')
    assert.equal(seeded.bob.role, 'viewer')
    assert.equal(seeded.carol.role, 'admin')

    // Login each seeded user
    async function login(userId) {
      const res = await fetch(`${srv.baseUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      })
      assert.equal(res.status, 200)
      return res.json()
    }

    const alice = await login('alice')
    const bob = await login('bob')
    const carol = await login('carol')
    assert.equal(alice.role, 'editor')
    assert.equal(bob.role, 'viewer')
    assert.equal(carol.role, 'admin')

    // Unknown user login rejected
    const badLogin = await fetch(`${srv.baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'mallory' }),
    })
    assert.equal(badLogin.status, 401)

    // GET /me verifies tokens and returns roles
    for (const u of [alice, bob, carol]) {
      const meRes = await fetch(`${srv.baseUrl}/me`, {
        headers: { Authorization: `Bearer ${u.token}` },
      })
      assert.equal(meRes.status, 200)
      const me = await meRes.json()
      assert.equal(me.userId, u.userId)
      assert.equal(me.role, u.role)
      if (u.userId === 'carol') assert.ok(Array.isArray(me.users))
      else assert.equal(me.users, undefined)
    }

    // Invalid token rejected on /me, /admin/role, /durable, and WS
    const badMe = await fetch(`${srv.baseUrl}/me`, {
      headers: { Authorization: 'Bearer tampered.token' },
    })
    assert.equal(badMe.status, 401)

    const badDurable = await fetch(`${srv.baseUrl}/durable/dashboard:studio`, {
      method: 'POST',
      headers: { Authorization: 'Bearer bad.sig', 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array([0, 0]),
    })
    assert.equal(badDurable.status, 401)

    await assert.rejects(
      () => new Promise((resolve, reject) => {
        const ws = new WebSocket(`${srv.wsUrl}/dashboard:studio?token=invalid.token`)
        ws.on('open', () => { ws.close(); resolve() })
        ws.on('unexpected-response', (_req, res) => {
          ws.terminate()
          reject(new Error(`HTTP ${res.statusCode}`))
        })
        ws.on('error', reject)
      }),
      /401/
    )

    // Bob cannot change a role
    const bobRoleAttempt = await fetch(`${srv.baseUrl}/admin/role`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bob.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ userId: 'bob', role: 'admin' }),
    })
    assert.equal(bobRoleAttempt.status, 403)

    // Carol can change Alice's role
    const carolRoleChange = await fetch(`${srv.baseUrl}/admin/role`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${carol.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ userId: 'alice', role: 'viewer' }),
    })
    assert.equal(carolRoleChange.status, 200)
    const changed = await carolRoleChange.json()
    assert.equal(changed.userId, 'alice')
    assert.equal(changed.role, 'viewer')

    await srv.close()

    // Restart server against same directory; old tokens and updated role must survive
    srv = await startTempServer(dir)
    const aliceMeAfterRestart = await fetch(`${srv.baseUrl}/me`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    })
    assert.equal(aliceMeAfterRestart.status, 200)
    const aliceMeData = await aliceMeAfterRestart.json()
    assert.equal(aliceMeData.role, 'viewer')

    await srv.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
