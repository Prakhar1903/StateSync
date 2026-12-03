export function createEventLog(doc, userId, device) {
  const log = doc.getArray('events')
  return {
    log,
    logEvent(op, payload) {
      log.push([{ t: Date.now(), userId, device, op, payload }])
    },
  }
}
