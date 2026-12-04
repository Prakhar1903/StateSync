export function StatusBar({
  online,
  synced,
  pendingActionsCount = 0,
  pendingBatchesCount = 0,
  pendingOpen = false,
  onTogglePending,
  role,
  canEdit,
  conflictCount = 0,
}) {
  return (
    <div className="status-bar" role="status" aria-label="Sync status">
      {conflictCount > 0 && (
        <span className="conflict-status-badge" aria-label={`${conflictCount} conflicts`}>
          {conflictCount} {conflictCount === 1 ? 'conflict' : 'conflicts'}
        </span>
      )}
      {role === 'viewer' && <span className="view-only-badge">View only</span>}
      {role !== 'viewer' && !canEdit && (
        <span className="view-only-badge">{online ? 'Checking access' : 'Read only (offline)'}</span>
      )}
      <span className={online ? 'status-dot online' : 'status-dot'} />
      <span>{online ? 'Online' : 'Offline'} · {synced ? 'Synced' : 'Syncing'}</span>
      <button
        type="button"
        className="pending pending-btn"
        aria-expanded={pendingOpen}
        onClick={onTogglePending}
      >
        {pendingActionsCount} pending
        {pendingBatchesCount !== pendingActionsCount && ` (${pendingBatchesCount} batches)`}
      </button>
    </div>
  )
}
