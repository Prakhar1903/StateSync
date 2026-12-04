import * as Y from 'yjs'
import { createConflictController, detectConflicts } from './conflicts.js'
import { createDocumentState, createId, widgetTypes } from './documentState.js'
import { createEventLog } from './eventLog.js'
import { createIdentityClient } from './identity.js'
import { connectRooms } from './provider.js'
import { createPublishController } from './publishState.js'
import { buildRecoverySummary, createRecoveryController } from './recovery.js'
import { countDraftChanges, createSessionState, getDeviceLabel, normalizeSessionData } from './sessionState.js'

export {
  buildRecoverySummary,
  countDraftChanges,
  createConflictController,
  createDocumentState,
  createIdentityClient,
  detectConflicts,
  getDeviceLabel,
  normalizeSessionData,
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
  const eventLog = createEventLog(network.getLogDoc, userId, deviceId, network.canEdit, id => network.attachLogEvent(id))
  const sessionApi = createSessionState(session, dashboardId, deviceId)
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
  })
  const conflictApi = createConflictController({
    getDoc: network.getDoc,
    onDocChange: network.onDocChange,
    deviceId,
    logEvent: eventLog.logEvent,
    canEdit: network.canEdit,
  })

  const ready = network.ready.then(() => {
    recoveryApi.captureRecovery()
  })

  return {
    get doc() {
      return network.getDoc()
    },
    session,
    deviceId,
    deviceLabel: getDeviceLabel(deviceId),
    ...eventLog,
    ...sessionApi,
    ...publishApi,
    ...recoveryApi,
    ...conflictApi,
    ...network,
    ready,
    destroy() {
      conflictApi.destroyConflicts()
      recoveryApi.destroyRecovery()
      network.destroy()
    },
  }
}
