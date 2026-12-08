import {
  createContext,
  createElement as h,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createDocumentState, createStateSync } from '../index.js'

const StateSyncContext = createContext(null)

/**
 * Provides a `stateSync` instance to descendant hooks and components.
 */
export function StateSyncProvider({ stateSync, children }) {
  return h(StateSyncContext.Provider, { value: stateSync }, children)
}

function isEngineInstance(value) {
  return Boolean(value && typeof value === 'object' && typeof value.getSession === 'function' && typeof value.onNetworkChange === 'function')
}

function useResolvedEngine(explicit) {
  const fromContext = useContext(StateSyncContext)
  const engine = isEngineInstance(explicit) ? explicit : fromContext
  if (!engine) {
    throw new Error('StateSync React hook or component requires a `stateSync` instance or <StateSyncProvider>')
  }
  return engine
}

/**
 * Resolves an existing `stateSync` instance (from argument or `<StateSyncProvider>`)
 * or manages a `createStateSync(config)` lifecycle tied to `{ appId, docId, dashboardId, scope, userId, serverUrl, token }`.
 *
 * @param {object} [stateSyncOrConfig]
 */
export function useStateSync(stateSyncOrConfig = null) {
  const fromContext = useContext(StateSyncContext)
  const isExisting = isEngineInstance(stateSyncOrConfig)
  const isConfig = Boolean(stateSyncOrConfig && !isExisting && typeof stateSyncOrConfig === 'object' && stateSyncOrConfig.serverUrl && stateSyncOrConfig.userId)

  const configKey = isConfig
    ? JSON.stringify([
        stateSyncOrConfig.appId || 'dashboard',
        stateSyncOrConfig.docId || stateSyncOrConfig.dashboardId || '',
        stateSyncOrConfig.scope || '',
        stateSyncOrConfig.userId,
        stateSyncOrConfig.serverUrl,
        stateSyncOrConfig.token || '',
      ])
    : null

  const managed = useMemo(() => {
    if (!isConfig) return null
    return createStateSync(stateSyncOrConfig)
  }, [configKey])

  useEffect(() => {
    if (!managed) return undefined
    return () => managed.destroy()
  }, [managed])

  if (isExisting) return stateSyncOrConfig
  if (managed) return managed
  return fromContext
}

export function useSession(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [state, setState] = useState(() => engine.getSession())

  useEffect(() => {
    const read = () => setState(engine.getSession())
    engine.session.on('update', read)
    read()
    return () => engine.session.off('update', read)
  }, [engine])

  return state
}

const TOP_LEVEL_SESSION_KEYS = new Set([
  'dashboardId',
  'workflowStep',
  'selectedWidgetId',
  'canvasScroll',
  'role',
  'lastDeviceId',
  'lastDeviceLabel',
  'lastActiveAt',
  'lastPublished',
  'drafts',
  'draftFocus',
  'pendingAction',
  'inProgress',
  'tracked',
])

/**
 * Reads and updates a named session field (supports `(name)` via Context or `(stateSync, name)`).
 */
export function useSessionField(stateSyncOrName, maybeName) {
  const hasExplicitEngine = isEngineInstance(stateSyncOrName)
  const engine = useResolvedEngine(hasExplicitEngine ? stateSyncOrName : null)
  const name = hasExplicitEngine ? maybeName : stateSyncOrName
  const session = useSession(engine)

  const value = TOP_LEVEL_SESSION_KEYS.has(name)
    ? session[name]
    : session.tracked?.[name]

  const setValue = useCallback((nextValue, options = {}) => {
    if (engine.isRestoring?.()) return
    const resolved = typeof nextValue === 'function' ? nextValue(value) : nextValue
    if (TOP_LEVEL_SESSION_KEYS.has(name)) {
      engine.setSession({ [name]: resolved }, { touchActivity: true, ...options })
    } else {
      engine.setTrackedValue(name, resolved, { touchActivity: true, startWork: true, ...options })
    }
  }, [engine, name, value])

  return [value, setValue]
}

export function useNetworkStatus(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [status, setStatus] = useState({
    online: typeof navigator?.onLine === 'boolean' ? navigator.onLine : true,
    realOnline: typeof navigator?.onLine === 'boolean' ? navigator.onLine : true,
    simulated: false,
    simulatedMode: 'online',
    synced: false,
    pendingChanges: 0,
    pendingActionsCount: 0,
    pendingBatchesCount: 0,
    pendingActions: [],
  })
  useEffect(() => engine.onNetworkChange(setStatus), [engine])
  return status
}

export function useConflicts(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [conflicts, setConflicts] = useState(() => engine.getConflicts())
  useEffect(() => engine.onConflictsChange(setConflicts), [engine])
  return conflicts
}

