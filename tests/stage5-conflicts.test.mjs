import assert from 'node:assert/strict'
import test from 'node:test'
import * as Y from 'yjs'
import { createConflictController, detectConflicts } from '../packages/statesync-core/src/conflicts.js'
import { createDocumentState } from '../packages/statesync-core/src/documentState.js'
import { createEventLog } from '../packages/statesync-core/src/eventLog.js'

function syncPair(docA, docB) {
  const upA = Y.encodeStateAsUpdate(docA)
  const upB = Y.encodeStateAsUpdate(docB)
  Y.applyUpdate(docB, upA)
  Y.applyUpdate(docA, upB)
}

test('Stage 5: concurrent same-field edits create 1 stable conflict; different fields, moves, retries, and causal edits create 0', () => {
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  const logA = new Y.Doc()
  const logB = new Y.Doc()

  const evA = createEventLog(logA, 'alice', 'dev-A', () => true)
  const evB = createEventLog(logB, 'alice', 'dev-B', () => true)
  const stateA = createDocumentState(docA, evA.logEvent, () => true, 'dev-A')
  const stateB = createDocumentState(docB, evB.logEvent, () => true, 'dev-B')

  stateA.chooseDataset('sales')
  const wid = stateA.addWidget('chart')
  syncPair(docA, docB)

  // Moving widget does not create conflicts
  stateA.moveWidget(wid, 100, 120)
  stateB.moveWidget(wid, 240, 200)
  syncPair(docA, docB)
  assert.equal(detectConflicts(docA, 'dev-A').length, 0)
  assert.equal(detectConflicts(docB, 'dev-B').length, 0)

  // Editing different fields (title on A, filter on B) produces 0 conflicts
  stateA.editWidget(wid, { title: 'Sales Chart' })
  stateB.editWidget(wid, { filter: 'region = West' })
  syncPair(docA, docB)
  assert.equal(detectConflicts(docA, 'dev-A').length, 0)
  assert.equal(detectConflicts(docB, 'dev-B').length, 0)

  // Causal edit after seeing prior value produces 0 conflicts
  stateB.editWidget(wid, { title: 'Sales Chart v2' })
  syncPair(docA, docB)
  assert.equal(detectConflicts(docA, 'dev-A').length, 0)

  // Concurrent offline edits to title on A and B produce 1 stable conflict
  stateA.editWidget(wid, { title: 'Title from A' })
  stateB.editWidget(wid, { title: 'Title from B' })
  syncPair(docA, docB)

  const conflictsA = detectConflicts(docA, 'dev-A')
  const conflictsB = detectConflicts(docB, 'dev-B')
  assert.equal(conflictsA.length, 1)
  assert.equal(conflictsB.length, 1)
  assert.equal(conflictsA[0].conflictId, conflictsB[0].conflictId)
  assert.equal(conflictsA[0].mine.value, 'Title from A')
  assert.equal(conflictsA[0].theirs.value, 'Title from B')
  assert.equal(conflictsB[0].mine.value, 'Title from B')
  assert.equal(conflictsB[0].theirs.value, 'Title from A')
  assert.equal(conflictsA[0].mergedValue, conflictsB[0].mergedValue)

  // Test all three resolution buttons sequentially
  const ctrlA = createConflictController({ doc: docA, deviceId: 'dev-A', logEvent: evA.logEvent, canEdit: () => true })
  const ctrlB = createConflictController({ doc: docB, deviceId: 'dev-B', logEvent: evB.logEvent, canEdit: () => true })

  // 1) Resolve with 'mine' on A
  assert.equal(ctrlA.resolveConflict(conflictsA[0].conflictId, 'mine'), true)
  syncPair(docA, docB)
  assert.equal(ctrlA.getConflicts().length, 0)
  assert.equal(ctrlB.getConflicts().length, 0)
  assert.equal(stateB.read().widgets[0].title, 'Title from A')

  // 2) Fresh conflict resolved with 'theirs' on A
  stateA.editWidget(wid, { title: 'Round2 A' })
  stateB.editWidget(wid, { title: 'Round2 B' })
  syncPair(docA, docB)
  const c2 = ctrlA.getConflicts()
  assert.equal(c2.length, 1)
  assert.equal(ctrlA.resolveConflict(c2[0].conflictId, 'theirs'), true)
  syncPair(docA, docB)
  assert.equal(ctrlA.getConflicts().length, 0)
  assert.equal(ctrlB.getConflicts().length, 0)
  assert.equal(stateA.read().widgets[0].title, 'Round2 B')
  assert.equal(stateB.read().widgets[0].title, 'Round2 B')

  // 3) Fresh conflict resolved with 'merged' (even when widget value already matches mergedValue)
  stateA.editWidget(wid, { title: 'Round3 A' })
  stateB.editWidget(wid, { title: 'Round3 B' })
  syncPair(docA, docB)
  const c3 = ctrlB.getConflicts()
  assert.equal(c3.length, 1)
  const expectedMerged = c3[0].mergedValue
  assert.equal(ctrlB.resolveConflict(c3[0].conflictId, 'merged'), true)
  syncPair(docA, docB)
  assert.equal(ctrlA.getConflicts().length, 0)
  assert.equal(ctrlB.getConflicts().length, 0)
  assert.equal(stateA.read().widgets[0].title, expectedMerged)
  assert.equal(stateB.read().widgets[0].title, expectedMerged)

  ctrlA.destroyConflicts()
  ctrlB.destroyConflicts()
  docA.destroy()
  docB.destroy()
  logA.destroy()
  logB.destroy()
})
