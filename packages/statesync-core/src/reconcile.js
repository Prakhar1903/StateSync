export function isSharedRoom(roomName) {
  return roomName.startsWith('dashboard:') || roomName.startsWith('log:')
}

export function fallbackActionForBatch(batch) {
  const room = batch.room || ''
  let description = 'Pending workspace change (Phase 1)'
  let op = 'legacyBatch'
  if (room.startsWith('dashboard:')) {
    description = 'Pending dashboard update (Phase 1)'
    op = 'legacyDashboard'
  } else if (room.startsWith('log:')) {
    description = 'Pending activity log entry (Phase 1)'
    op = 'legacyLog'
  } else if (room.startsWith('session:')) {
    description = 'Pending session update (Phase 1)'
    op = 'legacySession'
  }
  return {
    actionId: `legacy-${batch.id}`,
    op,
    description,
    t: batch.t || null,
    logEventId: null,
    proposal: null,
    legacy: true,
    rooms: [room],
    totalBatches: 1,
  }
}

export function reconcileSharedActions({
  sharedBatches,
  actionsById,
  receipts,
  existingRejectedIds = new Set(),
  scope,
}) {
  const byAction = new Map()
  for (const batch of sharedBatches) {
    const actionId = batch.actionId || `legacy-${batch.id}`
    if (!byAction.has(actionId)) byAction.set(actionId, [])
    byAction.get(actionId).push(batch)
  }

  const acceptedActionIds = []
  const rejectedItems = []

  for (const [actionId, actionBatches] of byAction.entries()) {
    const receipt = receipts[actionId]
    const requiredSharedRooms = [...new Set(actionBatches.map(b => b.room))]
    const fullyPersisted = Boolean(
      receipt && requiredSharedRooms.every(roomName => receipt.rooms?.includes(roomName)),
    )
    if (fullyPersisted) {
      acceptedActionIds.push(actionId)
      continue
    }
    if (!existingRejectedIds.has(actionId)) {
      const meta = actionsById.get(actionId) || fallbackActionForBatch(actionBatches[0])
      rejectedItems.push({
        id: actionId,
        scope,
        op: meta.op || 'edit',
        description: meta.description || 'Workspace edit',
        proposal: meta.proposal || null,
        rejectedAt: Date.now(),
        reason: 'Permissions changed to viewer before upload',
      })
    }
  }

  return { acceptedActionIds, rejectedItems }
}
