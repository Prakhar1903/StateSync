import { useEffect, useMemo, useRef, useState } from 'react'
import { createIdentityClient, createStateSync, getDeviceId } from '@statesync/core'
import { useConflicts } from './hooks/useConflicts.js'
import { useDocument } from './hooks/useDocument.js'
import { useIdentity } from './hooks/useIdentity.js'
import { useMetrics } from './hooks/useMetrics.js'
import { useNetworkSim } from './hooks/useNetworkSim.js'
import { useRecovery } from './hooks/useRecovery.js'
import { useRejected } from './hooks/useRejected.js'
import { useReplay } from './hooks/useReplay.js'
import { useSession } from './hooks/useSession.js'
import { useNetworkStatus } from './hooks/useNetworkStatus.js'
import { ConflictPanel } from './components/ConflictPanel.jsx'
import { DemoToolbar } from './components/DemoToolbar.jsx'
import { HandoffView } from './components/HandoffPanel.jsx'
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
const isSplitVite = location.port === '5173' || location.port === '4173'
const defaultServerUrl = isSplitVite && import.meta.env.VITE_STATESYNC_SAME_ORIGIN !== '1'
  ? `${scheme}//${location.hostname}:1234`
  : `${scheme}//${location.host}`
const serverUrl = import.meta.env.VITE_STATESYNC_SERVER_URL || defaultServerUrl
const userKey = 'statesync-user'
const validUsers = ['alice', 'bob', 'carol']
const demoEnabled = new URLSearchParams(location.search).get('demo') === '1'
const noop = () => {}

function extractHandoffCodeFromUrl() {
  const url = new URL(location.href)
  const code = url.searchParams.get('handoff') || url.searchParams.get('code')
  if (!code) return null
  url.searchParams.delete('handoff')
  url.searchParams.delete('code')
  history.replaceState(null, '', url.pathname + url.search + url.hash)
  return code
}

