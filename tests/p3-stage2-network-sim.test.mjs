import assert from 'node:assert/strict'
import test from 'node:test'
import { createNetworkSimulator } from '../packages/statesync-core/src/networkSim.js'

test('Phase 3 Stage 2: simulator modes, cancellation, seeded flaky, and real disconnect precedence', async () => {
  const sim = createNetworkSimulator()
  assert.equal(sim.getState().mode, 'online')
  assert.equal(sim.getState().simulated, false)
  assert.equal(sim.isEffectiveOnline(), true)

  // Offline mode rejects fetch immediately without hitting network
  sim.setConfig({ mode: 'offline' })
  assert.equal(sim.getState().simulated, true)
  assert.equal(sim.isEffectiveOnline(), false)
  await assert.rejects(() => sim.simulatedFetch('http://127.0.0.1:1/never'), /offline/i)

  // Slow mode adds delay to sends and responses, and cancels on mode change
  sim.setConfig({ mode: 'slow', slowDelayMs: 120, slowJitterMs: 0 })
  assert.equal(sim.getState().simulated, true)
  assert.equal(sim.isEffectiveOnline(), true)

  const origFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(null, { status: 204 })
  try {
    const t0 = Date.now()
    const res = await sim.simulatedFetch('http://127.0.0.1:1/durable/test')
    const elapsed = Date.now() - t0
    assert.equal(res.status, 204)
    assert.ok(elapsed >= 220, `Expected slow send+response >= 220ms, got ${elapsed}ms`)

    // Cancellation on mode change mid-flight
    const inflight = sim.simulatedFetch('http://127.0.0.1:1/durable/test')
    sim.setConfig({ mode: 'offline' })
    await assert.rejects(() => inflight, /abort/i)
  } finally {
    globalThis.fetch = origFetch
  }

  // Seeded Flaky starts offline and alternates deterministically
  const origSetTimeout = globalThis.setTimeout
  const delays = []
  globalThis.setTimeout = (fn, ms, ...args) => {
    delays.push(ms)
    return origSetTimeout(fn, ms, ...args)
  }
  try {
    sim.setConfig({ mode: 'flaky', flakySeed: 123 })
    assert.equal(sim.getState().simulated, true)
    assert.equal(sim.isEffectiveOnline(), false)
    assert.equal(delays.length, 1)
    assert.ok(delays[0] >= 3000 && delays[0] <= 8000, `Flaky interval ${delays[0]} outside [3000, 8000]`)
  } finally {
    globalThis.setTimeout = origSetTimeout
  }

  // Real disconnect takes precedence over simulated Online
  const origNav = globalThis.navigator
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: false },
    configurable: true,
  })
  try {
    sim.setConfig({ mode: 'online' })
    assert.equal(sim.isEffectiveOnline(), false)
    assert.equal(sim.getState().realOnline, false)
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: origNav,
      configurable: true,
    })
  }

  sim.destroy()
})
