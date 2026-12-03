import { useEffect, useState } from 'react'
import { createStateSync } from '@statesync/core'
import { useDocument } from './hooks/useDocument.js'
import { useSession } from './hooks/useSession.js'
import { useNetworkStatus } from './hooks/useNetworkStatus.js'
import { LoginStub } from './components/LoginStub.jsx'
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

function Builder({ engine, userId, onUserChange }) {
  const [dashboard, edits] = useDocument(engine)
  const session = useSession(engine)
  const status = useNetworkStatus(engine)
  const { workflowStep, selectedWidgetId, canvasScroll, draft } = session
  const selected = dashboard.widgets.find(widget => widget.id === selectedWidgetId)

  function changeStep(step) {
    if (engine.getSession().workflowStep === step) return
    engine.setSession({ dashboardId, workflowStep: step })
    engine.logEvent('changeStep', { step })
  }

  function selectWidget(id) {
    if (engine.getSession().selectedWidgetId === id) return
    engine.setSession({ dashboardId, selectedWidgetId: id })
    engine.logEvent('selectWidget', { id })
  }

  function apply(widgetId, fields) {
    if (!edits.editWidget(widgetId, fields)) return false
    const current = engine.getSession().draft
    if (current?.widgetId === widgetId && current.field === 'filter') engine.setSession({ draft: null })
    return true
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="brand" href="./"><span className="brand-mark" aria-hidden="true">◈</span> StateSync</a>
        <Stepper current={workflowStep} onChange={changeStep} />
        <LoginStub userId={userId} role={session.role} onChange={onUserChange} />
      </aside>
      <main>
        <header className="top-bar">
          <span>Workspace <span aria-hidden="true">/</span> Dashboard studio</span>
          <StatusBar {...status} />
        </header>
        <div className="workspace">
          <div className="heading">
            <div>
              <h1>{dashboard.meta.name || 'Dashboard studio'}</h1>
              <p>{datasetName(dashboard.meta.dataset)}</p>
            </div>
            <span className="current-step">{stepNames[workflowStep - 1]}</span>
          </div>
          <div className="editor">
            <Canvas widgets={dashboard.widgets} dataset={dashboard.meta.dataset} onMove={edits.moveWidget} selectedId={selectedWidgetId} scroll={canvasScroll}
              onSelect={selectWidget} onScroll={canvasScroll => engine.setSession({ dashboardId, canvasScroll })} />
            <aside className="inspector" aria-label="Builder controls">
              {workflowStep === 1 && <ChooseData selected={dashboard.meta.dataset}
                onChoose={edits.chooseDataset} onNext={() => changeStep(2)} />}
              {workflowStep === 2 && <AddWidgets onAdd={type => selectWidget(edits.addWidget(type))} />}
              {workflowStep === 3 && <Configure widget={selected} draft={draft} onApply={apply}
                onDraft={(widgetId, value) => engine.setSession({ dashboardId, draft: { widgetId, field: 'filter', value } })} />}
              {workflowStep === 4 && <Publish dashboard={dashboard} />}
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
  const [userId, setUserId] = useState(() => localStorage.getItem(userKey) === 'bob' ? 'bob' : 'alice')
  return <Connection key={userId} userId={userId} onUserChange={user => {
    localStorage.setItem(userKey, user)
    setUserId(user)
  }} />
}