function Builder({ engine, userId, onUserChange }) {
  const [dashboard, edits] = useDocument(engine)
  const session = useSession(engine)
  const identity = useIdentity(engine)
  const recovery = useRecovery(engine)
  const conflicts = useConflicts(engine)
  const rejected = useRejected(engine)
  const replay = useReplay(engine)
  const [simState, setNetworkSim] = useNetworkSim(engine)
  const metrics = useMetrics(engine)
  const status = useNetworkStatus(engine)
  const [restoreToken, setRestoreToken] = useState(0)
  const [restoreFocus, setRestoreFocus] = useState(false)
  const [pendingOpen, setPendingOpen] = useState(false)
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [handoffRunKey, setHandoffRunKey] = useState(0)
  const handoffDialogRef = useRef(null)
  const [replayActive, setReplayActive] = useState(false)
  const [replayFrameIndex, setReplayFrameIndex] = useState(0)
  const [replayPlaying, setReplayPlaying] = useState(false)
  const [replaySpeed, setReplaySpeed] = useState(1)

  const frames = replay.timeline.frames || []
  const clampedReplayIndex = Math.min(replayFrameIndex, Math.max(0, frames.length - 1))
  const activeReplayFrame = replayActive ? (frames[clampedReplayIndex] || frames[0]) : null

  const workflowStep = activeReplayFrame
    ? activeReplayFrame.session.workflowStep
    : (recovery ? 1 : session.workflowStep)
  const selectedWidgetId = activeReplayFrame
    ? activeReplayFrame.session.selectedWidgetId
    : (recovery ? null : session.selectedWidgetId)
  const canvasScroll = activeReplayFrame
    ? activeReplayFrame.session.canvasScroll
    : (recovery ? { x: 0, y: 0 } : session.canvasScroll)
  const displayedDashboard = activeReplayFrame ? activeReplayFrame.dashboard : dashboard
  const drafts = activeReplayFrame ? activeReplayFrame.session.drafts : session.drafts
  const draftFocus = activeReplayFrame ? activeReplayFrame.session.draftFocus : session.draftFocus
  const { pendingAction, lastPublished } = session
  const canEdit = !replayActive && Boolean(identity?.canEdit)
  const readOnly = !canEdit
  const effectiveRole = identity?.role || session.role
  const selected = displayedDashboard.widgets.find(widget => widget.id === selectedWidgetId)

  function handleResume() {
    engine.markResumeStart()
    const restored = engine.resumeRecovery()
    if (restored) {
      setRestoreToken(token => token + 1)
      setRestoreFocus(Boolean(restored.draftFocus))
    }
  }

  useEffect(() => {
    if (restoreToken === 0) return
    const id = requestAnimationFrame(() => {
      engine.markResumeRendered()
    })
    return () => cancelAnimationFrame(id)
  }, [restoreToken, engine])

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

  function deleteWidget(id) {
    if (!engine.canEdit() || replayActive) return
    const target = dashboard.widgets.find(w => w.id === id)
    engine.runAction(
      {
        op: 'deleteWidget',
        description: target ? `Delete "${target.title}"` : 'Delete widget',
        proposal: { id },
      },
      () => {
        if (!edits.deleteWidget(id)) return
        engine.clearWidgetDrafts(id)
        if (engine.getSession().selectedWidgetId === id) {
          engine.setSession({ dashboardId, selectedWidgetId: null }, { touchActivity: true })
        } else {
          engine.setSession({}, { touchActivity: true })
        }
      },
    )
  }

  function toggleReplay(nextActive) {
    setReplayPlaying(false)
    if (nextActive) {
      setReplayFrameIndex(Math.max(0, frames.length - 1))
    }
    setReplayActive(nextActive)
  }

  useEffect(() => {
    const dialog = handoffDialogRef.current
    if (!dialog) return
    if (handoffOpen && !dialog.open) dialog.showModal()
    else if (!handoffOpen && dialog.open) dialog.close()
  }, [handoffOpen])

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="brand" href="./"><span className="brand-mark" aria-hidden="true">◈</span> StateSync</a>
        <Stepper current={workflowStep} onChange={replayActive ? noop : changeStep} />
        <LoginStub
          userId={userId}
          identity={identity}
          role={session.role}
          onChange={onUserChange}
          onRoleChange={engine.setUserRole}
        />
        <button
          type="button"
          className="handoff-trigger"
          onClick={() => {
            setHandoffRunKey(k => k + 1)
            setHandoffOpen(true)
          }}
        >
          Continue on another device
        </button>
      </aside>
      <dialog
        ref={handoffDialogRef}
        className="handoff-dialog"
        aria-labelledby="handoff-dialog-title"
        onClose={() => setHandoffOpen(false)}
      >
        <h1 id="handoff-dialog-title">Continue on another device</h1>
        {handoffOpen && (
          <HandoffView
            key={handoffRunKey}
            engine={engine}
            status={status}
            autoStart={true}
            onClose={() => setHandoffOpen(false)}
          />
        )}
      </dialog>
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
          {demoEnabled && (
            <DemoToolbar
              replayProps={{
                timeline: replay.timeline,
                active: replayActive,
                frameIndex: clampedReplayIndex,
                playing: replayPlaying,
                speed: replaySpeed,
                selectedDeviceId: replay.selectedDeviceId,
                onToggleActive: toggleReplay,
                onSelectFrame: setReplayFrameIndex,
                onTogglePlay: setReplayPlaying,
                onChangeSpeed: setReplaySpeed,
                onSelectDevice: replay.setSelectedDeviceId,
              }}
              networkProps={{
                simState,
                onConfigure: setNetworkSim,
              }}
              metricsProps={{
                metrics,
                onReset: engine.resetMetrics,
                onExport: engine.exportMetricsJson,
              }}
              handoffProps={{
                engine,
                status,
              }}
            />
          )}
          <PendingPanel
            open={pendingOpen}
            actions={status.pendingActions}
            batchCount={status.pendingBatchesCount}
            onClose={() => setPendingOpen(false)}
          />
          {!replayActive && <NotAppliedPanel items={rejected} onDismiss={engine.dismissRejected} />}
          {!replayActive && <ResumeBanner recovery={recovery} onResume={handleResume} onStartFresh={handleStartFresh} />}
          {!replayActive && <ConflictPanel conflicts={conflicts} readOnly={readOnly} onResolve={resolveConflict} />}
          <div className="heading">
            <div>
              <h1>{displayedDashboard.meta.name || 'Dashboard studio'}</h1>
              <p>{datasetName(displayedDashboard.meta.dataset)}</p>
            </div>
            <span className="current-step">{stepNames[workflowStep - 1]}</span>
          </div>
          <div className="editor">
            <Canvas
              widgets={displayedDashboard.widgets}
              dataset={displayedDashboard.meta.dataset}
              onMove={replayActive ? noop : moveWidget}
              onDelete={replayActive ? noop : deleteWidget}
              selectedId={selectedWidgetId}
              scroll={canvasScroll}
              restoreToken={restoreToken}
              readOnly={readOnly}
              onSelect={replayActive ? noop : selectWidget}
              onScroll={replayActive ? noop : (nextScroll => {
                if (!recovery) engine.setSession({ dashboardId, canvasScroll: nextScroll }, { touchActivity: true })
              })}
            />
            <aside className="inspector" aria-label="Builder controls">
              {workflowStep === 1 && <ChooseData selected={displayedDashboard.meta.dataset} readOnly={readOnly}
                onChoose={replayActive ? noop : chooseDataset} onNext={replayActive ? noop : () => changeStep(2)} />}
              {workflowStep === 2 && <AddWidgets readOnly={readOnly} onAdd={replayActive ? noop : addWidget} />}
              {workflowStep === 3 && <Configure widget={selected} drafts={drafts} draftFocus={draftFocus} focusRequest={replayActive ? false : restoreFocus}
                onFocusRestored={replayActive ? noop : () => setRestoreFocus(false)} readOnly={readOnly} onApply={replayActive ? (() => false) : apply}
                onFocusField={replayActive ? noop : ((widgetId, field) => engine.setDraftFocus(widgetId, field))}
                onDraft={replayActive ? noop : ((widgetId, field, value, committedValue) => {
                  if (!readOnly) engine.setDraftField(widgetId, field, value, { committedValue, focus: true })
                })} />}
              {workflowStep === 4 && <Publish dashboard={displayedDashboard} pendingAction={replayActive ? null : pendingAction}
                lastPublished={replayActive ? null : lastPublished}
                readOnly={readOnly} onRunCheckpoint={replayActive ? noop : runPublishStep} />}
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

function Connection({ userId, identity, handoffError, onUserChange }) {
  const [engine, setEngine] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    let connection
    try {
      connection = createStateSync({ userId, dashboardId, serverUrl, identity })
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
  }, [userId, identity])

  if (error) return <p className="loading" role="alert">Could not open workspace storage. {error.message}</p>
  if (!engine) return <p className="loading" role="status">Opening workspace…</p>
  return (
    <>
      {handoffError && <p className="handoff-banner-error" role="alert">Device handoff failed: {handoffError}</p>}
      <Builder {...{ engine, userId, onUserChange }} />
    </>
  )
}

