export function NotAppliedPanel({ items, onDismiss }) {
  if (!items?.length) return null

  return (
    <section className="not-applied-panel" role="alert" aria-label="Not applied edits">
      <div className="not-applied-header">
        <div>
          <h2>Not applied ({items.length})</h2>
          <p>
            {items.length} {items.length === 1 ? 'action was' : 'actions were'} not applied because your role changed to View only before upload.
          </p>
        </div>
        <button type="button" className="secondary" onClick={() => onDismiss()}>Dismiss all</button>
      </div>
      <ul className="not-applied-list">
        {items.map(item => (
          <li key={item.id} className="not-applied-row">
            <div className="not-applied-row-main">
              <strong>{item.description}</strong>
              {item.proposal?.title && (
                <span className="not-applied-proposal">Proposed title: “{item.proposal.title}”</span>
              )}
              {typeof item.proposal?.filter === 'string' && item.proposal.filter !== '' && (
                <span className="not-applied-proposal">Proposed filter: “{item.proposal.filter}”</span>
              )}
            </div>
            <button type="button" className="secondary" onClick={() => onDismiss(item.id)}>Dismiss</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
