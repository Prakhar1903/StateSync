export function StatusBar({ online, synced, pendingChanges }) {
  return (
    <div className="status-bar" role="status" aria-label="Sync status">
      <span className={online ? 'status-dot online' : 'status-dot'} />
      <span>{online ? 'Online' : 'Offline'} · {synced ? 'Synced' : 'Syncing'}</span>
      <span className="pending">{pendingChanges} pending</span>
    </div>
  )
}
