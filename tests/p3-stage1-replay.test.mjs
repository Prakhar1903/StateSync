import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as Y from 'yjs'
import { createDocumentState } from '../packages/statesync-core/src/documentState.js'
import { createEventLog } from '../packages/statesync-core/src/eventLog.js'
import { createConflictController } from '../packages/statesync-core/src/conflicts.js'
import { createSessionState } from '../packages/statesync-core/src/sessionState.js'
import { buildReplayTimeline } from '../packages/statesync-core/src/replay.js'
import { createStateSyncServer } from '../server/src/app.js'

test('Phase 3 Stage 1: pure replay reducer, committedSeq ordering, concurrent conflict + resolution, and deleteWidget', () => {
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  const logDoc = new Y.Doc()
  const sessDoc = new Y.Doc()

  const evA = createEventLog(() => logDoc, 'alice', 'dev-A', () => true)
  const evB = createEventLog(() => logDoc, 'alice', 'dev-B', () => true)
  const stateA = createDocumentState(docA, evA.logEvent, () => true, 'dev-A')
  const stateB = createDocumentState(docB, evB.logEvent, () => true, 'dev-B')
  const sessApi = createSessionState(sessDoc, 'studio', 'dev-A')

  stateA.chooseDataset('sales')
  const w1 = stateA.addWidget('chart')
  const w2 = stateA.addWidget('kpi')
  stateA.moveWidget(w1, 100, 120)
  stateA.editWidget(w1, { title: 'Sales A', filter: 'region = West' })

  // Sync docA -> docB
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))

  // Concurrent offline edits to same field (w1.title)
  stateA.editWidget(w1, { title: 'Offline Title A' })
  stateB.editWidget(w1, { title: 'Offline Title B' })
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))
  Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB))

  // Before conflict resolution, replay state at latest frame must already match Yjs state
  const commitMeta = {}
  logDoc.getArray('events').toJSON().forEach((ev, idx) => {
    commitMeta[ev.id] = { seq: idx + 1, committedAt: ev.t }
  })

  const preResolveTimeline = buildReplayTimeline({
    sharedEvents: logDoc.getArray('events').toJSON(),
    commitMeta,
    sessionEvents: sessApi.getSessionHistory(),
    currentDeviceId: 'dev-A',
  })
  const preLastDash = preResolveTimeline.frames[preResolveTimeline.frames.length - 1].dashboard
  assert.deepEqual(preLastDash, stateA.read())

  // Resolve conflict using 'theirs' on A and delete w2
  const ctrlA = createConflictController({ getDoc: () => docA, deviceId: 'dev-A', logEvent: evA.logEvent, canEdit: () => true })
  const conflicts = ctrlA.getConflicts()
  assert.equal(conflicts.length, 1)
  ctrlA.resolveConflict(conflicts[0].conflictId, 'theirs')
  stateA.deleteWidget(w2)

  // Private session actions + resume marker
  sessApi.setSession({ workflowStep: 3, selectedWidgetId: w1, canvasScroll: { x: 40, y: 60 } }, { touchActivity: true })
  sessApi.setDraftField(w1, 'filter', 'month = Jan', { committedValue: 'region = West' })
  sessApi.recordResumeMarker({
    workflowStep: 3,
    selectedWidgetId: w1,
    canvasScroll: { x: 40, y: 60 },
    drafts: { [w1]: { filter: 'month = Jan' } },
    draftFocus: { widgetId: w1, field: 'filter' },
    lastDeviceId: 'dev-B',
    lastDeviceLabel: 'Device B',
  })

  logDoc.getArray('events').toJSON().forEach((ev, idx) => {
    commitMeta[ev.id] = { seq: idx + 1, committedAt: ev.t }
  })

  const timeline = buildReplayTimeline({
    sharedEvents: logDoc.getArray('events').toJSON(),
    commitMeta,
    sessionEvents: sessApi.getSessionHistory(),
    currentDeviceId: 'dev-A',
  })

  const lastShared = timeline.frames[timeline.frames.length - 1].dashboard
  assert.deepEqual(lastShared, stateA.read())
  assert.equal(lastShared.widgets.length, 1)
  assert.equal(lastShared.widgets[0].title, 'Offline Title B')
  assert.ok(timeline.frames.some(f => f.markers.includes('conflict')))
  assert.ok(timeline.frames.some(f => f.markers.includes('resume')))

  // Viewer cannot delete widget
  const viewerState = createDocumentState(docA, () => null, () => false, 'dev-viewer')
  assert.equal(viewerState.deleteWidget(w1), false)
  assert.equal(stateA.read().widgets.length, 1)

  ctrlA.destroyConflicts()
  docA.destroy()
  docB.destroy()
  logDoc.destroy()
  sessDoc.destroy()
})

