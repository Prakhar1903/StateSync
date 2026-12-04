import { useEffect, useState } from 'react'
import { createStateSync } from '@statesync/core'
import { useConflicts } from './hooks/useConflicts.js'
import { useDocument } from './hooks/useDocument.js'
import { useIdentity } from './hooks/useIdentity.js'
import { useRecovery } from './hooks/useRecovery.js'
import { useRejected } from './hooks/useRejected.js'
import { useSession } from './hooks/useSession.js'
import { useNetworkStatus } from './hooks/useNetworkStatus.js'
import { ConflictPanel } from './components/ConflictPanel.jsx'
import { LoginStub } from './components/LoginStub.jsx'
import { NotAppliedPanel } from './components/NotAppliedPanel.jsx'
import { PendingPanel } from './components/PendingPanel.jsx'
import { ResumeBanner } from './components/ResumeBanner.jsx'
import { StatusBar } from './components/StatusBar.jsx'
import { Stepper, stepNames } from './components/Stepper.jsx'
import { Canvas } from './components/Canvas.jsx'
import { ChooseData } from './steps/ChooseData.jsx'
import { datasetName } from './datasets.js'
import { AddWidgets } from './steps/AddWidgets.jsx'
import { Configure } from './steps/Configure.jsx'
import { Publish } from './steps/Publish.jsx'

const dashboardId = 'studio'
const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
const serverUrl = import.meta.env.VITE_STATESYNC_SERVER_URL || `${scheme}//${location.hostname}:1234`
const userKey = 'statesync-user'
const validUsers = ['alice', 'bob', 'carol']

