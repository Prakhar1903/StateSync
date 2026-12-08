import * as Y from 'yjs'
import { createConflictController, defaultFieldAdapter, detectConflicts } from './conflicts.js'
import { createDocumentState, createId, widgetTypes } from './documentState.js'
import { createDomTrackers, getElementFieldKey, isTrackableInput } from './domTrackers.js'
import { createEventLog } from './eventLog.js'
import { createFieldState } from './fieldState.js'
import { createIdentityClient } from './identity.js'
import { SIMULATION_MODES, createNetworkSimulator } from './networkSim.js'
import { connectRooms } from './provider.js'
import { createPublishController } from './publishState.js'
import { buildRecoverySummary, createRecoveryController } from './recovery.js'
import {
  EVENT_SCHEMA_VERSION,
  buildReplayTimeline,
  createEmptyDashboardState,
  createInitialSessionReplayState,
  reduceSessionEvent,
  reduceSharedEvent,
} from './replay.js'
import { countDraftChanges, createSessionState, getDeviceLabel, normalizeSessionData } from './sessionState.js'

export {
  EVENT_SCHEMA_VERSION,
  SIMULATION_MODES,
  buildRecoverySummary,
  buildReplayTimeline,
  countDraftChanges,
  createConflictController,
  createDocumentState,
  createEmptyDashboardState,
  createFieldState,
  createIdentityClient,
  createInitialSessionReplayState,
  createNetworkSimulator,
  defaultFieldAdapter,
  detectConflicts,
  getDeviceLabel,
  getElementFieldKey,
  isTrackableInput,
  normalizeSessionData,
  reduceSessionEvent,
  reduceSharedEvent,
  widgetTypes,
}

/**
 * Returns or provisions the persistent per-browser-profile device identifier.
 * @returns {string}
 */
export function getDeviceId() {
  const key = 'statesync-device'
  let id = localStorage.getItem(key)
  if (!id) {
    id = createId()
    localStorage.setItem(key, id)
  }
  return id
}

function sanitizeSegment(value, fallback) {
  const cleaned = String(value || fallback)
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || fallback
}

function resolveRoomPlan({ appId = 'dashboard', docId, dashboardId, userId, scope }) {
  const safeApp = sanitizeSegment(appId, 'dashboard')
  const effectiveScope = scope || (safeApp === 'dashboard' ? 'shared' : 'private')

  if (safeApp === 'dashboard' && effectiveScope === 'shared') {
    const resolvedDocId = sanitizeSegment(docId || dashboardId, 'studio')
    return {
      appId: 'dashboard',
      docId: resolvedDocId,
      roomNames: [`dashboard:${resolvedDocId}`, `session:${userId}`, `log:${resolvedDocId}`],
      outboxScope: JSON.stringify([userId, resolvedDocId]),
      cachePrefix: userId,
    }
  }

  const resolvedDocId = sanitizeSegment(docId || dashboardId, safeApp)
  const roomTarget = resolvedDocId === safeApp ? safeApp : `${safeApp}-${resolvedDocId}`
  if (effectiveScope === 'shared') {
    return {
      appId: safeApp,
      docId: resolvedDocId,
      roomNames: [
        `dashboard:${roomTarget}`,
        `session:${safeApp}.${userId}`,
        `log:${roomTarget}`,
      ],
      outboxScope: JSON.stringify([safeApp, userId, resolvedDocId]),
      cachePrefix: `${safeApp}:${userId}`,
    }
  }

  return {
    appId: safeApp,
    docId: resolvedDocId,
    roomNames: [
      `private:${roomTarget}.${userId}`,
      `session:${safeApp}.${userId}`,
      `private:${roomTarget}-log.${userId}`,
    ],
    outboxScope: JSON.stringify([safeApp, userId, resolvedDocId]),
    cachePrefix: `${safeApp}:${userId}`,
  }
}

/**
 * Creates a StateSync client managing offline-first Yjs document sync, durable
 * session continuity, replay history, network simulation, metrics, and conflicts.
 *
 * @param {object} config
 * @param {string} [config.appId='dashboard'] Application namespace isolating rooms, outbox, and IDB caches.
 * @param {string} [config.docId] Document identifier within the application.
 * @param {string} [config.dashboardId] Legacy alias for `docId`.
 * @param {'shared'|'private'} [config.scope] Room visibility (`shared` for collaborative docs, `private` for owner-only docs).
 * @param {string} config.userId Authenticated user identifier.
 * @param {string} config.serverUrl WebSocket or HTTP origin of the StateSync sync server.
 * @param {string} [config.token] Optional pre-issued bearer token for `userId`.
 * @param {string} [config.deviceId] Stable device identifier (defaults to persistent `getDeviceId()`).
 * @param {ReturnType<typeof createIdentityClient>} [config.identity] Custom identity client instance.
 * @param {object} [config.fieldAdapter] Optional adapter customizing conflict extraction & resolution.
 */