test('Phase 3 Stage 1: existing Phase 1/2 dashboard gets checkpoint at legacy cursor and labels older history incomplete', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-p3s1-existing-'))
  const legacyDashboard = new Y.Doc()
  const legacyLog = new Y.Doc()
  try {
    const legacyState = createDocumentState(legacyDashboard, (op, payload) => {
      const { dashboardUpdate, ...legacyPayload } = payload
      legacyLog.getArray('events').push([{ op, payload: legacyPayload }])
    })
    legacyState.chooseDataset('sales')
    legacyState.addWidget('chart')
    writeFileSync(join(dir, 'dashboard-studio.bin'), Y.encodeStateAsUpdate(legacyDashboard))
    writeFileSync(join(dir, 'log-studio.bin'), Y.encodeStateAsUpdate(legacyLog))
    const srv = await createStateSyncServer({ directory: dir })
    const logRoom = await srv.store.open('log:studio')
    const dashRoom = await srv.store.open('dashboard:studio')

    const replayMeta = logRoom.doc.getMap('replayMeta').toJSON()
    assert.ok(replayMeta.checkpoint.dashboardUpdate instanceof Uint8Array)
    assert.equal(replayMeta.checkpoint.hasLegacyHistory, true)
    assert.equal(replayMeta.checkpoint.cursorIndex, 2)
    assert.equal(replayMeta.checkpoint.checkpointState.widgets.length, 1)
    assert.equal(replayMeta.checkpoint.checkpointState.meta.dataset, 'sales')

    const timeline = buildReplayTimeline({
      checkpoint: replayMeta.checkpoint,
      sharedEvents: logRoom.doc.getArray('events').toJSON(),
      commitMeta: logRoom.doc.getMap('commitMeta').toJSON(),
      sessionEvents: [],
    })
    assert.equal(timeline.hasLegacyHistory, true)
    assert.equal(timeline.legacyCount, 2)
    assert.deepEqual(timeline.frames[0].dashboard, {
      meta: dashRoom.doc.getMap('meta').toJSON(),
      widgets: dashRoom.doc.getArray('widgets').toJSON(),
    })

    await srv.close()
  } finally {
    legacyDashboard.destroy()
    legacyLog.destroy()
    rmSync(dir, { recursive: true, force: true })
  }
})


test('Replay preserves Yjs dependencies when shared log events arrive out of order', () => {
  const dashboard = new Y.Doc()
  const events = []
  const state = createDocumentState(dashboard, (op, payload) => {
    events.push({ id: op, op, payload, schemaVersion: 3 })
  })
  const checkpoint = { dashboardUpdate: Y.encodeStateAsUpdate(dashboard) }
  const id = state.addWidget('chart')
  state.editWidget(id, { title: 'Edited before the creation event arrived' })

  const timeline = buildReplayTimeline({
    checkpoint,
    sharedEvents: events.toReversed(),
    commitMeta: { editWidget: { seq: 1 }, addWidget: { seq: 2 } },
  })

  assert.deepEqual(timeline.frames.at(-1).dashboard, state.read())
  dashboard.destroy()
})
