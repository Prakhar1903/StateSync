export function StatusBar({
  online,
  realOnline = true,
  simulated = false,
  simulatedMode = 'online',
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
      {simulated && (
        <span className="simulated-badge" aria-label={`Simulated ${simulatedMode} mode`}>
          Simulated · {simulatedMode}
        </span>
      )}
      {conflictCount > 0 && (
        <span className="conflict-status-badge" aria-label={`${conflictCount} conflicts`}>
          {conflictCount} {conflictCount === 1 ? 'conflict' : 'conflicts'}
        </span>
      )}
      {role === 'viewer' && <span className="view-only-badge">View only</span>}
      {role !== 'viewer' && !canEdit && <span className="view-only-badge">Read only (offline)</span>}
      <span className={online ? 'status-dot online' : 'status-dot'} />
      <span>
        {online ? 'Online' : (realOnline ? 'Offline' : 'Offline (Disconnected)')} · {synced ? 'Synced' : 'Syncing'}
      </span>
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