function Builder({ engine, userId, onUserChange }) {
  const [dashboard, edits] = useDocument(engine)
  const session = useSession(engine)
  const identity = useIdentity(engine)
  const recovery = useRecovery(engine)
  const conflicts = useConflicts(engine)
  const rejected = useRejected(engine)
  const status = useNetworkStatus(engine)
  const [restoreToken, setRestoreToken] = useState(0)
  const [restoreFocus, setRestoreFocus] = useState(false)
  const [pendingOpen, setPendingOpen] = useState(false)
  const workflowStep = recovery ? 1 : session.workflowStep
  const selectedWidgetId = recovery ? null : session.selectedWidgetId
  const canvasScroll = recovery ? { x: 0, y: 0 } : session.canvasScroll
  const { drafts, draftFocus, pendingAction, lastPublished } = session
  const canEdit = Boolean(identity?.canEdit)
  const readOnly = !canEdit
  const effectiveRole = identity?.role || session.role
  const selected = dashboard.widgets.find(widget => widget.id === selectedWidgetId)

  function handleResume() {
    const restored = engine.resumeRecovery()
    if (restored) {
      setRestoreToken(token => token + 1)
      setRestoreFocus(Boolean(restored.draftFocus))
    }
  }

  function handleStartFresh() {
    engine.startFresh()
  }

  function changeStep(step) {
    if (engine.getSession().workflowStep === step) return
    engine.runAction({ op: 'changeStep', description: `Switch to ${stepNames[step - 1]}` }, () => {
      engine.setSession(
        { dashboardId, workflowStep: step },
        { touchActivity: true, startWork: step > 1 && engine.canEdit() },
      )
      if (engine.canEdit()) engine.logEvent('changeStep', { step })
    })
  }

  function selectWidget(id) {
    if (engine.getSession().selectedWidgetId === id) return
    engine.runAction({ op: 'selectWidget', description: 'Select widget' }, () => {
      engine.setSession(
        { dashboardId, selectedWidgetId: id },
        { touchActivity: true, startWork: engine.canEdit() },
      )
      if (engine.canEdit()) engine.logEvent('selectWidget', { id })
    })
  }

  function chooseDataset(dataset) {
    if (!engine.canEdit()) return
    engine.runAction(
      {
        op: 'chooseDataset',
        description: `Choose ${datasetName(dataset)} dataset`,
        proposal: { dataset },
      },
      () => {
        if (!edits.chooseDataset(dataset)) return
        engine.setSession({}, { touchActivity: true, startWork: true })
      },
    )
  }

  function addWidget(type) {
    if (!engine.canEdit()) return
    engine.runAction(
      {
        op: 'addWidget',
        description: `Add ${type}`,
        proposal: { type },
      },
      () => {
        const id = edits.addWidget(type)
        if (!id) return
        engine.setSession({ dashboardId, selectedWidgetId: id }, { touchActivity: true, startWork: true })
      },
    )
  }

  function moveWidget(id, x, y) {
    if (!engine.canEdit()) return
    engine.runAction({ op: 'moveWidget', description: 'Move widget' }, () => {
      if (!edits.moveWidget(id, x, y)) return
      engine.setSession({}, { touchActivity: true, startWork: true })
    })
  }

  function apply(widgetId, fields) {
    if (!engine.canEdit()) return false
    return engine.runAction(
      {
        op: 'editWidget',
        description: fields.title ? `Apply edits to "${fields.title}"` : 'Apply widget edits',
        proposal: { widgetId, ...fields },
      },
      () => {
        if (!edits.editWidget(widgetId, fields)) return false
        engine.clearWidgetDrafts(widgetId)
        return true
      },
    )
  }

  function runPublishStep(step) {
    return engine.runAction({ op: `publish:${step}`, description: `Publish: ${step}` }, () => (
      engine.runPublishCheckpoint(step)
    ))
  }

  function resolveConflict(conflictId, choice) {
    return engine.runAction({ op: 'resolveConflict', description: `Resolve conflict (${choice})` }, () => (
      engine.resolveConflict(conflictId, choice)
    ))
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="brand" href="./"><span className="brand-mark" aria-hidden="true">◈</span> StateSync</a>
        <Stepper current={workflowStep} onChange={changeStep} />
        <LoginStub
          userId={userId}
          identity={identity}
          role={session.role}
          onChange={onUserChange}
          onRoleChange={engine.setUserRole}
        />
      </aside>
      <main>
        <header className="top-bar">
          <span>Workspace <span aria-hidden="true">/</span> Dashboard studio</span>
          <StatusBar
            {...status}
            pendingOpen={pendingOpen}
            onTogglePending={() => setPendingOpen(open => !open)}
            role={effectiveRole}
            canEdit={canEdit}
            conflictCount={conflicts.length}
          />
        </header>
        <div className="workspace">
          <PendingPanel
            open={pendingOpen}
            actions={status.pendingActions}
            batchCount={status.pendingBatchesCount}
            onClose={() => setPendingOpen(false)}
          />
          <NotAppliedPanel items={rejected} onDismiss={engine.dismissRejected} />
          <ResumeBanner recovery={recovery} onResume={handleResume} onStartFresh={handleStartFresh} />
          <ConflictPanel conflicts={conflicts} readOnly={readOnly} onResolve={resolveConflict} />
          <div className="heading">
            <div>
              <h1>{dashboard.meta.name || 'Dashboard studio'}</h1>
              <p>{datasetName(dashboard.meta.dataset)}</p>
            </div>
            <span className="current-step">{stepNames[workflowStep - 1]}</span>
          </div>
          <div className="editor">
            <Canvas widgets={dashboard.widgets} dataset={dashboard.meta.dataset} onMove={moveWidget} selectedId={selectedWidgetId} scroll={canvasScroll}
              restoreToken={restoreToken} readOnly={readOnly} onSelect={selectWidget}
              onScroll={nextScroll => {
                if (!recovery) engine.setSession({ dashboardId, canvasScroll: nextScroll }, { touchActivity: true })
              }} />
            <aside className="inspector" aria-label="Builder controls">
              {workflowStep === 1 && <ChooseData selected={dashboard.meta.dataset} readOnly={readOnly}
                onChoose={chooseDataset} onNext={() => changeStep(2)} />}
              {workflowStep === 2 && <AddWidgets readOnly={readOnly} onAdd={addWidget} />}
              {workflowStep === 3 && <Configure widget={selected} drafts={drafts} draftFocus={draftFocus} focusRequest={restoreFocus}
                onFocusRestored={() => setRestoreFocus(false)} readOnly={readOnly} onApply={apply}
                onFocusField={(widgetId, field) => engine.setDraftFocus(widgetId, field)}
                onDraft={(widgetId, field, value, committedValue) => {
                  if (!readOnly) engine.setDraftField(widgetId, field, value, { committedValue, focus: true })
                }} />}
              {workflowStep === 4 && <Publish dashboard={dashboard} pendingAction={pendingAction} lastPublished={lastPublished}
                readOnly={readOnly} onRunCheckpoint={runPublishStep} />}
              <details className="debug">
                <summary>Session JSON</summary>
                <pre>{JSON.stringify(session, null, 2)}</pre>
              </details>
            </aside>
          </div>
        </div>
      </main>
    </div>
  )
}

function Connection({ userId, onUserChange }) {
  const [engine, setEngine] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    let connection
    try {
      connection = createStateSync({ userId, dashboardId, serverUrl })
      connection.ready.then(() => {
        if (active) setEngine(connection)
      }, error => {
        if (active) setError(error)
      })
    } catch (error) {
      setError(error)
    }
    return () => {
      active = false
      connection?.destroy()
    }
  }, [userId])

  if (error) return <p className="loading" role="alert">Could not open workspace storage. {error.message}</p>
  if (!engine) return <p className="loading" role="status">Opening workspace…</p>
  return <Builder {...{ engine, userId, onUserChange }} />
}

export default function App() {
  const [userId, setUserId] = useState(() => {
    const saved = localStorage.getItem(userKey)
    return validUsers.includes(saved) ? saved : 'alice'
  })
  return <Connection key={userId} userId={userId} onUserChange={user => {
    localStorage.setItem(userKey, user)
    setUserId(user)
  }} />
}
