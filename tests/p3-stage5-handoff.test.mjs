import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createStateSyncServer } from '../server/src/app.js'

async function startTempServer(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-p3s5-'))
  const srv = await createStateSyncServer({ directory: dir, ...opts })
  await new Promise(resolve => srv.server.listen(0, '127.0.0.1', resolve))
  const { port } = srv.server.address()
  return {
    ...srv,
    dir,
    baseUrl: `http://127.0.0.1:${port}`,
    async teardown() {
      await srv.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('Phase 3 Stage 5: handoff code high-entropy, expiry, single-use, concurrent atomic redemption, and access gate', async () => {
  const staticDir = mkdtempSync(join(tmpdir(), 'statesync-p3s5-static-'))
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>StateSync Demo</title>')

  const srv = await startTempServer({
    staticDir,
    handoffTtlMs: 80,
    accessGate: 'secret-gate-key',
  })

  try {
    // Same-origin static serving
    const htmlRes = await fetch(`${srv.baseUrl}/?demo=1`)
    assert.equal(htmlRes.status, 200)
    assert.match(await htmlRes.text(), /StateSync Demo/)

    // Access gate blocks passwordless login without gate key
    const blockedLogin = await fetch(`${srv.baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'alice' }),
    })
    assert.equal(blockedLogin.status, 403)

    const loginRes = await fetch(`${srv.baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-Gate': 'secret-gate-key' },
      body: JSON.stringify({ userId: 'alice' }),
    })
    assert.equal(loginRes.status, 200)
    const alice = await loginRes.json()

    // Issue handoff code and verify high entropy (>= 24 chars base64url)
    const h1Res = await fetch(`${srv.baseUrl}/handoff`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dashboardId: 'studio', deviceId: 'dev-src' }),
    })
    assert.equal(h1Res.status, 200)
    const h1 = await h1Res.json()
    assert.ok(h1.code.length >= 32)

    // Two concurrent redemptions: exactly one succeeds!
    const [r1, r2] = await Promise.all([
      fetch(`${srv.baseUrl}/handoff/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: h1.code }),
      }),
      fetch(`${srv.baseUrl}/handoff/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: h1.code }),
      }),
    ])
    const statuses = [r1.status, r2.status].sort((a, b) => a - b)
    assert.deepEqual(statuses, [200, 404])
    const successBody = r1.status === 200 ? await r1.json() : await r2.json()
    assert.equal(successBody.userId, 'alice')
    assert.ok(successBody.token)

    // Reused code rejected
    const reuseRes = await fetch(`${srv.baseUrl}/handoff/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: h1.code }),
    })
    assert.equal(reuseRes.status, 404)

    // Expired code rejected with 410
    const h2Res = await fetch(`${srv.baseUrl}/handoff`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dashboardId: 'studio', deviceId: 'dev-src' }),
    })
    const h2 = await h2Res.json()
    await new Promise(r => setTimeout(r, 120))
    const expiredRes = await fetch(`${srv.baseUrl}/handoff/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: h2.code }),
    })
    assert.equal(expiredRes.status, 410)
  } finally {
    await srv.teardown()
    rmSync(staticDir, { recursive: true, force: true })
  }
})
