import assert from 'node:assert/strict'
import test from 'node:test'
import * as Y from 'yjs'
import { createEventLog } from '../packages/statesync-core/src/eventLog.js'
import { buildRecoverySummary, createRecoveryController } from '../packages/statesync-core/src/recovery.js'
import { createSessionState } from '../packages/statesync-core/src/sessionState.js'

test('Stage 4: recovery summary detects same vs different device and draft count', () => {
  const sessionDoc = new Y.Doc()
  const api = createSessionState(sessionDoc, 'studio', 'device-A')
  api.setSession({ workflowStep: 3, selectedWidgetId: 'w1', canvasScroll: { x: 100, y: 50 } })
  api.setDraftField('w1', 'title', 'New Title', { committedValue: 'Old Title' })
  api.setDraftField('w1', 'filter', 'region = West', { committedValue: '' })

  const same = buildRecoverySummary(api.getSession(), 'device-A')
  assert.equal(same.sameDevice, true)
  assert.equal(same.differentDevice, false)
  assert.equal(same.draftCount, 2)
  assert.equal(same.workflowStep, 3)

  const diff = buildRecoverySummary(api.getSession(), 'device-B')
  assert.equal(diff.sameDevice, false)
  assert.equal(diff.differentDevice, true)
  assert.equal(diff.draftCount, 2)
  assert.equal(diff.lastDeviceId, 'device-A')

  sessionDoc.destroy()
})

test('Stage 4: resume produces zero user-action events and Start fresh clears recovery while surviving reload', () => {
  const sessionDoc = new Y.Doc()
  const logDoc = new Y.Doc()
  const { log } = createEventLog(logDoc, 'alice', 'device-B', () => true)
  const sessionApi = createSessionState(sessionDoc, 'studio', 'device-B')

  // Simulate synced state from device-A
  sessionApi.setSession({
    dashboardId: 'studio',
    workflowStep: 4,
    selectedWidgetId: 'w1',
    canvasScroll: { x: 120, y: 80 },
    lastDeviceId: 'device-A',
    lastDeviceLabel: 'Chrome on Linux (devA)',
    lastActiveAt: Date.now() - 1000,
    inProgress: true,
    drafts: { w1: { title: 'My Title', filter: 'region = East' } },
    draftFocus: { widgetId: 'w1', field: 'title' },
    pendingAction: { id: 'pub-1', type: 'publish', nextStep: 'snapshot', completed: { validate: { valid: true } } },
  })

  const rec = createRecoveryController({
    session: sessionDoc,
    getSession: sessionApi.getSession,
    setSession: sessionApi.setSession,
    dashboardId: 'studio',
    deviceId: 'device-B',
  })

  const captured = rec.captureRecovery()
  assert.equal(captured.differentDevice, true)
  assert.equal(captured.draftCount, 2)
  assert.equal(captured.pendingAction.nextStep, 'snapshot')

  const logLengthBefore = log.length
  const resumed = rec.resumeRecovery()
  assert.equal(resumed.workflowStep, 4)
  assert.equal(resumed.pendingAction.nextStep, 'snapshot')
  assert.equal(log.length, logLengthBefore)
  assert.equal(rec.getRecovery(), null)

  // Now capture again and click Start fresh
  rec.captureRecovery()
  assert.ok(rec.getRecovery())
  rec.startFresh()
  assert.equal(rec.getRecovery(), null)

  // Reload simulation: re-capture from persisted sessionDoc must return null
  const recAfterReload = createRecoveryController({
    session: sessionDoc,
    getSession: sessionApi.getSession,
    setSession: sessionApi.setSession,
    dashboardId: 'studio',
    deviceId: 'device-B',
  })
  assert.equal(recAfterReload.captureRecovery(), null)

  sessionDoc.destroy()
  logDoc.destroy()
})
