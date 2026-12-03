import { useState } from 'react'
import { datasetName } from '../datasets.js'

export function Publish({ dashboard }) {
  const [published, setPublished] = useState(false)
  return (
    <section className="panel-content">
      <h2>Review dashboard</h2>
      <dl className="summary">
        <dt>Dataset</dt><dd>{datasetName(dashboard.meta.dataset)}</dd>
        <dt>Widgets</dt><dd>{dashboard.widgets.length}</dd>
        <dt>Applied filters</dt><dd>{dashboard.widgets.filter(widget => widget.config.filter).length}</dd>
      </dl>
      <button className="primary" onClick={() => setPublished(true)}>Publish</button>
      {published && <p role="status">Dashboard confirmed in this browser.</p>}
    </section>
  )
}
