import * as Y from 'yjs'

export const EVENT_SCHEMA_VERSION = 3

export function transactForReplay(doc, change) {
  const origin = Symbol('dashboard replay update')
  let update
  const capture = (bytes, updateOrigin) => {
    if (updateOrigin === origin) update = bytes
  }
  doc.on('update', capture)
  try {
    doc.transact(change, origin)
    return update
  } finally {
    doc.off('update', capture)
  }
}

function cloneState(state) {
  return {
    meta: { ...(state?.meta || {}) },
    widgets: (state?.widgets || []).map(w => ({
      ...w,
      config: { ...(w.config || {}) },
    })),
    fields: { ...(state?.fields || {}) },
    _versions: {
      dataset: state?._versions?.dataset ? { ...state._versions.dataset } : null,
      fields: new Map(state?._versions?.fields || []),
      moves: new Map(state?._versions?.moves || []),
      ancestors: new Map(
        [...(state?._versions?.ancestors || [])].map(([k, v]) => [k, new Set(v)]),
      ),
    },
  }
}

function addAncestor(ancestorsMap, editId, parents) {
  if (!editId) return
  if (!ancestorsMap.has(editId)) ancestorsMap.set(editId, new Set())
  const set = ancestorsMap.get(editId)
  for (const p of parents) {
    if (!p) continue
    set.add(p)
    const pAnc = ancestorsMap.get(p)
    if (pAnc) {
      for (const a of pAnc) set.add(a)
    }
  }
}

function isCausalAfter(ancestorsMap, currentEditId, incomingBaseId) {
  if (!currentEditId) return true
  if (!incomingBaseId) return false
  if (currentEditId === incomingBaseId) return true
  return Boolean(ancestorsMap.get(incomingBaseId)?.has(currentEditId))
}

function shouldLwwApply(ancestorsMap, currentVersion, incomingVersion) {
  if (!currentVersion) return { apply: true, concurrent: false }
  if (incomingVersion.force) return { apply: true, concurrent: false }
  if (isCausalAfter(ancestorsMap, currentVersion.editId, incomingVersion.baseEditId)) {
    return { apply: true, concurrent: false }
  }
  if (isCausalAfter(ancestorsMap, incomingVersion.editId, currentVersion.baseEditId)) {
    return { apply: false, concurrent: true }
  }
  // Concurrent Yjs Y.Map LWW tie-break: higher clientId wins; equal clientId falls back to editId.
  const curClient = Number(currentVersion.clientId || 0)
  const incClient = Number(incomingVersion.clientId || 0)
  if (incClient !== curClient) {
    return { apply: incClient > curClient, concurrent: true }
  }
  return {
    apply: String(incomingVersion.editId || '') >= String(currentVersion.editId || ''),
    concurrent: true,
  }
}

export function createEmptyDashboardState(initial = null) {
  return cloneState({
    meta: initial?.meta || {},
    widgets: initial?.widgets || [],
    fields: initial?.fields || {},
  })
}

