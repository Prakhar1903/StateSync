export const STEP_NAMES = ['Personal Info', 'Employment', 'Documents', 'Review', 'Submit']

const LABELS = {
  fullName: 'Full name',
  email: 'Email address',
  phone: 'Phone number',
  amount: 'Requested loan amount ($)',
  employer: 'Employer name',
  jobTitle: 'Job title',
  annualIncome: 'Annual income ($)',
  docIdChecked: 'Government-issued photo ID verified',
  docPayStubs: 'Last 2 pay stubs attached offline/externally',
  docBankStatements: '30-day bank statements reviewed',
}

export function LoanSteps({
  step,
  values,
  committed,
  submittedAt,
  readOnly,
  sensitive,
  onSensitiveChange,
  onStepChange,
  onFieldChange,
  onCommitStep,
  onSubmit,
}) {
  const stepFields = step === 1
    ? ['fullName', 'email', 'phone', 'amount']
    : step === 2
      ? ['employer', 'jobTitle', 'annualIncome']
      : step === 3
        ? ['docIdChecked', 'docPayStubs', 'docBankStatements']
        : []

  return (
    <>
      <nav className="loan-stepper" aria-label="Application steps">
        {STEP_NAMES.map((label, idx) => {
          const num = idx + 1
          return (
            <button
              key={label}
              type="button"
              className={num === step ? 'loan-step-btn active' : 'loan-step-btn'}
              aria-current={num === step ? 'step' : undefined}
              onClick={() => onStepChange(num)}
            >
              {num}. {label}
            </button>
          )
        })}
      </nav>

      <section className="loan-card">
        <h1>Step {step}: {STEP_NAMES[step - 1]}</h1>
        <p className="loan-sub">
          Owner-only sync scope with cross-device resume, offline queue, and same-field conflict resolution.
        </p>

        {step === 1 && (
          <div className="loan-grid">
            <div className="field-row">
              <label htmlFor="loan-fullName">Full name</label>
              <input id="loan-fullName" name="fullName" data-statesync-track value={values.fullName ?? ''}
                disabled={readOnly} onChange={e => onFieldChange('fullName', e.target.value)} />
            </div>
            <div className="field-row">
              <label htmlFor="loan-email">Email address</label>
              <input id="loan-email" name="email" type="email" data-statesync-track value={values.email ?? ''}
                disabled={readOnly} onChange={e => onFieldChange('email', e.target.value)} />
            </div>
            <div className="field-row">
              <label htmlFor="loan-phone">Phone number</label>
              <input id="loan-phone" name="phone" data-statesync-track value={values.phone ?? ''}
                disabled={readOnly} onChange={e => onFieldChange('phone', e.target.value)} />
            </div>
            <div className="field-row">
              <label htmlFor="loan-amount">Requested loan amount ($)</label>
              <input id="loan-amount" name="amount" data-statesync-track value={values.amount ?? ''}
                disabled={readOnly} onChange={e => onFieldChange('amount', e.target.value)} />
            </div>
            <div className="field-row">
              <label htmlFor="loan-pin">Portal PIN (never synced)</label>
              <input id="loan-pin" name="portalPin" type="password" value={sensitive.portalPin}
                onChange={e => onSensitiveChange('portalPin', e.target.value)} />
              <small>Password inputs are excluded from session capture.</small>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="loan-grid">
            <div className="field-row">
              <label htmlFor="loan-employer">Employer name</label>
              <input id="loan-employer" name="employer" data-statesync-track value={values.employer ?? ''}
                disabled={readOnly} onChange={e => onFieldChange('employer', e.target.value)} />
            </div>
            <div className="field-row">
              <label htmlFor="loan-jobTitle">Job title</label>
              <input id="loan-jobTitle" name="jobTitle" data-statesync-track value={values.jobTitle ?? ''}
                disabled={readOnly} onChange={e => onFieldChange('jobTitle', e.target.value)} />
            </div>
            <div className="field-row">
              <label htmlFor="loan-annualIncome">Annual income ($)</label>
              <input id="loan-annualIncome" name="annualIncome" data-statesync-track value={values.annualIncome ?? ''}
                disabled={readOnly} onChange={e => onFieldChange('annualIncome', e.target.value)} />
            </div>
            <div className="field-row">
              <label htmlFor="loan-card">Verification card (never synced)</label>
              <input id="loan-card" name="cardNumber" autoComplete="billing cc-number" value={sensitive.cardNumber}
                onChange={e => onSensitiveChange('cardNumber', e.target.value)} />
              <small>Payment fields with <code>cc-*</code> autocomplete are never captured.</small>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="checklist">
            {['docIdChecked', 'docPayStubs', 'docBankStatements'].map(key => (
              <label key={key} className="check-item">
                <input
                  type="checkbox"
                  name={key}
                  data-statesync-track
                  checked={Boolean(values[key])}
                  disabled={readOnly}
                  onChange={e => onFieldChange(key, e.target.checked)}
                />
                <span>{LABELS[key]}</span>
              </label>
            ))}
          </div>
        )}

        {step === 4 && (
          <table className="review-table">
            <thead>
              <tr><th>Field</th><th>Value</th><th>Sync state</th></tr>
            </thead>
            <tbody>
              {Object.keys(LABELS).map(key => {
                const isDraft = values[key] !== undefined && values[key] !== committed[key]
                const rawVal = values[key]
                const display = typeof rawVal === 'boolean' ? (rawVal ? 'Checked' : 'Unchecked') : (rawVal || '—')
                return (
                  <tr key={key}>
                    <td>{LABELS[key]}</td>
                    <td>{display}</td>
                    <td>{isDraft ? 'Draft (device session)' : (committed[key] !== undefined ? 'Saved (synced)' : 'Empty')}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}

        {step === 5 && (
          <div>
            {submittedAt ? (
              <div className="submitted-banner" role="status">
                Application submitted at {new Date(submittedAt).toLocaleTimeString()} by {committed.fullName || 'Applicant'}.
              </div>
            ) : (
              <p>Review looks complete. Submit to record your final loan application status.</p>
            )}
          </div>
        )}

        <div className="loan-actions">
          <button type="button" className="secondary" disabled={step <= 1} onClick={() => onStepChange(step - 1)}>
            Back
          </button>
          <div className="btn-group">
            {stepFields.length > 0 && (
              <button type="button" className="secondary" disabled={readOnly} onClick={() => onCommitStep(stepFields, false)}>
                Save step fields
              </button>
            )}
            {step < 5 ? (
              <button type="button" className="primary" onClick={() => (stepFields.length ? onCommitStep(stepFields, true) : onStepChange(step + 1))}>
                {stepFields.length ? 'Save & Continue' : 'Continue to Submit'}
              </button>
            ) : (
              <button type="button" className="primary" disabled={readOnly || Boolean(submittedAt)} onClick={onSubmit}>
                {submittedAt ? 'Submitted' : 'Submit application'}
              </button>
            )}
          </div>
        </div>
      </section>
    </>
  )
}
