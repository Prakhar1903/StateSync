import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileSharedActions } from '../packages/statesync-core/src/reconcile.js'

test('Stage 7: reconcileSharedActions distinguishes receipted edits from genuinely rejected actions', () => {
  const sharedBatches = [
    { id: 1, room: 'dashboard:studio', actionId: 'act-accepted' },
    { id: 2, room: 'log:studio', actionId: 'act-accepted' },
    { id: 3, room: 'dashboard:studio', actionId: 'act-rejected' },
    { id: 4, room: 'log:studio', actionId: 'act-rejected' },
  ]
  const actionsById = new Map([
    ['act-accepted', { actionId: 'act-accepted', op: 'editWidget', description: 'Accepted edit', proposal: { title: 'Saved' } }],
    ['act-rejected', { actionId: 'act-rejected', op: 'editWidget', description: 'Rejected edit', proposal: { title: 'Proposed' } }],
  ])
  const receipts = {
    'act-accepted': { userId: 'alice', rooms: ['dashboard:studio', 'log:studio'], persistedAt: 1000 },
  }

  const { acceptedActionIds, rejectedItems } = reconcileSharedActions({
    sharedBatches,
    actionsById,
    receipts,
    scope: '["alice","studio"]',
  })

  assert.deepEqual(acceptedActionIds, ['act-accepted'])
  assert.equal(rejectedItems.length, 1)
  assert.equal(rejectedItems[0].id, 'act-rejected')
  assert.equal(rejectedItems[0].proposal.title, 'Proposed')
})
