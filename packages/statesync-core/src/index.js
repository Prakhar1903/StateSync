import * as Y from 'yjs'
import { createDocumentState, createId, widgetTypes } from './documentState.js'
import { createEventLog } from './eventLog.js'
import { connectRooms } from './provider.js'
import { createSessionState } from './sessionState.js'

export { createDocumentState, widgetTypes }

export function getDeviceId() {
  const key = 'statesync-device'
  let id = localStorage.getItem(key)
  if (!id) {
    id = createId()
    localStorage.setItem(key, id)
  }
  return id
}

export function createStateSync({ userId, dashboardId, serverUrl, deviceId = getDeviceId() }) {
  const rooms = [`dashboard:${dashboardId}`, `session:${userId}`, `log:${dashboardId}`]
    .map(name => [name, new Y.Doc({ guid: name })])
  const [, doc] = rooms[0]
  const [, session] = rooms[1]
  const [, logDoc] = rooms[2]
  return {
    doc,
    session,
    ...createEventLog(logDoc, userId, deviceId),
    ...createSessionState(session, dashboardId),
    ...connectRooms({ rooms, serverUrl, userId, dashboardId, deviceId }),
  }
}