export function createStateSync({
  appId = 'dashboard',
  docId,
  dashboardId,
  scope,
  userId,
  serverUrl,
  token = null,
  deviceId = getDeviceId(),
  identity = createIdentityClient({ serverUrl }),
  fieldAdapter = defaultFieldAdapter,
}) {
  if (token) {
    const existing = identity.getStoredAuth(userId)
    if (!existing || existing.token !== token) {
      identity.setStoredAuth(userId, {
        userId,
        name: existing?.name || userId,
        role: existing?.role || null,
        token,
      })
    }
  }

  const plan = resolveRoomPlan({ appId, docId, dashboardId, userId, scope })
  const rooms = plan.roomNames.map(name => [name, new Y.Doc({ guid: name })])
  const [, session] = rooms[1]
  const network = connectRooms({
    rooms,
    serverUrl,
    userId,
    dashboardId: plan.docId,
    appId: plan.appId,
    outboxScope: plan.outboxScope,
    cachePrefix: plan.cachePrefix,
    sessionRoomName: plan.roomNames[1],
    deviceId,
    identity,
    createActionId: createId,
  })
  const deviceLabel = getDeviceLabel(deviceId)
  const eventLog = createEventLog(
    network.getLogDoc,
    userId,
    deviceId,
    network.canEdit,
    id => network.attachLogEvent(id),
    network.isEffectiveOnline,
  )
  const sessionApi = createSessionState(session, plan.docId, deviceId, network.isEffectiveOnline)
  const domTrackers = createDomTrackers({ sessionApi })

  const unsubscribeTransition = network.onEffectiveNetworkTransition(info => {
    sessionApi.recordNetworkTransition(info)
  })
  const publishApi = createPublishController({
    getDoc: network.getDoc,
    getSession: sessionApi.getSession,
    setSession: sessionApi.setSession,
    logEvent: eventLog.logEvent,
    canEdit: network.canEdit,
  })
  const recoveryApi = createRecoveryController({
    session,
    getSession: sessionApi.getSession,
    setSession: sessionApi.setSession,
    dashboardId: plan.docId,
    deviceId,
    recordResumeMarker: sessionApi.recordResumeMarker,
    recordStartFreshMarker: sessionApi.recordStartFreshMarker,
  })
  const conflictApi = createConflictController({
    getDoc: network.getDoc,
    onDocChange: network.onDocChange,
    deviceId,
    logEvent: eventLog.logEvent,
    canEdit: network.canEdit,
    fieldAdapter,
  })
  const unsubscribeConflictMetrics = conflictApi.onConflictsChange(conflicts => {
    network.recordMetricsConflicts(conflicts)
  })
  const wrappedResolveConflict = (conflictId, choice) => {
    const ok = conflictApi.resolveConflict(conflictId, choice)
    if (ok) network.recordMetricsConflictResolved(conflictId)
    return ok
  }

  function getDocState() {
    let activeDoc = network.getDoc()
    let docApi = createDocumentState(activeDoc, eventLog.logEvent, {
      canEdit: network.canEdit,
      deviceId,
    })
    return {
      get: () => {
        if (network.getDoc() !== activeDoc) {
          activeDoc = network.getDoc()
          docApi = createDocumentState(activeDoc, eventLog.logEvent, {
            canEdit: network.canEdit,
            deviceId,
          })
        }
        return docApi
      },
    }
  }

  const docStateHolder = getDocState()

  function readFields(targetId = null) {
    return createFieldState(network.getDoc(), eventLog.logEvent, {
      canEdit: network.canEdit,
      deviceId,
    }).read(targetId)
  }

  /**
   * Updates a conflict-tracked shared field stored in `doc.getMap('fields')`.
   * Skips writing during a recovery restore pass or if the value is unchanged.
   *
   * @param {string} targetId Logical entity identifier (e.g. `'loan'`).
   * @param {string} field Field name inside that entity (e.g. `'amount'`).
   * @param {unknown} value Next field value.
   * @param {{ label?: string }} [options]
   * @returns {boolean} True when a mutation was recorded.
   */
  function editField(targetId, field, value, options = {}) {
    if (domTrackers.isRestoring()) return false
    return createFieldState(network.getDoc(), eventLog.logEvent, {
      canEdit: network.canEdit,
      deviceId,
    }).editField(targetId, field, value, options)
  }

  /**
   * Subscribes to shared `fields` changes across replica updates and doc resets.
   * @param {(fields: object) => void} callback
   * @param {string|null} [targetId=null]
   * @returns {() => void} Unsubscribe handler.
   */
  function onFieldsChange(callback, targetId = null) {
    let currentDoc = network.getDoc()
    let unsubMap = createFieldState(currentDoc, eventLog.logEvent, {
      canEdit: network.canEdit,
      deviceId,
    }).onChange(callback, targetId)
    const unsubDoc = network.onDocChange(nextDoc => {
      if (nextDoc === currentDoc) return
      unsubMap()
      currentDoc = nextDoc
      unsubMap = createFieldState(currentDoc, eventLog.logEvent, {
        canEdit: network.canEdit,
        deviceId,
      }).onChange(callback, targetId)
      callback(readFields(targetId))
    })
    callback(readFields(targetId))
    return () => {
      unsubMap()
      unsubDoc()
    }
  }

  function resumeRecovery() {
    const snapshot = recoveryApi.resumeRecovery()
    if (snapshot) {
      domTrackers.applyResume(snapshot)
    }
    return snapshot
  }

  function getReplayTimeline(selectedDeviceId = null) {
    const logDoc = network.getLogDoc()
    const replayMeta = logDoc.getMap('replayMeta')
    const checkpoint = replayMeta.get('checkpoint') || null
    const sharedEvents = logDoc.getArray('events').toJSON()
    const commitMeta = logDoc.getMap('commitMeta').toJSON()
    const sessionEvents = sessionApi.getSessionHistory()
    return buildReplayTimeline({
      checkpoint,
      sharedEvents,
      commitMeta,
      sessionEvents,
      selectedDeviceId,
      currentDeviceId: deviceId,
      currentDeviceLabel: deviceLabel,
    })
  }

  function onReplayChange(callback, getSelectedDeviceId = () => null) {
    let logDoc = network.getLogDoc()
    const emit = () => callback(getReplayTimeline(getSelectedDeviceId()))
    logDoc.on('update', emit)
    session.on('update', emit)
    const unsubDoc = network.onDocChange(() => {
      const nextLogDoc = network.getLogDoc()
      if (nextLogDoc !== logDoc) {
        logDoc.off('update', emit)
        logDoc = nextLogDoc
        logDoc.on('update', emit)
      }
      emit()
    })
    emit()
    return () => {
      logDoc.off('update', emit)
      session.off('update', emit)
      unsubDoc()
    }
  }

  const ready = network.ready.then(() => {
    recoveryApi.captureRecovery()
  })

  return {
    appId: plan.appId,
    docId: plan.docId,
    userId,
    get doc() {
      return network.getDoc()
    },
    get document() {
      return docStateHolder.get()
    },
    session,
    deviceId,
    deviceLabel,
    getReplayTimeline,
    onReplayChange,
    /**
     * Registers named session state to capture and restore during `resumeRecovery()`.
     * @param {string} name
     * @param {{ get?: () => unknown, set?: (value: unknown) => void, subscribe?: (notify: () => void) => (() => void) }} handlers
     */
    track: domTrackers.track,
    /**
     * Captures the current value from one or all `track()` registrations.
     * @param {string|null} [name=null]
     */
    capture: domTrackers.capture,
    /**
     * Tracks and restores scroll offsets on a DOM container without re-emitting scroll events on restore.
     * @param {string|Element} selectorOrElement
     * @param {object} [options]
     */
    trackScroll: domTrackers.trackScroll,
    /**
     * Captures and restores opt-in form inputs while excluding passwords, file inputs, hidden fields, and payment fields (`autocomplete="cc-*"`).
     * @param {string|Element} formOrSelector
     * @param {object} [options]
     */
    trackInputs: domTrackers.trackInputs,
    /**
     * Registers a listener invoked when the user clicks Resume in a recovery banner.
     * @param {(snapshot: object) => void} callback
     */
    onResume: domTrackers.onResume,
    isRestoring: domTrackers.isRestoring,
    editField,
    getFields: readFields,
    onFieldsChange,
    ...eventLog,
    ...sessionApi,
    ...publishApi,
    ...recoveryApi,
    resumeRecovery,
    ...conflictApi,
    resolveConflict: wrappedResolveConflict,
    ...network,
    ready,
    destroy() {
      domTrackers.destroy()
      unsubscribeTransition()
      unsubscribeConflictMetrics()
      conflictApi.destroyConflicts()
      recoveryApi.destroyRecovery()
      network.destroy()
    },
  }
}
