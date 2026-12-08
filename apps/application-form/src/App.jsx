import { useEffect, useRef, useState } from 'react'
import { createStateSync } from 'statesync'
import {
  ConflictPanel,
  ResumeBanner,
  StateSyncProvider,
  StatusBar,
  useFields,
  useIdentity,
  useNetworkSim,
  useRecovery,
  useSessionField,
} from 'statesync/react'
import { LoanSteps, STEP_NAMES } from './LoanSteps.jsx'

const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
const isStandaloneVite = location.port === '5174'
const serverUrl = import.meta.env.VITE_STATESYNC_SERVER_URL
  || (isStandaloneVite ? `${scheme}//${location.hostname}:1234` : `${scheme}//${location.host}`)
const demoEnabled = new URLSearchParams(location.search).get('demo') === '1'
const VALID_USERS = ['alice', 'bob', 'carol']

function LoanWorkspace({ stateSync, userId, onUserChange }) {
  const formRef = useRef(null)
  const recovery = useRecovery(stateSync)
  const identity = useIdentity(stateSync)
  const [simState, setSim] = useNetworkSim(stateSync)
  const [sessionStep, setSessionStep] = useSessionField(stateSync, 'workflowStep')
  const [draftValues, setDraftValues] = useSessionField(stateSync, 'loanDraft')
  const [committedFields, editField] = useFields(stateSync, 'loan')
  const [sensitive, setSensitive] = useState({ portalPin: '', cardNumber: '' })
  const [pendingOpen, setPendingOpen] = useState(false)

  useEffect(() => stateSync.trackInputs(formRef.current, { key: 'loanInputs' }), [stateSync])

  const step = recovery ? 1 : (sessionStep || 1)
  const activeDraft = recovery ? {} : (draftValues || {})
  const values = { ...committedFields, ...activeDraft }
  const isOfflineSim = simState.mode === 'offline'

  function handleFieldChange(field, nextValue) {
    if (stateSync.isRestoring()) return
    setDraftValues({ ...(draftValues || {}), [field]: nextValue })
  }

  function handleCommitStep(fieldNames, advance = false) {
    const nextDraft = { ...(draftValues || {}) }
    for (const key of fieldNames) {
      if (Object.hasOwn(nextDraft, key)) {
        editField(key, nextDraft[key], { label: 'Loan Application' })
        delete nextDraft[key]
      }
    }
    setDraftValues(nextDraft)
    if (advance && step < 5) setSessionStep(step + 1)
  }

  function handleSubmit() {
    handleCommitStep(Object.keys(draftValues || {}), false)
    editField('status', 'submitted', { label: 'Loan Application' })
    editField('submittedAt', Date.now(), { label: 'Loan Application' })
  }

  return (
    <div className="loan-shell">
      <header className="loan-topbar">
        <div className="loan-brand">
          <strong>StateSync Loan Application</strong>
          <span className="loan-badge">Private scope: {identity.userId}</span>
        </div>
        <div className="loan-controls">
          {demoEnabled && <a className="demo-app-link" href={isStandaloneVite ? `${location.protocol}//${location.hostname}:5173/?demo=1` : '/?demo=1'}>Dashboard Studio</a>}
          <select aria-label="Active applicant" value={userId} onChange={e => onUserChange(e.target.value)}>
            {VALID_USERS.map(u => <option key={u} value={u}>{u}</option>)}
          </select>
          <button
            type="button"
            className={isOfflineSim ? 'offline-active' : ''}
            onClick={() => setSim({ mode: isOfflineSim ? 'online' : 'offline' })}
          >
            {isOfflineSim ? 'Simulated Offline (Go Online)' : 'Go Offline'}
          </button>
          <StatusBar stateSync={stateSync} pendingOpen={pendingOpen} onTogglePending={() => setPendingOpen(o => !o)} />
        </div>
      </header>
      <main className="loan-main">
        <ResumeBanner stateSync={stateSync} stepNames={STEP_NAMES} />
        <ConflictPanel stateSync={stateSync} />
        <form ref={formRef} onSubmit={e => e.preventDefault()}>
          <LoanSteps
            step={step}
            values={values}
            committed={committedFields}
            submittedAt={committedFields.submittedAt}
            readOnly={!identity.canEdit}
            sensitive={sensitive}
            onSensitiveChange={(k, v) => setSensitive(prev => ({ ...prev, [k]: v }))}
            onStepChange={next => setSessionStep(next)}
            onFieldChange={handleFieldChange}
            onCommitStep={handleCommitStep}
            onSubmit={handleSubmit}
          />
        </form>
      </main>
    </div>
  )
}

export default function App() {
  const [userId, setUserId] = useState(() => {
    const saved = localStorage.getItem('statesync-user')
    return VALID_USERS.includes(saved) ? saved : 'alice'
  })
  const [stateSync, setStateSync] = useState(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let active = true
    const instance = createStateSync({ appId: 'loan-app', docId: 'application', scope: 'private', userId, serverUrl })
    setStateSync(instance)
    setReady(false)
    instance.ready.then(() => {
      if (active) setReady(true)
    })
    return () => {
      active = false
      instance.destroy()
    }
  }, [userId])

  if (!stateSync || !ready) return <p style={{ padding: 24 }}>Opening loan application…</p>

  return (
    <StateSyncProvider stateSync={stateSync}>
      <LoanWorkspace
        stateSync={stateSync}
        userId={userId}
        onUserChange={next => {
          localStorage.setItem('statesync-user', next)
          setUserId(next)
        }}
      />
    </StateSyncProvider>
  )
}