export function useIdentity(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [identity, setIdentity] = useState(() => engine.getIdentity())
  useEffect(() => engine.onIdentityChange(setIdentity), [engine])
  return identity
}

export function useRecovery(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [recovery, setRecovery] = useState(() => engine.getRecovery())
  useEffect(() => engine.onRecoveryChange(setRecovery), [engine])
  return recovery
}

export function useRejected(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [rejected, setRejected] = useState(() => engine.getRejectedActions())
  useEffect(() => engine.onRejectedChange(setRejected), [engine])
  return rejected
}

export function useNetworkSim(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [simState, setSimState] = useState(() => engine.getNetworkSimState())
  useEffect(() => engine.onNetworkSimChange(setSimState), [engine])
  return [simState, engine.setNetworkSimulation]
}

export function useMetrics(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [metrics, setMetrics] = useState(() => engine.getMetrics())
  useEffect(() => engine.onMetricsChange(setMetrics), [engine])
  return metrics
}

export function useDocument(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [doc, setDoc] = useState(() => engine.getDoc())

  useEffect(() => engine.onDocChange(nextDoc => setDoc(nextDoc)), [engine])

  const documentApi = useMemo(
    () => createDocumentState(doc, engine.logEvent, engine.canEdit, engine.deviceId),
    [doc, engine],
  )
  const [state, setState] = useState(() => documentApi.read())

  useEffect(() => {
    const read = () => setState(documentApi.read())
    doc.on('update', read)
    read()
    return () => doc.off('update', read)
  }, [doc, documentApi])

  return [state, documentApi]
}

/**
 * Subscribes to shared conflict-tracked `fields` map (`editField` / `resolveConflict`).
 * Supports `(stateSync, targetId)` or `(targetId)` with `<StateSyncProvider>`.
 */
export function useFields(stateSyncOrTarget, maybeTargetId = null) {
  const hasExplicitEngine = isEngineInstance(stateSyncOrTarget)
  const engine = useResolvedEngine(hasExplicitEngine ? stateSyncOrTarget : null)
  const targetId = hasExplicitEngine ? maybeTargetId : stateSyncOrTarget
  const [fields, setFields] = useState(() => engine.getFields(targetId || null))

  useEffect(() => engine.onFieldsChange(setFields, targetId || null), [engine, targetId])

  const setField = useCallback((fieldOrTarget, valueOrField, maybeValOrOpts, maybeOpts) => {
    if (targetId) {
      return engine.editField(targetId, fieldOrTarget, valueOrField, maybeValOrOpts)
    }
    return engine.editField(fieldOrTarget, valueOrField, maybeValOrOpts, maybeOpts)
  }, [engine, targetId])

  return [fields, setField]
}

export function useReplay(stateSync = null) {
  const engine = useResolvedEngine(stateSync)
  const [selectedDeviceId, setSelectedDeviceId] = useState(engine.deviceId)
  const deviceRef = useRef(selectedDeviceId)
  deviceRef.current = selectedDeviceId

  const [timeline, setTimeline] = useState(() => engine.getReplayTimeline(selectedDeviceId))

  useEffect(() => {
    return engine.onReplayChange(setTimeline, () => deviceRef.current)
  }, [engine])

  const changeDevice = useCallback(nextDeviceId => {
    deviceRef.current = nextDeviceId
    setSelectedDeviceId(nextDeviceId)
    setTimeline(engine.getReplayTimeline(nextDeviceId))
  }, [engine])

  return {
    timeline,
    selectedDeviceId: timeline.selectedDeviceId || selectedDeviceId,
    setSelectedDeviceId: changeDevice,
  }
}

function countTrackedChanges(tracked) {
  if (!tracked || typeof tracked !== 'object') return 0
  let count = 0
  for (const val of Object.values(tracked)) {
    if (val === undefined || val === null || val === '') continue
    if (typeof val === 'object' && !Array.isArray(val)) {
      for (const inner of Object.values(val)) {
        if (inner !== undefined && inner !== null && inner !== '' && inner !== false) count += 1
      }
    } else {
      count += 1
    }
  }
  return count
}

