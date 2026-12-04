const choices = [
  { type: 'kpi', symbol: '◈', title: 'KPI', detail: 'Highlight a key total' },
  { type: 'chart', symbol: '▥', title: 'chart', detail: 'Show changes over time' },
  { type: 'table', symbol: '▤', title: 'table', detail: 'Display sample records' },
]

export function AddWidgets({ readOnly, onAdd }) {
  return (
    <section className="panel-content">
      <h2>Widget library</h2>
      <div className="choice-list">
        {choices.map(({ type, symbol, title, detail }) => (
          <button className="choice widget-choice" key={type} type="button" disabled={readOnly} onClick={() => onAdd(type)}>
            <span className="choice-icon" aria-hidden="true">{symbol}</span>
            <span><strong>Add {title}</strong><small>{detail}</small></span>
          </button>
        ))}
      </div>
    </section>
  )
}
