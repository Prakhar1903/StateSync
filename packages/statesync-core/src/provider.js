import { IndexeddbPersistence } from 'y-indexeddb'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { createNetworkStatus } from './network.js'
import { openOutbox } from './outbox.js'
import { draftOrigin } from './sessionState.js'

const draftDelay = 300
const retryDelay = 1000

export function connectRooms({ rooms, serverUrl, userId, dashboardId, deviceId }) {
  const pending = new Set()
  const scope = JSON.stringify([userId, dashboardId])
  const abort = new AbortController()
  let outbox
  let destroyed = false
  let running = false
  let timer
  let retryAt = 0

  const base = new URL(serverUrl)
  const httpBase = new URL(base)
  httpBase.protocol = base.protocol === 'wss:' ? 'https:' : 'http:'
  const endpoint = base.href.replace(/\/$/, '')
  const durableEndpoint = httpBase.href.replace(/\/$/, '') + '/durable/'

  const connections = rooms.map(([name, doc]) => {
    const cache = new IndexeddbPersistence(name, doc)
    // WebSocket replicas only receive server state. Browser edits go through the
    // durable outbox, so y-websocket cannot transmit a draft before its deadline.
    const replica = new Y.Doc()
    const provider = new WebsocketProvider(endpoint, name, replica, {
      connect: false,
      disableBc: true,
      params: { userId, deviceId },
    })
    replica.on('update', update => Y.applyUpdate(doc, update, provider))
    return { name, doc, cache, replica, provider, draftUntil: 0 }
  })
  const network = createNetworkStatus(connections.map(room => room.provider), () => pending.size)

  function schedule() {
    clearTimeout(timer)
    if (destroyed || !outbox || running || !navigator.onLine) return
    const available = connections.filter(room => room.provider.synced
      && [...pending].some(batch => batch.room === room.name))
    if (!available.length) return
    const earliest = Math.min(...available.map(room => room.draftUntil))
    timer = setTimeout(flush, Math.max(0, earliest - Date.now(), retryAt - Date.now()))
  }

  async function flush() {
    running = true
    try {
      for (const room of connections) {
        if (destroyed || !navigator.onLine) break
        if (!room.provider.synced || room.draftUntil > Date.now()) continue
        const batches = [...pending].filter(batch => batch.room === room.name)
        if (!batches.length) continue
        await Promise.all(batches.map(async batch => {
          // Keep a failed IndexedDB write pending and retry it before any upload.
          if (batch.id) return
          save(batch)
          await batch.saved
        }))
        if (destroyed || room.draftUntil > Date.now()) continue
        const response = await fetch(durableEndpoint + room.name, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: Y.mergeUpdates(batches.map(batch => batch.update)),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
        })
        if (response.status !== 204) throw new Error('No durable acknowledgement')
        await outbox.remove(batches)
        for (const batch of batches) pending.delete(batch)
        network.notify()
      }
      retryAt = 0
    } catch {
      retryAt = Date.now() + retryDelay
    } finally {
      running = false
      schedule()
    }
  }

  function save(batch) {
    if (batch.saved) return
    const { room, update, notBefore } = batch
    batch.saved = outbox.add({ scope, room, update, notBefore })
    batch.saved.then(id => { batch.id = id }, () => { batch.saved = null })
  }

  for (const room of connections) {
    room.onUpdate = (update, origin, _, transaction) => {
      if (!transaction.local || destroyed) return
      const notBefore = origin === draftOrigin ? Date.now() + draftDelay : 0
      if (notBefore) room.draftUntil = notBefore
      const batch = { room: room.name, update, notBefore }
      pending.add(batch)
      save(batch)
      network.notify()
      schedule()
    }
    room.onSync = () => {
      network.notify()
      schedule()
    }
    room.provider.on('sync', room.onSync)
  }

  function onConnectivity() {
    for (const room of connections) {
      if (navigator.onLine) room.provider.connect()
      else room.provider.disconnect()
    }
    network.notify()
    schedule()
  }

  const ready = openOutbox().then(async journal => {
    if (destroyed) {
      journal.close()
      return
    }
    outbox = journal
    await Promise.all(connections.map(room => room.cache.whenSynced))
    if (destroyed) return
    const batches = await journal.list(scope)
    if (destroyed) return
    for (const batch of batches) {
      const room = connections.find(item => item.name === batch.room)
      if (!room) continue
      Y.applyUpdate(room.doc, batch.update)
      room.draftUntil = Math.max(room.draftUntil, batch.notBefore)
      pending.add(batch)
    }
    for (const room of connections) room.doc.on('update', room.onUpdate)
    window.addEventListener('online', onConnectivity)
    window.addEventListener('offline', onConnectivity)
    onConnectivity()
  })

  return {
    ready,
    onNetworkChange: network.subscribe,
    destroy() {
      if (destroyed) return
      destroyed = true
      clearTimeout(timer)
      abort.abort()
      window.removeEventListener('online', onConnectivity)
      window.removeEventListener('offline', onConnectivity)
      network.destroy()
      for (const room of connections) {
        room.doc.off('update', room.onUpdate)
        room.provider.off('sync', room.onSync)
        room.provider.destroy()
        room.replica.destroy()
        room.doc.destroy()
      }
      outbox?.close()
    },
  }
}
