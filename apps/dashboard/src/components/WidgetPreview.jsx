import { sampleData } from '../datasets.js'

export function WidgetPreview({ type, dataset, filter }) {
  const { rows, metric, format } = sampleData(dataset, filter)
  if (!rows.length) return <p className="no-results">No matching records</p>
  if (type === 'kpi') {
    return (
      <div className="metric">
        <span>{metric}</span>
        <strong>{format(rows.reduce((total, row) => total + row.value, 0))}</strong>
      </div>
    )
  }
  if (type === 'table') {
    return (
      <table className="records">
        <thead><tr><th>Month</th><th>Region</th><th>{metric}</th></tr></thead>
        <tbody>{rows.slice(0, 3).map(row => (
          <tr key={row.month}><td>{row.month}</td><td>{row.region}</td><td>{format(row.value)}</td></tr>
        ))}</tbody>
      </table>
    )
  }
  const maximum = Math.max(...rows.map(row => row.value))
  return (
    <div className="chart" role="img" aria-label={`${metric} by month: ${rows.map(row => `${row.month} ${format(row.value)}`).join(', ')}`}>
      {rows.map(row => (
        <div className="chart-column" key={row.month}>
          <span className="bar" style={{ height: `${row.value / maximum * 100}%` }} title={format(row.value)} />
          <span>{row.month}</span>
        </div>
      ))}
    </div>
  )
}