function ResumeBannerWithEngine({ stateSync, recovery: propRecovery, stepNames, onResume, onStartFresh }) {
  const liveRecovery = useRecovery(stateSync)
  const recovery = propRecovery !== undefined ? propRecovery : liveRecovery
  if (!recovery) return null

  const stepLabel = Array.isArray(stepNames) && stepNames[(recovery.workflowStep || 1) - 1]
    ? stepNames[(recovery.workflowStep || 1) - 1]
    : `Step ${recovery.workflowStep || 1}`
  const changes = recovery.draftCount > 0 ? recovery.draftCount : countTrackedChanges(recovery.tracked)
  const changeLabel = `${changes} unsaved ${changes === 1 ? 'change' : 'changes'}`
  const deviceText = recovery.sameDevice
    ? `Saved on this device (${recovery.lastDeviceLabel})`
    : `Saved on another device (${recovery.lastDeviceLabel})`

  const handleResume = () => {
    stateSync.markResumeStart?.()
    const snap = stateSync.resumeRecovery()
    onResume?.(snap)
  }
  const handleStartFresh = () => {
    stateSync.startFresh()
    onStartFresh?.()
  }

  return h(
    'section',
    { className: 'resume-banner', role: 'region', 'aria-label': 'Session recovery' },
    h(
      'div',
      { className: 'resume-copy' },
      h('strong', null, recovery.sameDevice ? 'Resume your work on this device' : 'Resume work from another device'),
      h(
        'p',
        null,
        `${deviceText} · Step ${recovery.workflowStep} (${stepLabel}) · ${changeLabel}`,
        recovery.pendingAction?.type === 'publish'
          ? h('span', null, ' · Publish at ', h('strong', null, recovery.pendingAction.nextStep))
          : null,
      ),
    ),
    h(
      'div',
      { className: 'resume-actions' },
      h('button', { type: 'button', className: 'primary', onClick: handleResume }, 'Resume'),
      h('button', { type: 'button', className: 'secondary', onClick: handleStartFresh }, 'Start fresh'),
    ),
  )
}

/**
 * Session continuity banner prompting the user to Resume or Start fresh.
 */
export function ResumeBanner({ stateSync = null, recovery, stepNames, onResume, onStartFresh }) {
  const ctx = useContext(StateSyncContext)
  const engine = stateSync || ctx
  if (engine) {
    return h(ResumeBannerWithEngine, { stateSync: engine, recovery, stepNames, onResume, onStartFresh })
  }
  if (!recovery) return null
  const stepLabel = Array.isArray(stepNames) && stepNames[(recovery.workflowStep || 1) - 1]
    ? stepNames[(recovery.workflowStep || 1) - 1]
    : `Step ${recovery.workflowStep || 1}`
  const changes = recovery.draftCount > 0 ? recovery.draftCount : countTrackedChanges(recovery.tracked)
  const changeLabel = `${changes} unsaved ${changes === 1 ? 'change' : 'changes'}`
  const deviceText = recovery.sameDevice
    ? `Saved on this device (${recovery.lastDeviceLabel})`
    : `Saved on another device (${recovery.lastDeviceLabel})`

  return h(
    'section',
    { className: 'resume-banner', role: 'region', 'aria-label': 'Session recovery' },
    h(
      'div',
      { className: 'resume-copy' },
      h('strong', null, recovery.sameDevice ? 'Resume your work on this device' : 'Resume work from another device'),
      h('p', null, `${deviceText} · Step ${recovery.workflowStep} (${stepLabel}) · ${changeLabel}`),
    ),
    h(
      'div',
      { className: 'resume-actions' },
      h('button', { type: 'button', className: 'primary', onClick: () => onResume?.(recovery) }, 'Resume'),
      h('button', { type: 'button', className: 'secondary', onClick: () => onStartFresh?.() }, 'Start fresh'),
    ),
  )
}

function StatusBarView({
  online,
  realOnline = true,
  simulated = false,
  simulatedMode = 'online',
  synced,
  pendingActionsCount = 0,
  pendingBatchesCount = 0,
  pendingOpen = false,
  onTogglePending,
  role,
  canEdit,
  conflictCount = 0,
}) {
  return h(
    'div',
    { className: 'status-bar', role: 'status', 'aria-label': 'Sync status' },
    simulated
      ? h('span', { className: 'simulated-badge', 'aria-label': `Simulated ${simulatedMode} mode` }, `Simulated · ${simulatedMode}`)
      : null,
    conflictCount > 0
      ? h('span', { className: 'conflict-status-badge', 'aria-label': `${conflictCount} conflicts` }, `${conflictCount} ${conflictCount === 1 ? 'conflict' : 'conflicts'}`)
      : null,
    role === 'viewer' ? h('span', { className: 'view-only-badge' }, 'View only') : null,
    role !== 'viewer' && !canEdit ? h('span', { className: 'view-only-badge' }, 'Read only (offline)') : null,
    h('span', { className: online ? 'status-dot online' : 'status-dot' }),
    h('span', null, `${online ? 'Online' : (realOnline ? 'Offline' : 'Offline (Disconnected)')} · ${synced ? 'Synced' : 'Syncing'}`),
    h(
      'button',
      {
        type: 'button',
        className: 'pending pending-btn',
        'aria-expanded': pendingOpen,
        onClick: onTogglePending,
      },
      `${pendingActionsCount} pending`,
      pendingBatchesCount !== pendingActionsCount ? ` (${pendingBatchesCount} batches)` : null,
    ),
  )
}