export function reduceSharedEvent(prevState, event) {
  const next = cloneState(prevState)
  const { op, payload = {} } = event || {}
  const { ancestors } = next._versions
  let detectedConflict = false

  if (op === 'chooseDataset') {
    if (!next.meta.name) next.meta.name = 'Dashboard studio'
    const version = {
      editId: payload.editId || event.id || `ds-${event.committedSeq || event.t}`,
      baseEditId: payload.baseEditId ?? null,
      clientId: payload.clientId ?? 0,
    }
    addAncestor(ancestors, version.editId, [version.baseEditId])
    const { apply, concurrent } = shouldLwwApply(ancestors, next._versions.dataset, version)
    if (concurrent) detectedConflict = true
    if (apply) {
      next.meta.dataset = payload.dataset
      next._versions.dataset = version
    }
    return { state: next, conflict: detectedConflict }
  }

  if (op === 'addWidget') {
    if (!next.meta.name) next.meta.name = 'Dashboard studio'
    if (!next.widgets.some(w => w.id === payload.id)) {
      next.widgets.push({
        id: payload.id,
        type: payload.type,
        title: payload.title,
        config: { filter: payload.filter ?? '' },
        x: payload.x,
        y: payload.y,
      })
    }
    return { state: next, conflict: false }
  }

  if (op === 'moveWidget') {
    const widget = next.widgets.find(w => w.id === payload.id)
    if (!widget) return { state: next, conflict: false }
    const version = {
      editId: payload.moveId || event.id || `mv-${event.committedSeq || event.t}`,
      baseEditId: payload.baseMoveId ?? null,
      clientId: payload.clientId ?? 0,
    }
    addAncestor(ancestors, version.editId, [version.baseEditId])
    const prevMove = next._versions.moves.get(payload.id)
    const { apply } = shouldLwwApply(ancestors, prevMove, version)
    if (apply) {
      widget.x = payload.x
      widget.y = payload.y
      next._versions.moves.set(payload.id, version)
    }
    return { state: next, conflict: false }
  }

  if (op === 'editWidget') {
    const widget = next.widgets.find(w => w.id === payload.id)
    if (!widget) return { state: next, conflict: false }
    const edits = Array.isArray(payload.edits) && payload.edits.length
      ? payload.edits
      : [
        ...(typeof payload.title === 'string'
          ? [{ field: 'title', proposedValue: payload.title, editId: `${event.id}-title`, baseEditId: null, clientId: payload.clientId ?? 0 }]
          : []),
        ...(typeof payload.filter === 'string'
          ? [{ field: 'filter', proposedValue: payload.filter, editId: `${event.id}-filter`, baseEditId: null, clientId: payload.clientId ?? 0 }]
          : []),
      ]

    for (const edit of edits) {
      const fKey = `${payload.id}:${edit.field}`
      const version = {
        editId: edit.editId,
        baseEditId: edit.baseEditId ?? null,
        clientId: edit.clientId ?? payload.clientId ?? 0,
      }
      addAncestor(ancestors, version.editId, [version.baseEditId])
      const prevVer = next._versions.fields.get(fKey)
      const { apply, concurrent } = shouldLwwApply(ancestors, prevVer, version)
      if (concurrent) detectedConflict = true
      if (apply) {
        if (edit.field === 'title') widget.title = edit.proposedValue
        else widget.config[edit.field] = edit.proposedValue
        next._versions.fields.set(fKey, version)
      }
    }
    return { state: next, conflict: detectedConflict }
  }

  if (op === 'deleteWidget') {
    const idx = next.widgets.findIndex(w => w.id === payload.id)
    if (idx !== -1) next.widgets.splice(idx, 1)
    return { state: next, conflict: false }
  }

  if (op === 'editField') {
    const targetId = payload.targetId || payload.widgetId || 'fields'
    const edits = Array.isArray(payload.edits) && payload.edits.length
      ? payload.edits
      : [{
          field: payload.field,
          proposedValue: payload.value,
          editId: payload.editId || event.id || `fld-${event.committedSeq || event.t}`,
          baseEditId: payload.baseEditId ?? null,
          clientId: payload.clientId ?? 0,
        }]
    for (const edit of edits) {
      if (!edit?.field) continue
      const fKey = `${targetId}:${edit.field}`
      const version = {
        editId: edit.editId,
        baseEditId: edit.baseEditId ?? null,
        clientId: edit.clientId ?? payload.clientId ?? 0,
      }
      addAncestor(ancestors, version.editId, [version.baseEditId])
      const prevVer = next._versions.fields.get(fKey)
      const { apply, concurrent } = shouldLwwApply(ancestors, prevVer, version)
      if (concurrent) detectedConflict = true
      if (apply) {
        next.fields[fKey] = edit.proposedValue
        next._versions.fields.set(fKey, version)
      }
    }
    return { state: next, conflict: detectedConflict }
  }

  if (op === 'resolveConflict') {
    const targetId = payload.targetId || payload.widgetId
    const widget = next.widgets.find(w => w.id === targetId)
    const fKey = `${targetId}:${payload.field}`
    const resEditId = payload.resolutionEditId || `res-${payload.conflictId}-${payload.choice}`
    const parents = Array.isArray(payload.editIds) ? payload.editIds : []
    addAncestor(ancestors, resEditId, parents)
    const version = {
      editId: resEditId,
      baseEditId: parents[0] ?? null,
      clientId: payload.clientId ?? 0,
      force: true,
    }
    next._versions.fields.set(fKey, version)
    if (widget) {
      if (payload.field === 'title') widget.title = payload.chosenValue
      else widget.config[payload.field] = payload.chosenValue
    } else {
      next.fields[fKey] = payload.chosenValue
    }
    return { state: next, conflict: true }
  }

  return { state: next, conflict: false }
}

