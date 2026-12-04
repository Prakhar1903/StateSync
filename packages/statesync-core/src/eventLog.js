import { createId } from './documentState.js'

export function createEventLog(getDoc, userId, device, canEdit = () => true, onLogEntry = null) {
  const resolveDoc = typeof getDoc === 'function' ? getDoc : () => getDoc
  return {
    get log() {
      return resolveDoc().getArray('events')
    },
    logEvent(op, payload) {
      if (!canEdit()) return null
      const id = createId()
      resolveDoc().getArray('events').push([{ id, t: Date.now(), userId, device, op, payload }])
      onLogEntry?.(id)
      return id
    },
  }
}
