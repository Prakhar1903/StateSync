import { createId } from './documentState.js'
import { EVENT_SCHEMA_VERSION } from './replay.js'

export const draftOrigin = Symbol('draft edit')

export function getDeviceLabel(deviceId) {
  const suffix = (deviceId || '0000').slice(0, 4)
  if (typeof navigator === 'undefined') return `Device · ${suffix}`
  const ua = navigator.userAgent || ''
  let browser = 'Browser'
  if (ua.includes('Edg/')) browser = 'Edge'
  else if (ua.includes('Chrome/')) browser = 'Chrome'
  else if (ua.includes('Firefox/')) browser = 'Firefox'
  else if (ua.includes('Safari/')) browser = 'Safari'

  let os = 'Desktop'
  if (ua.includes('Android')) os = 'Android'
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS'
  else if (ua.includes('Mac OS')) os = 'macOS'
  else if (ua.includes('Windows')) os = 'Windows'
  else if (ua.includes('Linux')) os = 'Linux'

  return `${browser} on ${os} (${suffix})`
}

function cloneDrafts(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const out = {}
  for (const [widgetId, fields] of Object.entries(raw)) {
    if (!fields || typeof fields !== 'object') continue
    const next = {}
    if (typeof fields.title === 'string') next.title = fields.title
    if (typeof fields.filter === 'string') next.filter = fields.filter
    if (Object.keys(next).length) out[widgetId] = next
  }
  return out
}

export function normalizeSessionData(raw, dashboardId) {
  const data = raw || {}
  const drafts = cloneDrafts(data.drafts)
  let draftFocus = data.draftFocus && typeof data.draftFocus === 'object'
    ? { widgetId: data.draftFocus.widgetId, field: data.draftFocus.field }
    : null

  // Migrate legacy Phase 1 filter draft shape { widgetId, field: 'filter', value }
  const legacyDraft = data.draft
  if (legacyDraft && typeof legacyDraft === 'object' && legacyDraft.widgetId && typeof legacyDraft.value === 'string') {
    const field = legacyDraft.field === 'title' ? 'title' : 'filter'
    const existing = drafts[legacyDraft.widgetId] || {}
    if (existing[field] === undefined) {
      drafts[legacyDraft.widgetId] = { ...existing, [field]: legacyDraft.value }
    }
    if (!draftFocus) {
      draftFocus = { widgetId: legacyDraft.widgetId, field }
    }
  }

  const hasLegacyDraft = Boolean(legacyDraft && typeof legacyDraft === 'object' && legacyDraft.widgetId)
  const pendingAction = data.pendingAction && typeof data.pendingAction === 'object'
    ? structuredClone(data.pendingAction)
    : null
  const tracked = data.tracked && typeof data.tracked === 'object'
    ? structuredClone(data.tracked)
    : {}
  const hasTracked = Object.keys(tracked).some(key => {
    const val = tracked[key]
    if (val === undefined || val === null || val === '') return false
    if (typeof val === 'object' && !Array.isArray(val)) return Object.keys(val).length > 0
    return true
  })
  const hasDrafts = Object.keys(drafts).length > 0
  const inProgress = typeof data.inProgress === 'boolean'
    ? (data.inProgress || Boolean(pendingAction))
    : (hasLegacyDraft || hasDrafts || hasTracked || Boolean(pendingAction))

  return {
    dashboardId,
    workflowStep: 1,
    selectedWidgetId: null,
    canvasScroll: { x: 0, y: 0 },
    role: null,
    lastDeviceId: null,
    lastDeviceLabel: null,
    lastActiveAt: null,
    lastPublished: null,
    ...data,
    drafts,
    tracked,
    draftFocus,
    pendingAction,
    inProgress,
  }
}

