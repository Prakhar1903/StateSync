import assert from 'node:assert/strict'
import test from 'node:test'
import { createMetricsTracker } from '../packages/statesync-core/src/metrics.js'

test('Phase 3 Stage 3: metrics tracker summarizes RTT, actions, conflicts, resume, and resets cleanly', async () => {
  let effectiveOnline = true
  const m = createMetricsTracker({
    httpOrigin: 'http://127.0.0.1:1',
    getEffectiveOnline: () => effectiveOnline,
  })

  // Empty metrics show null / 0 ("No data")
  let snap = m.getMetrics()
  assert.equal(snap.rtt.count, 0)
  assert.equal(snap.socketCatchUp.count, 0)
  assert.equal(snap.queueDrain.count, 0)
  assert.equal(snap.resumeRender.count, 0)
  assert.equal(snap.stressReport, null)

  // Offline transition, unique offline actions (counted once across retries/batches), and ack
  effectiveOnline = false
  m.onEffectiveOnlineChange(false)
  m.recordActionQueued('act-1', true)
  m.recordActionQueued('act-1', true) // duplicate retry/batch must count once
  m.recordActionQueued('act-2', true)
  await new Promise(r => setTimeout(r, 25))
  effectiveOnline = true
  m.onEffectiveOnlineChange(true)
  m.recordSocketSynced()
  m.recordQueueDrainStart()
  m.recordActionAcked('act-1', 1)
  m.recordActionAcked('act-2', 0)
  m.recordRemoteDocUpdate()
  m.recordConflicts([{ conflictId: 'c1' }, { conflictId: 'c1' }])
  m.recordConflictResolved('c1')
  m.markResumeStart()
  m.markResumeRendered()

  snap = m.getMetrics()
  assert.equal(snap.offline.uniqueActionsQueued, 2)
  assert.equal(snap.offline.uniqueActionsAcked, 2)
  assert.ok(snap.offline.totalOfflineMs >= 20)
  assert.equal(snap.socketCatchUp.count, 1)
  assert.equal(snap.queueDrain.count, 1)
  assert.equal(snap.remoteUpdatesApplied, 1)
  assert.equal(snap.conflicts.detected, 1)
  assert.equal(snap.conflicts.resolved, 1)
  assert.equal(snap.resumeRender.count, 1)

  const exported = JSON.parse(m.exportJson())
  assert.equal(exported.offline.uniqueActionsAcked, 2)

  m.reset()
  const afterReset = m.getMetrics()
  assert.equal(afterReset.offline.uniqueActionsQueued, 0)
  assert.equal(afterReset.socketCatchUp.count, 0)
  assert.equal(afterReset.queueDrain.count, 0)
  assert.equal(afterReset.conflicts.detected, 0)
  assert.equal(afterReset.resumeRender.count, 0)

  m.destroy()
})