function StatusBarWithEngine({ stateSync, pendingOpen, onTogglePending }) {
  const status = useNetworkStatus(stateSync)
  const identity = useIdentity(stateSync)
  const conflicts = useConflicts(stateSync)
  return h(StatusBarView, {
    online: status.online,
    realOnline: status.realOnline,
    simulated: status.simulated,
    simulatedMode: status.simulatedMode,
    synced: status.synced,
    pendingActionsCount: status.pendingActionsCount,
    pendingBatchesCount: status.pendingBatchesCount,
    pendingOpen,
    onTogglePending,
    role: identity.role,
    canEdit: identity.canEdit,
    conflictCount: conflicts.length,
  })
}

/**
 * Sync status bar displaying connectivity, simulation state, role badges, conflicts, and outbox queue count.
 */
export function StatusBar(props) {
  const ctx = useContext(StateSyncContext)
  const engine = props.stateSync || ctx
  if (engine && props.online === undefined) {
    return h(StatusBarWithEngine, {
      stateSync: engine,
      pendingOpen: props.pendingOpen,
      onTogglePending: props.onTogglePending,
    })
  }
  return h(StatusBarView, props)
}

function ConflictPanelView({ conflicts, readOnly, onResolve }) {
  if (!conflicts?.length) return null
  return h(
    'section',
    { className: 'conflict-panel', role: 'region', 'aria-label': 'Field conflicts' },
    h(
      'div',
      { className: 'conflict-header' },
      h('h2', null, 'Resolve field conflicts'),
      h('span', { className: 'conflict-badge' }, conflicts.length),
    ),
    h(
      'div',
      { className: 'conflict-list' },
      conflicts.map(conflict => h(
        'article',
        { key: conflict.conflictId, className: 'conflict-card', 'data-conflict-id': conflict.conflictId },
        h(
          'header',
          { className: 'conflict-card-head' },
          h('strong', null, conflict.targetTitle || conflict.widgetTitle),
          h('span', { className: 'conflict-field' }, conflict.field),
        ),
        h(
          'div',
          { className: 'conflict-columns' },
          h(
            'div',
            { className: 'conflict-col' },
            h('span', { className: 'conflict-col-label' }, 'This device'),
            h('p', { className: 'conflict-val' }, conflict.mine.value === '' ? '(empty)' : String(conflict.mine.value)),
            h(
              'button',
              { type: 'button', className: 'secondary', disabled: readOnly, onClick: () => onResolve(conflict.conflictId, 'mine') },
              'Use this device',
            ),
          ),
          h(
            'div',
            { className: 'conflict-col' },
            h('span', { className: 'conflict-col-label' }, 'Other device'),
            h('p', { className: 'conflict-val' }, conflict.theirs.value === '' ? '(empty)' : String(conflict.theirs.value)),
            h(
              'button',
              { type: 'button', className: 'secondary', disabled: readOnly, onClick: () => onResolve(conflict.conflictId, 'theirs') },
              'Use other device',
            ),
          ),
          h(
            'div',
            { className: 'conflict-col merged' },
            h('span', { className: 'conflict-col-label' }, 'Merged result'),
            h('p', { className: 'conflict-val' }, conflict.mergedValue === '' ? '(empty)' : String(conflict.mergedValue)),
            h(
              'button',
              { type: 'button', className: 'primary', disabled: readOnly, onClick: () => onResolve(conflict.conflictId, 'merged') },
              'Keep merged',
            ),
          ),
        ),
      )),
    ),
  )
}

function ConflictPanelWithEngine({ stateSync, readOnly, onResolve }) {
  const conflicts = useConflicts(stateSync)
  const identity = useIdentity(stateSync)
  return h(ConflictPanelView, {
    conflicts,
    readOnly: readOnly !== undefined ? readOnly : !identity.canEdit,
    onResolve: (id, choice) => {
      if (onResolve) onResolve(id, choice)
      else stateSync.resolveConflict(id, choice)
    },
  })
}

/**
 * Conflict resolution panel for concurrent edits to the same shared field across devices.
 */
export function ConflictPanel(props) {
  const ctx = useContext(StateSyncContext)
  const engine = props.stateSync || ctx
  if (engine && props.conflicts === undefined) {
    return h(ConflictPanelWithEngine, {
      stateSync: engine,
      readOnly: props.readOnly,
      onResolve: props.onResolve,
    })
  }
  return h(ConflictPanelView, props)
}
