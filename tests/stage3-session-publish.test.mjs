import assert from 'node:assert/strict'
import test from 'node:test'
import * as Y from 'yjs'
import { createDocumentState } from '../packages/statesync-core/src/documentState.js'
import { createEventLog } from '../packages/statesync-core/src/eventLog.js'
import { createPublishController } from '../packages/statesync-core/src/publishState.js'
import {
  countDraftChanges,
  createSessionState,
  draftOrigin,
  normalizeSessionData,
} from '../packages/statesync-core/src/sessionState.js'

test('Stage 3: Phase 1 draft migration and independent title/filter drafts', () => {
  const legacy = normalizeSessionData(
    {
      dashboardId: 'studio',
      workflowStep: 3,
      selectedWidgetId: 'w1',
      draft: { widgetId: 'w1', field: 'filter', value: 'region = West' },
    },
    'studio',
  )
  assert.deepEqual(legacy.drafts, { w1: { filter: 'region = West' } })
  assert.deepEqual(legacy.draftFocus, { widgetId: 'w1', field: 'filter' })
  assert.equal(legacy.inProgress, true)
  assert.equal(countDraftChanges(legacy.drafts), 1)

  const sessionDoc = new Y.Doc()
  const origins = []
  sessionDoc.on('update', (_u, origin) => origins.push(origin))
  const api = createSessionState(sessionDoc, 'studio', 'dev-alice-1')

  api.setDraftField('w1', 'title', 'Updated Title', { committedValue: 'Trend chart' })
  api.setDraftField('w1', 'filter', 'month = Jan', { committedValue: '' })
  assert.equal(origins.every(o => o === draftOrigin), true)

  const afterDrafts = api.getSession()
  assert.equal(afterDrafts.drafts.w1.title, 'Updated Title')
  assert.equal(afterDrafts.drafts.w1.filter, 'month = Jan')
  assert.deepEqual(afterDrafts.draftFocus, { widgetId: 'w1', field: 'filter' })
  assert.equal(afterDrafts.inProgress, true)
  assert.equal(afterDrafts.lastDeviceId, 'dev-alice-1')
  assert.ok(afterDrafts.lastDeviceLabel)
  assert.ok(afterDrafts.lastActiveAt > 0)
  assert.equal(countDraftChanges(afterDrafts.drafts), 2)

  // Opening a second device / reading session preserves previous device metadata
  const secondDevice = new Y.Doc()
  Y.applyUpdate(secondDevice, Y.encodeStateAsUpdate(sessionDoc), 'remote')
  const secondApi = createSessionState(secondDevice, 'studio', 'dev-alice-2')
  const fromB = secondApi.getSession()
  assert.equal(fromB.lastDeviceId, 'dev-alice-1')
  assert.equal(fromB.lastActiveAt, afterDrafts.lastActiveAt)

  api.clearWidgetDrafts('w1')
  const cleared = api.getSession()
  assert.deepEqual(cleared.drafts, {})
  assert.equal(cleared.draftFocus, null)

  sessionDoc.destroy()
  secondDevice.destroy()
})

test('Stage 3: Publish checkpoints validate -> snapshot -> confirm are idempotent', () => {
  const doc = new Y.Doc()
  const sessionDoc = new Y.Doc()
  const logDoc = new Y.Doc()
  const { log, logEvent } = createEventLog(logDoc, 'alice', 'dev-1', () => true)
  const docApi = createDocumentState(doc, logEvent, () => true)
  const sessionApi = createSessionState(sessionDoc, 'studio', 'dev-1')
  const pub = createPublishController({
    doc,
    getSession: sessionApi.getSession,
    setSession: sessionApi.setSession,
    logEvent,
    canEdit: () => true,
  })

  // Validate fails with empty dashboard
  const emptyCheck = pub.runPublishCheckpoint('validate')
  assert.equal(emptyCheck.ok, false)

  docApi.chooseDataset('sales')
  const wid = docApi.addWidget('chart')
  assert.ok(wid)

  const v1 = pub.runPublishCheckpoint('validate')
  assert.equal(v1.ok, true)
  assert.equal(v1.step, 'validate')
  assert.equal(sessionApi.getSession().pendingAction.nextStep, 'snapshot')
  assert.equal(sessionApi.getSession().inProgress, true)
  const attemptId = sessionApi.getSession().pendingAction.id

  // Retrying validate cannot repeat it
  const vRetry = pub.runPublishCheckpoint('validate')
  assert.equal(vRetry.ok, true)
  assert.equal(vRetry.skipped, true)
  assert.equal(sessionApi.getSession().pendingAction.id, attemptId)

  const logLenBeforeSnap = log.length
  const s1 = pub.runPublishCheckpoint('snapshot')
  assert.equal(s1.ok, true)
  assert.equal(s1.step, 'snapshot')
  assert.equal(sessionApi.getSession().pendingAction.nextStep, 'confirm')
  assert.ok(sessionApi.getSession().pendingAction.completed.snapshot.snapshotId)
  assert.equal(log.length, logLenBeforeSnap + 1)

  // Retrying snapshot cannot repeat it
  const sRetry = pub.runPublishCheckpoint('snapshot')
  assert.equal(sRetry.ok, true)
  assert.equal(sRetry.skipped, true)
  assert.equal(log.length, logLenBeforeSnap + 1)

  // The live dashboard can change while confirmation is pending.
  docApi.chooseDataset('traffic')
  docApi.addWidget('table')
  docApi.editWidget(wid, { filter: 'region = West' })

  const c1 = pub.runPublishCheckpoint('confirm')
  assert.equal(c1.ok, true)
  assert.equal(c1.step, 'confirm')
  assert.equal(sessionApi.getSession().pendingAction, null)
  assert.equal(sessionApi.getSession().inProgress, false)
  assert.equal(sessionApi.getSession().lastPublished.id, attemptId)
  const { snapshotId } = s1.attempt.completed.snapshot
  assert.equal(c1.lastPublished.snapshotId, snapshotId)
  assert.equal(c1.lastPublished.dataset, 'sales')
  assert.equal(c1.lastPublished.widgetCount, 1)
  assert.equal(c1.lastPublished.filterCount, 0)
  const confirmEvent = log.get(log.length - 1)
  assert.equal(confirmEvent.op, 'publishConfirm')
  assert.deepEqual(confirmEvent.payload, { publishId: attemptId, snapshotId, dataset: 'sales', widgetCount: 1 })

  doc.destroy()
  sessionDoc.destroy()
  logDoc.destroy()
})
