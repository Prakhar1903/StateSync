import { stepNames } from './Stepper.jsx'

export function ResumeBanner({ recovery, onResume, onStartFresh }) {
  if (!recovery) return null

  const stepLabel = stepNames[(recovery.workflowStep || 1) - 1] || stepNames[0]
  const changeLabel = `${recovery.draftCount} unsaved ${recovery.draftCount === 1 ? 'change' : 'changes'}`
  const deviceText = recovery.sameDevice
    ? `Saved on this device (${recovery.lastDeviceLabel})`
    : `Saved on another device (${recovery.lastDeviceLabel})`

  return (
    <section className="resume-banner" role="region" aria-label="Session recovery">
      <div className="resume-copy">
        <strong>
          {recovery.sameDevice ? 'Resume your work on this device' : 'Resume work from another device'}
        </strong>
        <p>
          {deviceText} · Step {recovery.workflowStep} ({stepLabel}) · {changeLabel}
          {recovery.pendingAction?.type === 'publish' && (
            <> · Publish at <strong>{recovery.pendingAction.nextStep}</strong></>
          )}
        </p>
      </div>
      <div className="resume-actions">
        <button type="button" className="primary" onClick={onResume}>Resume</button>
        <button type="button" className="secondary" onClick={onStartFresh}>Start fresh</button>
      </div>
    </section>
  )
}
