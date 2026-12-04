function fmtMs(value) {
  if (value === null || value === undefined) return 'No data'
  return `${value} ms`
}

function fmtSummary(summary) {
  if (!summary || summary.count === 0) return 'No data'
  return `${summary.latest} ms (avg ${summary.avg} ms · p95 ${summary.p95} ms · n=${summary.count})`
}

function Sparkline({ samples }) {
  if (!samples || samples.length < 2) {
    return <span className="sparkline-empty">No data</span>
  }
  const width = 160
  const height = 32
  const vals = samples.map(s => s.ms)
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const span = Math.max(1, max - min)
  const points = vals.map((v, i) => {
    const x = (i / (vals.length - 1)) * (width - 4) + 2
    const y = height - 4 - ((v - min) / span) * (height - 8)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')

  return (
    <svg className="sparkline" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label="Server RTT 60s sparkline">
      <polyline fill="none" stroke="#4056d6" strokeWidth="2" points={points} />
    </svg>
  )
}

export function MetricsPanel({ metrics, onReset, onExport }) {
  if (!metrics) return null
  const { rtt, socketCatchUp, queueDrain, offline, remoteUpdatesApplied, conflicts, resumeRender, stressReport } = metrics

  function handleExport() {
    const json = onExport()
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `statesync-metrics-${Date.now()}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="metrics-panel" role="region" aria-label="Sync and recovery metrics">
      <div className="metrics-head">
        <div className="metrics-rtt-box">
          <div>
            <strong>Server RTT (unsimulated · 60s window)</strong>
            <p className="metrics-rtt-line">
              {rtt.count === 0 ? 'No data' : `Latest ${rtt.latest} ms · Avg ${rtt.avg} ms · p95 ${rtt.p95} ms`}
            </p>
          </div>
          <Sparkline samples={rtt.samples} />
        </div>
        <div className="metrics-actions">
          <button type="button" className="secondary" onClick={handleExport}>Export JSON</button>
          <button type="button" className="secondary" onClick={onReset}>Reset</button>
        </div>
      </div>

      <dl className="metrics-grid">
        <div>
          <dt>Socket catch-up</dt>
          <dd>{fmtSummary(socketCatchUp)}</dd>
        </div>
        <div>
          <dt>Durable queue drain</dt>
          <dd>{fmtSummary(queueDrain)}</dd>
        </div>
        <div>
          <dt>Offline duration</dt>
          <dd>
            {offline.totalOfflineMs === 0 && !offline.currentlyOffline
              ? 'No data'
              : `${offline.totalOfflineMs} ms total${offline.lastOfflineMs !== null ? ` (last ${offline.lastOfflineMs} ms)` : ''}`}
          </dd>
        </div>
        <div>
          <dt>Offline actions (unique)</dt>
          <dd>
            {offline.uniqueActionsQueued === 0
              ? 'No data'
              : `${offline.uniqueActionsAcked} acked / ${offline.uniqueActionsQueued} queued`}
          </dd>
        </div>
        <div>
          <dt>Remote doc updates</dt>
          <dd>{remoteUpdatesApplied === 0 ? 'No data' : remoteUpdatesApplied}</dd>
        </div>
        <div>
          <dt>Conflicts</dt>
          <dd>
            {conflicts.detected === 0 && conflicts.resolved === 0
              ? 'No data'
              : `${conflicts.resolved} resolved / ${conflicts.detected} detected`}
          </dd>
        </div>
        <div>
          <dt>Resume-to-render</dt>
          <dd>{fmtSummary(resumeRender)}</dd>
        </div>
        <div>
          <dt>Latest stress report</dt>
          <dd>
            {stressReport
              ? `Seed ${stressReport.seed} · ${stressReport.lostEdits} lost edits · ${new Date(stressReport.runAt).toLocaleString()}`
              : 'No data'}
          </dd>
        </div>
      </dl>
    </div>
  )
}
