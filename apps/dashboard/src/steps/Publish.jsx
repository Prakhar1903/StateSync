import { useState } from 'react'
import { datasetName } from '../datasets.js'

const checkpointDefs = [
  { key: 'validate', label: 'Validate', cta: 'Validate' },
  { key: 'snapshot', label: 'Snapshot', cta: 'Create snapshot' },
  { key: 'confirm', label: 'Confirm', cta: 'Confirm publish' },
]

export function Publish({ dashboard, pendingAction, lastPublished, readOnly, onRunCheckpoint }) {
  const [error, setError] = useState(null)
  const activeAttempt = pendingAction?.type === 'publish' ? pendingAction : null
  const nextStep = activeAttempt?.nextStep || 'validate'
  const currentDef = checkpointDefs.find(step => step.key === nextStep) || checkpointDefs[0]

  function handleAction() {
    setError(null)
    const result = onRunCheckpoint(nextStep)
    if (result && !result.ok) {
      setError(result.error || 'Publish step failed')
    }
  }

  return (
    <section className="panel-content">
      <h2>Review dashboard</h2>
      <dl className="summary">
        <dt>Dataset</dt><dd>{datasetName(dashboard.meta.dataset)}</dd>
        <dt>Widgets</dt><dd>{dashboard.widgets.length}</dd>
        <dt>Applied filters</dt><dd>{dashboard.widgets.filter(widget => widget.config.filter).length}</dd>
      </dl>

      <ol className="publish-steps" aria-label="Publish checkpoints">
        {checkpointDefs.map((step, index) => {
          const done = activeAttempt?.completed?.[step.key]
          const isNext = !done && nextStep === step.key
          const statusLabel = done ? 'Done' : (isNext ? 'Next' : 'Pending')
          return (
            <li key={step.key} className={`publish-step ${done ? 'done' : isNext ? 'next' : ''}`}>
              <div className="publish-step-head">
                <strong>{index + 1}. {step.label}</strong>
                <span className="publish-step-state">{statusLabel}</span>
              </div>
              {done && step.key === 'validate' && (
                <small>{done.widgetCount} widgets · {done.filterCount} filters checked</small>
              )}
              {done && step.key === 'snapshot' && (
                <small>Snapshot <code>{done.snapshotId}</code></small>
              )}
            </li>
          )
        })}
      </ol>

      <button className="primary" type="button" disabled={readOnly} onClick={handleAction}>
        {currentDef.cta}
      </button>

      {error && <p className="publish-error" role="alert">{error}</p>}
      {lastPublished && !activeAttempt && (
        <p className="publish-success" role="status">
          Published snapshot <code>{lastPublished.snapshotId}</code> ({lastPublished.widgetCount} widgets).
        </p>
      )}
    </section>
  )
}
