import * as Y from 'yjs'
import { createConflictController, detectConflicts } from './conflicts.js'
import { createDocumentState, createId, widgetTypes } from './documentState.js'
import { createEventLog } from './eventLog.js'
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
  createIdentityClient,
  createInitialSessionReplayState,
  createNetworkSimulator,
  detectConflicts,
  getDeviceLabel,
  normalizeSessionData,
  reduceSessionEvent,
  reduceSharedEvent,
  widgetTypes,
}

export function getDeviceId() {
  const key = 'statesync-device'
  let id = localStorage.getItem(key)
  if (!id) {
    id = createId()
    localStorage.setItem(key, id)
  }
  return id
}

export function createStateSync({
  userId,
  dashboardId,
  serverUrl,
  deviceId = getDeviceId(),
  identity = createIdentityClient({ serverUrl }),
}) {
  const rooms = [`dashboard:${dashboardId}`, `session:${userId}`, `log:${dashboardId}`]
    .map(name => [name, new Y.Doc({ guid: name })])
  const [, session] = rooms[1]
  const network = connectRooms({
    rooms,
    serverUrl,
    userId,
    dashboardId,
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
  const sessionApi = createSessionState(session, dashboardId, deviceId, network.isEffectiveOnline)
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
    dashboardId,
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
  })
  const unsubscribeConflictMetrics = conflictApi.onConflictsChange(conflicts => {
    network.recordMetricsConflicts(conflicts)
  })
  const wrappedResolveConflict = (conflictId, choice) => {
    const ok = conflictApi.resolveConflict(conflictId, choice)
    if (ok) network.recordMetricsConflictResolved(conflictId)
    return ok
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
    get doc() {
      return network.getDoc()
    },
    session,
    deviceId,
    deviceLabel,
    getReplayTimeline,
    onReplayChange,
    ...eventLog,
    ...sessionApi,
    ...publishApi,
    ...recoveryApi,
    ...conflictApi,
    resolveConflict: wrappedResolveConflict,
    ...network,
    ready,
    destroy() {
      unsubscribeTransition()
      unsubscribeConflictMetrics()
      conflictApi.destroyConflicts()
      recoveryApi.destroyRecovery()
      network.destroy()
    },
  }
}
