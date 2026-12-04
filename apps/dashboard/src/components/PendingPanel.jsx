export function PendingPanel({ open, actions, batchCount, onClose }) {
  if (!open) return null

  return (
    <section className="pending-panel" role="region" aria-label="Pending actions">
      <div className="pending-panel-header">
        <div>
          <h2>Pending actions</h2>
          <p>{actions.length} {actions.length === 1 ? 'action' : 'actions'} · {batchCount} durable {batchCount === 1 ? 'batch' : 'batches'}</p>
        </div>
        <button type="button" className="secondary" onClick={onClose}>Close</button>
      </div>
      {actions.length === 0 ? (
        <p className="muted">All actions have received durable server acknowledgements.</p>
      ) : (
        <ul className="pending-list">
          {actions.map(action => (
            <li key={action.actionId} className="pending-row" data-action-id={action.actionId}>
              <div className="pending-row-main">
                <strong>{action.description}</strong>
                <span className="pending-time">
                  {action.t ? new Date(action.t).toLocaleTimeString() : 'Earlier session'}
                </span>
              </div>
              <div className="pending-row-meta">
                <span>
                  {action.remainingBatches} of {action.totalBatches} {action.totalBatches === 1 ? 'batch' : 'batches'} ({action.remainingRooms.map(r => r.split(':')[0]).join(', ')})
                </span>
                {action.logEventId && (
                  <span className="pending-log-ref">Log #{action.logEventId.slice(0, 6)}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