export function publicDashboardState(internalState) {
  const result = {
    meta: { ...(internalState?.meta || {}) },
    widgets: (internalState?.widgets || []).map(w => ({
      id: w.id,
      type: w.type,
      title: w.title,
      config: { ...(w.config || {}) },
      x: w.x,
      y: w.y,
    })),
  }
  if (internalState?.fields && Object.keys(internalState.fields).length > 0) {
    result.fields = { ...internalState.fields }
  }
  return result
}

export function createInitialSessionReplayState(initial = null) {
  return {
    workflowStep: initial?.workflowStep ?? 1,
    selectedWidgetId: initial?.selectedWidgetId ?? null,
    canvasScroll: initial?.canvasScroll ? { ...initial.canvasScroll } : { x: 0, y: 0 },
    drafts: structuredClone(initial?.drafts || {}),
    draftFocus: initial?.draftFocus ? { ...initial.draftFocus } : null,
    online: initial?.online ?? true,
    simulatedMode: initial?.simulatedMode ?? 'online',
  }
}

export function reduceSessionEvent(prevSession, event) {
  const next = {
    ...prevSession,
    canvasScroll: { ...(prevSession.canvasScroll || { x: 0, y: 0 }) },
    drafts: structuredClone(prevSession.drafts || {}),
    draftFocus: prevSession.draftFocus ? { ...prevSession.draftFocus } : null,
  }
  const { kind, payload = {} } = event || {}

  if (kind === 'step') {
    next.workflowStep = payload.workflowStep ?? next.workflowStep
  } else if (kind === 'select') {
    next.selectedWidgetId = payload.selectedWidgetId ?? null
  } else if (kind === 'scroll') {
    next.canvasScroll = payload.canvasScroll ? { ...payload.canvasScroll } : next.canvasScroll
  } else if (kind === 'draft') {
    next.drafts = structuredClone(payload.drafts || {})
    next.draftFocus = payload.draftFocus ? { ...payload.draftFocus } : null
  } else if (kind === 'focus') {
    next.draftFocus = payload.draftFocus ? { ...payload.draftFocus } : null
  } else if (kind === 'clearDraft') {
    next.drafts = structuredClone(payload.drafts || {})
    next.draftFocus = payload.draftFocus ? { ...payload.draftFocus } : null
  } else if (kind === 'resume') {
    if (payload.workflowStep != null) next.workflowStep = payload.workflowStep
    if ('selectedWidgetId' in payload) next.selectedWidgetId = payload.selectedWidgetId ?? null
    if (payload.canvasScroll) next.canvasScroll = { ...payload.canvasScroll }
    if (payload.drafts) next.drafts = structuredClone(payload.drafts)
    if ('draftFocus' in payload) next.draftFocus = payload.draftFocus ? { ...payload.draftFocus } : null
  } else if (kind === 'startFresh') {
    next.workflowStep = 1
    next.selectedWidgetId = null
    next.canvasScroll = { x: 0, y: 0 }
    next.drafts = {}
    next.draftFocus = null
  } else if (kind === 'network') {
    if (typeof payload.effectiveOnline === 'boolean') next.online = payload.effectiveOnline
    if (payload.simulatedMode) next.simulatedMode = payload.simulatedMode
  }

  return next
}

export function describeSharedEvent(event) {
  const p = event.payload || {}
  switch (event.op) {
    case 'chooseDataset': return `Dataset → ${p.dataset}`
    case 'addWidget': return `Add ${p.type}: ${p.title || p.id?.slice(0, 6)}`
    case 'moveWidget': return `Move widget to (${p.x}, ${p.y})`
    case 'editWidget': {
      const parts = []
      if ('title' in p) parts.push(`title "${p.title}"`)
      if ('filter' in p) parts.push(`filter "${p.filter}"`)
      return `Edit ${parts.join(' & ') || 'widget'}`
    }
    case 'deleteWidget': return `Delete widget ${p.id?.slice(0, 6) || ''}`
    case 'editField': return `Field ${p.field}: "${String(p.value ?? '').slice(0, 24)}"`
    case 'resolveConflict': return `Resolve conflict (${p.choice}: "${p.chosenValue}")`
    case 'publishValidate': return 'Publish: Validate'
    case 'publishSnapshot': return `Publish: Snapshot ${p.snapshotId || ''}`
    case 'publishConfirm': return 'Publish: Confirm'
    default: return event.op || 'Shared event'
  }
}