export function countDraftChanges(drafts) {
  if (!drafts || typeof drafts !== 'object') return 0
  let count = 0
  for (const fields of Object.values(drafts)) {
    if (!fields || typeof fields !== 'object') continue
    if (typeof fields.title === 'string') count += 1
    if (typeof fields.filter === 'string') count += 1
  }
  return count
}

export function createSessionState(
  session,
  dashboardId,
  deviceId,
  isEffectiveOnline = () => (typeof navigator?.onLine === 'boolean' ? navigator.onLine : true),
) {
  const state = session.getMap('state')
  const history = session.getArray('sessionHistory')
  const deviceLabel = getDeviceLabel(deviceId)

  function getSession() {
    return normalizeSessionData(state.toJSON(), dashboardId)
  }

  function getSessionHistory() {
    return history.toJSON()
  }

  function pushSessionHistory(kind, payload, { origin, coalesceScroll = false } = {}) {
    const entry = {
      schemaVersion: EVENT_SCHEMA_VERSION,
      id: createId(),
      t: Date.now(),
      deviceId,
      deviceLabel,
      kind,
      offline: !isEffectiveOnline(),
      payload,
    }
    session.transact(() => {
      if (coalesceScroll && history.length > 0) {
        const last = history.get(history.length - 1)
        if (last?.kind === 'scroll' && last?.deviceId === deviceId && entry.t - last.t < 400) {
          history.delete(history.length - 1, 1)
        }
      }
      history.push([entry])
    }, origin)
    return entry
  }

  function applyPatch(patch, { origin, touchActivity = false, startWork = false, recordHistory = true } = {}) {
    const prev = getSession()
    const nextPatch = { ...patch }
    if (touchActivity) {
      nextPatch.lastDeviceId = deviceId
      nextPatch.lastDeviceLabel = deviceLabel
      nextPatch.lastActiveAt = Date.now()
    }
    if (startWork) {
      nextPatch.inProgress = true
    }
    session.transact(() => {
      for (const [key, value] of Object.entries(nextPatch)) {
        if (JSON.stringify(state.get(key)) !== JSON.stringify(value)) {
          state.set(key, value)
        }
      }
      if (recordHistory) {
        const now = Date.now()
        const pushEntry = (kind, payload, coalesceScroll = false) => {
          const entry = {
            schemaVersion: EVENT_SCHEMA_VERSION,
            id: createId(),
            t: now,
            deviceId,
            deviceLabel,
            kind,
            offline: !isEffectiveOnline(),
            payload,
          }
          if (coalesceScroll && history.length > 0) {
            const last = history.get(history.length - 1)
            if (last?.kind === 'scroll' && last?.deviceId === deviceId && now - last.t < 400) {
              history.delete(history.length - 1, 1)
            }
          }
          history.push([entry])
        }
        if (Object.hasOwn(patch, 'workflowStep') && patch.workflowStep !== prev.workflowStep) {
          pushEntry('step', { workflowStep: patch.workflowStep })
        }
        if (Object.hasOwn(patch, 'selectedWidgetId') && patch.selectedWidgetId !== prev.selectedWidgetId) {
          pushEntry('select', { selectedWidgetId: patch.selectedWidgetId })
        }
        if (Object.hasOwn(patch, 'canvasScroll')
          && JSON.stringify(patch.canvasScroll) !== JSON.stringify(prev.canvasScroll)) {
          pushEntry('scroll', { canvasScroll: patch.canvasScroll }, true)
        }
      }
    }, origin)
  }

  function setSession(patch, options = {}) {
    const isDraftPatch = Object.hasOwn(patch, 'draft')
      || Object.hasOwn(patch, 'drafts')
      || Object.hasOwn(patch, 'draftFocus')
    const origin = options.origin !== undefined ? options.origin : (isDraftPatch ? draftOrigin : undefined)
    applyPatch(patch, { ...options, origin })
  }

  function setDraftField(widgetId, field, value, { committedValue, focus = true } = {}) {
    if (field !== 'title' && field !== 'filter') throw new Error('Invalid draft field')
    const current = getSession()
    const nextDrafts = cloneDrafts(current.drafts)
    const widgetDraft = { ...(nextDrafts[widgetId] || {}) }

    if (committedValue !== undefined && value === committedValue) {
      delete widgetDraft[field]
    } else {
      widgetDraft[field] = value
    }

    if (Object.keys(widgetDraft).length) nextDrafts[widgetId] = widgetDraft
    else delete nextDrafts[widgetId]

    const nextFocus = focus ? { widgetId, field } : current.draftFocus
    applyPatch(
      {
        dashboardId,
        drafts: nextDrafts,
        draftFocus: nextFocus,
        draft: null,
      },
      { origin: draftOrigin, touchActivity: true, startWork: true, recordHistory: false },
    )
    pushSessionHistory('draft', {
      widgetId,
      field,
      value,
      drafts: nextDrafts,
      draftFocus: nextFocus,
    }, { origin: draftOrigin })
  }

  function setDraftFocus(widgetId, field) {
    if (field !== 'title' && field !== 'filter') return
    const current = getSession()
    if (current.draftFocus?.widgetId === widgetId && current.draftFocus?.field === field) return
    const nextFocus = { widgetId, field }
    applyPatch(
      {
        dashboardId,
        draftFocus: nextFocus,
      },
      { origin: draftOrigin, touchActivity: true, recordHistory: false },
    )
    pushSessionHistory('focus', {
      widgetId,
      field,
      draftFocus: nextFocus,
    }, { origin: draftOrigin })
  }

  function clearWidgetDrafts(widgetId) {
    const current = getSession()
    const nextDrafts = cloneDrafts(current.drafts)
    const hadWidgetDraft = Object.hasOwn(nextDrafts, widgetId)
    delete nextDrafts[widgetId]
    const nextFocus = current.draftFocus?.widgetId === widgetId ? null : current.draftFocus
    const hadLegacy = current.draft && current.draft.widgetId === widgetId
    if (!hadWidgetDraft && !hadLegacy && nextFocus === current.draftFocus) return
    applyPatch(
      {
        drafts: nextDrafts,
        draftFocus: nextFocus,
        ...(hadLegacy ? { draft: null } : {}),
      },
      { touchActivity: true, recordHistory: false },
    )
    pushSessionHistory('clearDraft', {
      widgetId,
      drafts: nextDrafts,
      draftFocus: nextFocus,
    })
  }

  function recordResumeMarker(snapshot) {
    return pushSessionHistory('resume', {
      workflowStep: snapshot.workflowStep,
      selectedWidgetId: snapshot.selectedWidgetId,
      canvasScroll: snapshot.canvasScroll,
      drafts: snapshot.drafts,
      draftFocus: snapshot.draftFocus,
      fromDeviceId: snapshot.lastDeviceId,
      fromDeviceLabel: snapshot.lastDeviceLabel,
    })
  }

  function recordStartFreshMarker() {
    return pushSessionHistory('startFresh', {})
  }

  function recordNetworkTransition(info) {
    return pushSessionHistory('network', info)
  }

  function setTrackedValue(name, value, { touchActivity = true, startWork = true } = {}) {
    const current = getSession()
    const nextTracked = { ...(current.tracked || {}) }
    if (value === undefined) delete nextTracked[name]
    else nextTracked[name] = value
    if (JSON.stringify(current.tracked?.[name]) === JSON.stringify(value)) return false
    applyPatch(
      {
        dashboardId,
        tracked: nextTracked,
      },
      { origin: draftOrigin, touchActivity, startWork, recordHistory: false },
    )
    return true
  }

  return {
    getSession,
    getSessionHistory,
    setSession,
    setTrackedValue,
    setDraftField,
    setDraftFocus,
    clearWidgetDrafts,
    recordResumeMarker,
    recordStartFreshMarker,
    recordNetworkTransition,
  }
}
