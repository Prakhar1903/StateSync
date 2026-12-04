import { createId } from './documentState.js'
import { EVENT_SCHEMA_VERSION } from './replay.js'

export function createEventLog(
  getDoc,
  userId,
  device,
  canEdit = () => true,
  onLogEntry = null,
  isEffectiveOnline = () => (typeof navigator?.onLine === 'boolean' ? navigator.onLine : true),
) {
  const resolveDoc = typeof getDoc === 'function' ? getDoc : () => getDoc
  return {
    get log() {
      return resolveDoc().getArray('events')
    },
    logEvent(op, payload) {
      if (!canEdit()) return null
      const id = createId()
      resolveDoc().getArray('events').push([{
        schemaVersion: EVENT_SCHEMA_VERSION,
        id,
        t: Date.now(),
        userId,
        device,
        op,
        payload,
        offline: !isEffectiveOnline(),
      }])
      onLogEntry?.(id)
      return id
    },
  }
}