export function describeSessionEvent(event) {
  const p = event.payload || {}
  switch (event.kind) {
    case 'step': return `Step → ${p.workflowStep}`
    case 'select': return p.selectedWidgetId ? `Select widget ${p.selectedWidgetId.slice(0, 6)}` : 'Clear selection'
    case 'scroll': return `Scroll (${p.canvasScroll?.x ?? 0}, ${p.canvasScroll?.y ?? 0})`
    case 'draft': return `Draft ${p.field}: "${p.value}"`
    case 'focus': return `Focus ${p.field}`
    case 'clearDraft': return 'Clear applied draft'
    case 'resume': return 'Resume session'
    case 'startFresh': return 'Start fresh'
    case 'network': return p.effectiveOnline ? `Network online (${p.simulatedMode || 'online'})` : `Network offline (${p.simulatedMode || 'offline'})`
    default: return event.kind || 'Session event'
  }
}

export function buildReplayTimeline({
  checkpoint = null,
  sharedEvents = [],
  commitMeta = {},
  sessionEvents = [],
  selectedDeviceId = null,
  currentDeviceId = null,
  currentDeviceLabel = null,
}) {
  const cp = checkpoint || {
    cursorIndex: 0,
    cursorSeq: 0,
    hasLegacyHistory: false,
    checkpointState: { meta: {}, widgets: [] },
    capturedAt: 0,
  }

  const cursorIndex = cp.cursorIndex || 0
  const legacyEvents = sharedEvents.slice(0, cursorIndex)
  const postCheckpointRaw = sharedEvents.slice(cursorIndex).filter(ev => {
    if (!ev) return false
    if ((ev.schemaVersion ?? 1) >= 2) return true
    return ['chooseDataset', 'addWidget', 'moveWidget', 'editWidget', 'deleteWidget', 'resolveConflict'].includes(ev.op)
  })

  // Order post-checkpoint shared events authoritatively by committedSeq (pending uncommitted after)
  const annotatedShared = postCheckpointRaw.map((ev, idx) => {
    const meta = ev.id ? commitMeta[ev.id] : null
    return {
      ...ev,
      committedSeq: meta?.seq ?? (Number.MAX_SAFE_INTEGER - postCheckpointRaw.length + idx),
      committedAt: meta?.committedAt ?? ev.t,
      isCommitted: Boolean(meta?.seq),
      source: 'shared',
    }
  }).sort((a, b) => (a.committedSeq - b.committedSeq) || (a.t - b.t))

  // Discover devices in session history
  const deviceMap = new Map()
  if (currentDeviceId) {
    deviceMap.set(currentDeviceId, currentDeviceLabel || `Device ${currentDeviceId.slice(0, 4)}`)
  }
  for (const sev of sessionEvents) {
    if (sev?.deviceId && !deviceMap.has(sev.deviceId)) {
      deviceMap.set(sev.deviceId, sev.deviceLabel || `Device ${sev.deviceId.slice(0, 4)}`)
    }
  }
  const activeDeviceId = selectedDeviceId && deviceMap.has(selectedDeviceId)
    ? selectedDeviceId
    : (currentDeviceId || [...deviceMap.keys()][0] || null)

  const deviceSessionEvents = sessionEvents
    .filter(sev => sev && (!activeDeviceId || sev.deviceId === activeDeviceId) && (sev.t ?? 0) >= (cp.capturedAt ? cp.capturedAt - 1 : 0))
    .map((sev, idx) => ({ ...sev, _order: idx, source: 'session' }))

  // Interleave shared events (preserving strict committedSeq order) and device session events by t
  const combined = []
  let si = 0
  let pi = 0
  while (si < annotatedShared.length || pi < deviceSessionEvents.length) {
    if (si >= annotatedShared.length) {
      combined.push(deviceSessionEvents[pi++])
    } else if (pi >= deviceSessionEvents.length) {
      combined.push(annotatedShared[si++])
    } else if ((annotatedShared[si].t ?? 0) <= (deviceSessionEvents[pi].t ?? 0)) {
      combined.push(annotatedShared[si++])
    } else {
      combined.push(deviceSessionEvents[pi++])
    }
  }

  let sharedState = createEmptyDashboardState(cp.checkpointState)
  let sessionState = createInitialSessionReplayState()
  const replayDoc = cp.dashboardUpdate instanceof Uint8Array || !checkpoint
    ? new Y.Doc()
    : null
  if (replayDoc && cp.dashboardUpdate) Y.applyUpdate(replayDoc, cp.dashboardUpdate)
  let dashboard = publicDashboardState(sharedState)

  const frames = [{
    index: 0,
    kind: 'checkpoint',
    source: 'checkpoint',
    t: cp.capturedAt || 0,
    label: cp.hasLegacyHistory
      ? `Starting checkpoint (${legacyEvents.length} older incomplete events)`
      : 'Initial dashboard state',
    markers: cp.hasLegacyHistory ? ['checkpoint', 'incomplete'] : ['checkpoint'],
    dashboard,
    session: createInitialSessionReplayState(sessionState),
    event: null,
  }]

  for (const item of combined) {
    if (item.source === 'shared') {
      const res = reduceSharedEvent(sharedState, item)
      sharedState = res.state
      if (replayDoc && item.payload?.dashboardUpdate instanceof Uint8Array) {
        Y.applyUpdate(replayDoc, item.payload.dashboardUpdate)
        dashboard = {
          meta: replayDoc.getMap('meta').toJSON(),
          widgets: replayDoc.getArray('widgets').toJSON(),
        }
        const docFields = replayDoc.getMap('fields').toJSON()
        if (Object.keys(docFields).length > 0) dashboard.fields = docFields
      } else if (!replayDoc || ['chooseDataset', 'addWidget', 'moveWidget', 'editWidget', 'editField', 'deleteWidget', 'resolveConflict'].includes(item.op)) {
        dashboard = publicDashboardState(sharedState)
      }
      const markers = []
      if (item.offline) markers.push('offline')
      if (res.conflict || item.op === 'resolveConflict') markers.push('conflict')
      if (!item.isCommitted) markers.push('pending')
      frames.push({
        index: frames.length,
        kind: item.op,
        source: 'shared',
        id: item.id,
        t: item.t,
        committedSeq: item.isCommitted ? item.committedSeq : null,
        deviceId: item.device,
        userId: item.userId,
        label: describeSharedEvent(item),
        markers,
        dashboard,
        session: {
          ...sessionState,
          canvasScroll: { ...sessionState.canvasScroll },
          drafts: structuredClone(sessionState.drafts),
          draftFocus: sessionState.draftFocus ? { ...sessionState.draftFocus } : null,
        },
        event: item,
      })
    } else {
      sessionState = reduceSessionEvent(sessionState, item)
      const markers = []
      if (item.offline || (item.kind === 'network' && item.payload?.effectiveOnline === false)) {
        markers.push('offline')
      }
      if (item.kind === 'resume') markers.push('resume')
      if (item.kind === 'network' && item.payload?.effectiveOnline === true) markers.push('online')
      frames.push({
        index: frames.length,
        kind: item.kind,
        source: 'session',
        id: item.id,
        t: item.t,
        deviceId: item.deviceId,
        deviceLabel: item.deviceLabel,
        label: describeSessionEvent(item),
        markers,
        dashboard,
        session: {
          ...sessionState,
          canvasScroll: { ...sessionState.canvasScroll },
          drafts: structuredClone(sessionState.drafts),
          draftFocus: sessionState.draftFocus ? { ...sessionState.draftFocus } : null,
        },
        event: item,
      })
    }
  }

  replayDoc?.destroy()
  return {
    frames,
    checkpoint: cp,
    hasLegacyHistory: Boolean(cp.hasLegacyHistory),
    legacyCount: legacyEvents.length,
    incompleteLabel: cp.hasLegacyHistory
      ? `Older history incomplete (${legacyEvents.length} pre-checkpoint events)`
      : null,
    devices: [...deviceMap.entries()].map(([deviceId, deviceLabel]) => ({ deviceId, deviceLabel })),
    selectedDeviceId: activeDeviceId,
  }
}
