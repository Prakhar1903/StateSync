export function ConflictPanel({ conflicts, readOnly, onResolve }) {
  if (!conflicts?.length) return null

  return (
    <section className="conflict-panel" role="region" aria-label="Field conflicts">
      <div className="conflict-header">
        <h2>Resolve field conflicts</h2>
        <span className="conflict-badge">{conflicts.length}</span>
      </div>
      <div className="conflict-list">
        {conflicts.map(conflict => (
          <article key={conflict.conflictId} className="conflict-card" data-conflict-id={conflict.conflictId}>
            <header className="conflict-card-head">
              <strong>{conflict.widgetTitle}</strong>
              <span className="conflict-field">{conflict.field}</span>
            </header>
            <div className="conflict-columns">
              <div className="conflict-col">
                <span className="conflict-col-label">This device</span>
                <p className="conflict-val">{conflict.mine.value === '' ? '(empty)' : String(conflict.mine.value)}</p>
                <button type="button" className="secondary" disabled={readOnly}
                  onClick={() => onResolve(conflict.conflictId, 'mine')}>
                  Use this device
                </button>
              </div>
              <div className="conflict-col">
                <span className="conflict-col-label">Other device</span>
                <p className="conflict-val">{conflict.theirs.value === '' ? '(empty)' : String(conflict.theirs.value)}</p>
                <button type="button" className="secondary" disabled={readOnly}
                  onClick={() => onResolve(conflict.conflictId, 'theirs')}>
                  Use other device
                </button>
              </div>
              <div className="conflict-col merged">
                <span className="conflict-col-label">Merged result</span>
                <p className="conflict-val">{conflict.mergedValue === '' ? '(empty)' : String(conflict.mergedValue)}</p>
                <button type="button" className="primary" disabled={readOnly}
                  onClick={() => onResolve(conflict.conflictId, 'merged')}>
                  Keep merged
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
