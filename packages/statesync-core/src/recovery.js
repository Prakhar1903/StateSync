import { countDraftChanges } from './sessionState.js'

export function buildRecoverySummary(session, currentDeviceId) {
  if (!session) return null
  const draftCount = countDraftChanges(session.drafts)
  const hasPublish = Boolean(session.pendingAction?.type === 'publish')
  if (!session.inProgress && draftCount === 0 && !hasPublish) {
    return null
  }
  const hasLastDevice = Boolean(session.lastDeviceId)
  const isSameDevice = hasLastDevice && session.lastDeviceId === currentDeviceId
  return {
    sameDevice: isSameDevice,
    differentDevice: hasLastDevice && !isSameDevice,
    lastDeviceId: session.lastDeviceId || null,
    lastDeviceLabel: session.lastDeviceLabel || (session.lastDeviceId ? `Device ${session.lastDeviceId.slice(0, 6)}` : 'Previous device'),
    lastActiveAt: session.lastActiveAt || null,
    workflowStep: session.workflowStep || 1,
    selectedWidgetId: session.selectedWidgetId || null,
    canvasScroll: session.canvasScroll || { x: 0, y: 0 },
    drafts: structuredClone(session.drafts || {}),
    tracked: structuredClone(session.tracked || {}),
    draftFocus: session.draftFocus ? { ...session.draftFocus } : null,
    pendingAction: session.pendingAction ? structuredClone(session.pendingAction) : null,
    draftCount,
  }
}

export function createRecoveryController({
  session,
  getSession,
  setSession,
  dashboardId,
  deviceId,
  recordResumeMarker,
  recordStartFreshMarker,
}) {
  let pendingRecovery = null
  const subscribers = new Set()

  function notify() {
    for (const cb of subscribers) cb(pendingRecovery)
  }

  function capture() {
    const current = getSession()
    pendingRecovery = buildRecoverySummary(current, deviceId)
    notify()
    return pendingRecovery
  }

  function resume() {
    const snapshot = pendingRecovery
    if (!snapshot) return null
    pendingRecovery = null

    // If an older Phase 1 session had a legacy `draft`, finalize migration without logging user events.
    const rawState = session.getMap('state')
    if (rawState.has('draft') && rawState.get('draft') !== null) {
      setSession(
        {
          dashboardId,
          drafts: snapshot.drafts,
          draftFocus: snapshot.draftFocus,
          draft: null,
          inProgress: true,
        },
        { touchActivity: false, recordHistory: false },
      )
    }
    recordResumeMarker?.(snapshot)
    notify()
    return snapshot
  }

  function startFresh() {
    pendingRecovery = null
    setSession(
      {
        dashboardId,
        workflowStep: 1,
        selectedWidgetId: null,
        canvasScroll: { x: 0, y: 0 },
        drafts: {},
        tracked: {},
        draft: null,
        draftFocus: null,
        pendingAction: null,
        inProgress: false,
      },
      { touchActivity: true, recordHistory: false },
    )
    recordStartFreshMarker?.()
    notify()
  }

  return {
    captureRecovery: capture,
    getRecovery: () => pendingRecovery,
    onRecoveryChange(callback) {
      subscribers.add(callback)
      callback(pendingRecovery)
      return () => subscribers.delete(callback)
    },
    resumeRecovery: resume,
    startFresh,
    destroyRecovery() {
      subscribers.clear()
    },
  }
}