export default function App() {
  const identity = useMemo(() => createIdentityClient({ serverUrl }), [])
  const [pendingCode] = useState(() => extractHandoffCodeFromUrl())
  const [redeeming, setRedeeming] = useState(() => Boolean(pendingCode))
  const [handoffError, setHandoffError] = useState(null)
  const [userId, setUserId] = useState(() => {
    const saved = localStorage.getItem(userKey)
    return validUsers.includes(saved) ? saved : 'alice'
  })

  useEffect(() => {
    if (!pendingCode) return
    let active = true
    // Keep the receiving profile's own device ID or create one if needed.
    getDeviceId()
    identity.redeemHandoffCode(pendingCode).then(
      redeemed => {
        if (!active) return
        localStorage.setItem(userKey, redeemed.userId)
        setUserId(redeemed.userId)
        setRedeeming(false)
      },
      error => {
        if (!active) return
        setHandoffError(error.message || 'Invalid or expired handoff code')
        setRedeeming(false)
      },
    )
    return () => {
      active = false
    }
  }, [pendingCode, identity])

  if (redeeming) {
    return <p className="loading" role="status">Redeeming device handoff…</p>
  }

  return <Connection key={userId} userId={userId} identity={identity} handoffError={handoffError} onUserChange={user => {
    localStorage.setItem(userKey, user)
    setUserId(user)
  }} />
}
