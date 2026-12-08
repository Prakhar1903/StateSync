import { IndexeddbPersistence } from 'y-indexeddb'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { createMetricsTracker } from './metrics.js'
import { createNetworkStatus } from './network.js'
import { createNetworkSimulator } from './networkSim.js'
import { openOutbox } from './outbox.js'
import { fallbackActionForBatch, isSharedRoom, reconcileSharedActions } from './reconcile.js'
import { draftOrigin } from './sessionState.js'

const draftDelay = 300
const retryDelay = 1000

export function connectRooms({
  rooms,
  serverUrl,
  userId,
  dashboardId,
  appId = 'dashboard',
  outboxScope = null,
  cachePrefix = null,
  sessionRoomName = null,
  deviceId,
  identity,
  createActionId,
}) {
  const pending = new Set()
  const actionsById = new Map()
  const rejectedActionIds = new Set()
  const scope = outboxScope || JSON.stringify([userId, dashboardId])
  const epochKey = JSON.stringify(["statesync-demo-epoch", identity.httpOrigin, scope])
  const effectiveCachePrefix = cachePrefix || userId
  const effectiveSessionRoom = sessionRoomName || rooms[1]?.[0] || `session:${userId}`
  const isSharedWorkspace = isSharedRoom(rooms[0]?.[0] || '')
  const abort = new AbortController()
  const identitySubscribers = new Set()
  const rejectedSubscribers = new Set()
  const docSubscribers = new Set()
  let rejectedItems = []
  let hasVerifiedOnline = false
  let uploadsPaused = true
  let currentIdentity = identity.getStoredAuth(userId)
    ? { ...identity.getStoredAuth(userId), verified: false, offline: !navigator.onLine, canEdit: false }
    : { userId, name: userId, role: null, token: null, verified: false, offline: !navigator.onLine, canEdit: false }
  let outbox
  let destroyed = false
  let running = false
  let timer
  let identityTimer
  let identityCheck
  let retryAt = 0
  let activeAction = null

  const base = new URL(serverUrl)
  const endpoint = base.href.replace(/\/$/, '')
  const durableEndpoint = identity.httpOrigin + '/durable/'

  let lastRecordedOnline = typeof navigator?.onLine === 'boolean' ? navigator.onLine : true
  let readyResolved = false
  let lastSimEffective = lastRecordedOnline

  const sim = createNetworkSimulator({
    onStateChange(simState) {
      if (destroyed) return
      if (simState.effectiveOnline !== lastSimEffective) {
        lastSimEffective = simState.effectiveOnline
        void onConnectivity()
      } else {
        network.notify()
        schedule()
      }
    },
  })

  function isEffectiveOnline() {
    return sim.isEffectiveOnline()
  }

  const metrics = createMetricsTracker({
    httpOrigin: identity.httpOrigin,
    getEffectiveOnline: isEffectiveOnline,
  })

  function canEdit() {
    const role = currentIdentity?.role
    const roleVerified = isEffectiveOnline() ? currentIdentity?.verified : hasVerifiedOnline
    if (!roleVerified) return false
    if (!isSharedWorkspace) return currentIdentity?.userId === userId
    return role === 'editor' || role === 'admin'
  }

  function notifyIdentity() {
    currentIdentity = { ...currentIdentity, canEdit: canEdit() }
    for (const callback of identitySubscribers) callback(currentIdentity)
  }

  function notifyRejected() {
    const snapshot = [...rejectedItems]
    for (const callback of rejectedSubscribers) callback(snapshot)
  }

  function applyAuthToProviders(auth) {
    hasVerifiedOnline = true
    currentIdentity = auth
    metrics.recordSocketConnectStart()
    for (const room of connections) {
      if (room.provider.params.token !== auth.token) room.provider.disconnect()
      room.provider.params = {
        userId,
        deviceId,
        token: auth.token,
      }
      room.provider.connect()
    }
    notifyIdentity()
  }

  function buildPendingActions() {
    const grouped = new Map()
    for (const batch of pending) {
      const actionId = batch.actionId || `legacy-${batch.id}`
      if (!grouped.has(actionId)) {
        const meta = batch.actionId ? actionsById.get(actionId) : null
        const baseMeta = meta || (batch.actionId
          ? {
            actionId,
            op: batch.op || 'update',
            description: batch.description || 'Pending change',
            t: batch.t || null,
            logEventId: batch.logEventId || null,
            proposal: batch.proposal || null,
            rooms: [],
            totalBatches: 0,
          }
          : fallbackActionForBatch(batch))
        grouped.set(actionId, {
          ...baseMeta,
          remainingBatches: 0,
          remainingRooms: [],
        })
      }
      const entry = grouped.get(actionId)
      entry.remainingBatches += 1
      if (!entry.remainingRooms.includes(batch.room)) entry.remainingRooms.push(batch.room)
      if (!entry.totalBatches || entry.totalBatches < entry.remainingBatches) {
        entry.totalBatches = entry.remainingBatches
      }
    }
    return [...grouped.values()].sort((a, b) => (a.t || 0) - (b.t || 0))
  }

  const SimulatedWS = sim.createWebSocketClass(globalThis.WebSocket)

  const connections = rooms.map(([name, doc]) => {
    const cache = new IndexeddbPersistence(`${effectiveCachePrefix}:${name}`, doc)
    // WebSocket replicas only receive server state. Browser edits go through the
    // durable outbox, so y-websocket cannot transmit a draft before its deadline.
    const replica = new Y.Doc()
    const provider = new WebsocketProvider(endpoint, name, replica, {
      connect: false,
      disableBc: true,
      WebSocketPolyfill: SimulatedWS,
      params: {
        userId,
        deviceId,
        ...(currentIdentity?.token ? { token: currentIdentity.token } : {}),
      },
    })
    const roomObj = { name, doc, cache, replica, provider, draftUntil: 0, onUpdate: null, onSync: null }
    replica.on('update', update => {
      Y.applyUpdate(roomObj.doc, update, provider)
      const isPrimaryDocRoom = roomObj === connections[0]
      if (readyResolved && isPrimaryDocRoom && update.length > 2) {
        metrics.recordRemoteDocUpdate()
      }
    })
    return roomObj
  })

  const network = createNetworkStatus(
    connections.map(room => room.provider),
    () => ({
      batches: pending.size,
      actions: buildPendingActions(),
      uploadsPaused,
      simulation: sim.getState(),
    }),
  )

  function schedule() {
    clearTimeout(timer)
    if (destroyed || !outbox || running || uploadsPaused || !isEffectiveOnline()) return
    const available = connections.filter(room => room.provider.synced
      && [...pending].some(batch => batch.room === room.name))
    if (!available.length) return
    const earliest = Math.min(...available.map(room => room.draftUntil))
    timer = setTimeout(flush, Math.max(0, earliest - Date.now(), retryAt - Date.now()))
  }

  function cleanupCompletedActions() {
    const activeActionIds = new Set()
    for (const batch of pending) {
      if (batch.actionId) activeActionIds.add(batch.actionId)
    }
    const completedIds = []
    for (const actionId of actionsById.keys()) {
      if (!activeActionIds.has(actionId)) {
        actionsById.delete(actionId)
        completedIds.push(actionId)
      }
    }
    if (completedIds.length && outbox) {
      outbox.removeActions(completedIds).catch(() => {})
    }
    for (const id of completedIds) {
      const rejected = rejectedActionIds.delete(id)
      const ackId = rejected ? null : id
      metrics.recordActionAcked(ackId, pending.size)
    }
    if (!completedIds.length && pending.size === 0) {
      metrics.recordActionAcked(null, 0)
    }
  }

  async function fetchServerReceipts(actionIds, token) {
    if (!actionIds.length) return {}
    const response = await sim.simulatedFetch(
      `${identity.httpOrigin}/durable/receipts?actions=${encodeURIComponent(actionIds.join(','))}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
      },
    )
    if (!response.ok) throw new Error('Receipt lookup failed')
    const { receipts } = await response.json()
    if (!receipts || typeof receipts !== 'object' || Array.isArray(receipts)) {
      throw new Error('Invalid receipt response')
    }
    return receipts
  }

  async function resetSharedRoomsFromServer() {
    const targetRooms = connections.filter(room => isSharedRoom(room.name))
    for (const room of targetRooms) {
      room.doc.off('update', room.onUpdate)
      await room.cache.clearData()
      if (destroyed) return
      const freshDoc = new Y.Doc({ guid: room.name })
      room.doc.destroy()
      room.doc = freshDoc
      room.cache = new IndexeddbPersistence(`${effectiveCachePrefix}:${room.name}`, freshDoc)
      await room.cache.whenSynced
      if (destroyed) return
      const serverState = Y.encodeStateAsUpdate(room.replica)
      if (serverState.length > 2) {
        Y.applyUpdate(freshDoc, serverState, room.provider)
      }
      freshDoc.on('update', room.onUpdate)
    }
    const dashboardDoc = connections[0].doc
    for (const callback of docSubscribers) callback(dashboardDoc)
  }

  async function reconcileDowngrade(auth) {
    const sharedBatches = [...pending].filter(batch => isSharedRoom(batch.room))
    if (!sharedBatches.length) return

    const actionIds = [...new Set(
      sharedBatches.map(b => b.actionId).filter(id => Boolean(id) && !id.startsWith('legacy-')),
    )]
    const receipts = await fetchServerReceipts(actionIds, auth.token)
    if (destroyed) return

    const { rejectedItems: newRejected } = reconcileSharedActions({
      sharedBatches,
      actionsById,
      receipts,
      existingRejectedIds: new Set(rejectedItems.map(item => item.id)),
      scope,
    })

    for (const item of newRejected) rejectedActionIds.add(item.id)
    if (newRejected.length && outbox) {
      await outbox.putRejected(newRejected)
      if (destroyed) return
      rejectedItems = [...rejectedItems, ...newRejected]
      notifyRejected()
    }

    await resetSharedRoomsFromServer()
    if (destroyed) return
    await outbox.remove(sharedBatches)
    for (const batch of sharedBatches) pending.delete(batch)
    cleanupCompletedActions()

    network.notify()
  }

  async function flush() {
    if (uploadsPaused || !isEffectiveOnline()) return
    running = true
    try {
      for (const room of connections) {
        if (destroyed || uploadsPaused || !isEffectiveOnline()) break
        if (!room.provider.synced || room.draftUntil > Date.now()) continue
        const batches = [...pending].filter(batch => batch.room === room.name)
        if (!batches.length) continue
        if (isSharedRoom(room.name) && currentIdentity.role === 'viewer') {
          await reconcileDowngrade(currentIdentity)
          continue
        }
        await Promise.all(batches.map(async batch => {
          // Keep a failed IndexedDB write pending and retry it before any upload.
          if (batch.id) return
          save(batch)
          await batch.saved
        }))
        if (destroyed || uploadsPaused || !isEffectiveOnline() || room.draftUntil > Date.now()) continue
        metrics.recordQueueDrainStart()
        const actionIds = [...new Set(batches.map(b => b.actionId).filter(Boolean))]
        const headers = { 'Content-Type': 'application/octet-stream' }
        if (currentIdentity?.token) {
          headers.Authorization = `Bearer ${currentIdentity.token}`
        }
        if (actionIds.length) {
          headers['X-StateSync-Action-Ids'] = JSON.stringify(actionIds)
        }
        const response = await sim.simulatedFetch(durableEndpoint + room.name, {
          method: 'POST',
          headers,
          body: Y.mergeUpdates(batches.map(batch => batch.update)),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
        })
        if (response.status === 401 || response.status === 403) {
          if (!destroyed && isEffectiveOnline()) {
            if (response.status === 401) identity.clearStoredAuth(userId)
            void onConnectivity()
          }
          throw new Error('Authorization must be refreshed')
        }
        if (response.status !== 204) throw new Error('No durable acknowledgement')
        await outbox.remove(batches)
        for (const batch of batches) pending.delete(batch)
        cleanupCompletedActions()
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
    const { room, update, notBefore, actionId, op, description, t, logEventId, proposal } = batch
    batch.saved = outbox.add({
      scope,
      room,
      update,
      notBefore,
      actionId: actionId || null,
      op: op || null,
      description: description || null,
      t: t || null,
      logEventId: logEventId || null,
      proposal: proposal || null,
    })
    batch.saved.then(id => { batch.id = id }, () => { batch.saved = null })
  }

  function persistActionRecord(action) {
    actionsById.set(action.actionId, action)
    if (outbox) {
      outbox.putAction(action).catch(() => {})
    }
  }

  function resolveActionForUpdate(roomName, origin) {
    if (activeAction) {
      if (!activeAction.rooms.includes(roomName)) activeAction.rooms.push(roomName)
      activeAction.totalBatches += 1
      persistActionRecord({ ...activeAction, rooms: [...activeAction.rooms] })
      return activeAction
    }

    if (origin === draftOrigin) {
      const existingDraftAction = [...actionsById.values()].find(
        a => a.op === 'draftEdit' && [...pending].some(b => b.actionId === a.actionId && b.room === roomName)
      )
      if (existingDraftAction) {
        existingDraftAction.t = Date.now()
        existingDraftAction.totalBatches += 1
        persistActionRecord({ ...existingDraftAction })
        return existingDraftAction
      }
    }

    const actionId = createActionId()
    const op = origin === draftOrigin
      ? 'draftEdit'
      : roomName.startsWith('session:')
        ? 'sessionUpdate'
        : roomName.startsWith('log:')
          ? 'logEvent'
          : 'dashboardUpdate'
    const description = origin === draftOrigin
      ? 'Edit draft fields'
      : roomName.startsWith('session:')
        ? 'Update session state'
        : roomName.startsWith('log:')
          ? 'Record activity log'
          : 'Update dashboard'
    const action = {
      actionId,
      scope,
      op,
      description,
      t: Date.now(),
      logEventId: null,
      proposal: null,
      rooms: [roomName],
      totalBatches: 1,
    }
    persistActionRecord(action)
    return action
  }

  for (const room of connections) {
    room.onUpdate = (update, origin, _, transaction) => {
      if (!transaction.local || destroyed) return
      const notBefore = origin === draftOrigin ? Date.now() + draftDelay : 0
      if (notBefore) room.draftUntil = notBefore
      const action = resolveActionForUpdate(room.name, origin)
      const batch = {
        room: room.name,
        update,
        notBefore,
        actionId: action.actionId,
        op: action.op,
        description: action.description,
        t: action.t,
        logEventId: action.logEventId,
        proposal: action.proposal,
      }
      pending.add(batch)
      metrics.recordActionQueued(action.actionId, !isEffectiveOnline())
      save(batch)
      network.notify()
      schedule()
    }
    room.onSync = () => {
      if (connections.every(r => r.provider.synced)) {
        metrics.recordSocketSynced()
      }
      network.notify()
      schedule()
    }
    room.provider.on('sync', room.onSync)
  }

  function runAction({ op, description, proposal = null }, fn) {
    if (activeAction) return fn(activeAction)
    const action = {
      actionId: createActionId(),
      scope,
      op,
      description,
      t: Date.now(),
      logEventId: null,
      proposal,
      rooms: [],
      totalBatches: 0,
    }
    activeAction = action
    try {
      return fn(action)
    } finally {
      activeAction = null
    }
  }

  function attachLogEvent(eventId) {
    if (!activeAction) return
    activeAction.logEventId = eventId
    if (actionsById.has(activeAction.actionId)) {
      persistActionRecord({ ...activeAction, rooms: [...activeAction.rooms] })
    }
  }

  const networkTransitionSubscribers = new Set()

  function emitNetworkTransition(effectiveOnline, simulatedMode = 'online') {
    if (readyResolved && lastRecordedOnline !== effectiveOnline) {
      lastRecordedOnline = effectiveOnline
      metrics.onEffectiveOnlineChange(effectiveOnline)
      for (const cb of networkTransitionSubscribers) {
        cb({ effectiveOnline, simulatedMode, online: navigator.onLine })
      }
    } else if (!readyResolved) {
      lastRecordedOnline = effectiveOnline
    }
  }

  async function onConnectivity() {
    if (destroyed) return
    clearTimeout(identityTimer)
    identityCheck?.abort()
    uploadsPaused = true
    const effectiveOnline = isEffectiveOnline()
    lastSimEffective = effectiveOnline
    emitNetworkTransition(effectiveOnline, sim.getState().mode)
    currentIdentity = { ...currentIdentity, verified: false, offline: !effectiveOnline }
    notifyIdentity()
    if (!effectiveOnline) {
      for (const room of connections) room.provider.disconnect()
      network.notify()
      schedule()
      return currentIdentity
    }

    network.notify()
    const check = new AbortController()
    identityCheck = check
    const signal = AbortSignal.any([check.signal, AbortSignal.timeout(15000)])
    const auth = await identity.resolveAuth(userId, signal, {
      online: isEffectiveOnline(),
      fetchFn: sim.simulatedFetch,
    }).catch(() => null)
    if (check.signal.aborted || destroyed || !isEffectiveOnline()) return currentIdentity
    if (!auth?.verified) {
      identityTimer = setTimeout(onConnectivity, retryDelay)
      return currentIdentity
    }

    if (auth.epoch && localStorage.getItem(epochKey) !== auth.epoch) {
      try {
        await Promise.all([...pending].map(batch => batch.saved))
        await outbox.remove([...pending])
        await outbox.removeActions([...actionsById.keys()])
        await outbox.clearRejected(rejectedItems.map(item => item.id))
        await Promise.all(connections.map(room => room.cache.clearData()))
        localStorage.setItem(epochKey, auth.epoch)
        // Restart every subscriber with fresh session and replica documents.
        window.location.reload()
      } catch (error) {
        throw new Error('Could not clear previous demo data', { cause: error })
      }
      return currentIdentity
    }

    uploadsPaused = false
    applyAuthToProviders(auth)
    network.notify()
    schedule()
    return currentIdentity
  }

  function waitForInitialSync(timeoutMs = 4000) {
    if (!isEffectiveOnline() || !currentIdentity?.verified) return Promise.resolve()
    if (connections.every(room => room.provider.synced)) return Promise.resolve()
    return new Promise(resolve => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timeout)
        window.removeEventListener('offline', finish)
        for (const room of connections) room.provider.off('sync', check)
        resolve()
      }
      const check = () => {
        if (destroyed || !isEffectiveOnline() || connections.every(room => room.provider.synced)) {
          finish()
        }
      }
      const timeout = setTimeout(finish, timeoutMs)
      window.addEventListener('offline', finish)
      for (const room of connections) room.provider.on('sync', check)
      check()
    })
  }

  const ready = openOutbox().then(async journal => {
    if (destroyed) {
      journal.close()
      return
    }
    outbox = journal
    await Promise.all(connections.map(room => room.cache.whenSynced))
    if (destroyed) return
    const [batches, savedActions, savedRejected] = await Promise.all([
      journal.list(scope),
      journal.listActions(scope),
      journal.listRejected(scope),
    ])
    if (destroyed) return
    rejectedItems = savedRejected
    for (const item of savedRejected) rejectedActionIds.add(item.id)
    notifyRejected()
    for (const action of savedActions) {
      actionsById.set(action.actionId, action)
    }
    for (const batch of batches) {
      const room = connections.find(item => item.name === batch.room)
      if (!room) continue
      Y.applyUpdate(room.doc, batch.update)
      room.draftUntil = Math.max(room.draftUntil, batch.notBefore)
      pending.add(batch)
    }
    cleanupCompletedActions()
    for (const room of connections) room.doc.on('update', room.onUpdate)
    window.addEventListener('online', onConnectivity)
    window.addEventListener('offline', onConnectivity)
    await onConnectivity()
    if (destroyed) return
    await waitForInitialSync()
    readyResolved = true
    lastRecordedOnline = isEffectiveOnline()
    metrics.startPingPolling()
  })

  function hasPendingSession() {
    return [...pending].some(batch => batch.room === effectiveSessionRoom)
  }

  async function waitForSessionAck(timeoutMs = 15000) {
    if (!hasPendingSession() && pending.size === 0) return
    if (!isEffectiveOnline()) {
      throw new Error('Cannot create handoff while offline; session changes are still pending')
    }
    await new Promise((resolve, reject) => {
      let done = false
      const finish = err => {
        if (done) return
        done = true
        clearTimeout(timeout)
        unsub()
        if (err) reject(err)
        else resolve()
      }
      const check = () => {
        if (destroyed) {
          finish(new Error('Workspace closed'))
          return
        }
        if (!isEffectiveOnline()) {
          finish(new Error('Went offline while waiting for session durable acknowledgement'))
          return
        }
        if (!hasPendingSession() && pending.size === 0) {
          finish()
        }
      }
      const timeout = setTimeout(() => {
        finish(new Error('Timed out waiting for session durable acknowledgement'))
      }, timeoutMs)
      const unsub = network.subscribe(check)
      schedule()
    })
  }

  async function createHandoff() {
    if (!isEffectiveOnline()) {
      throw new Error('Cannot hand off while offline')
    }
    await waitForSessionAck()
    if (!currentIdentity?.token) {
      throw new Error('Not authenticated')
    }
    return identity.createHandoffCode(
      currentIdentity.token,
      { appId, dashboardId, deviceId },
      abort.signal,
      sim.simulatedFetch,
    )
  }

  return {
    ready,
    canEdit,
    isEffectiveOnline,
    hasPendingSession,
    waitForSessionAck,
    createHandoff,
    getNetworkSimState: sim.getState,
    setNetworkSimulation: sim.setConfig,
    onNetworkSimChange: sim.subscribe,
    getMetrics: metrics.getMetrics,
    onMetricsChange: metrics.onMetricsChange,
    resetMetrics: metrics.reset,
    exportMetricsJson: metrics.exportJson,
    samplePing: metrics.samplePing,
    loadStressReport: metrics.loadStressReport,
    markResumeStart: metrics.markResumeStart,
    markResumeRendered: metrics.markResumeRendered,
    recordMetricsConflicts: metrics.recordConflicts,
    recordMetricsConflictResolved: metrics.recordConflictResolved,
    onEffectiveNetworkTransition(callback) {
      networkTransitionSubscribers.add(callback)
      return () => networkTransitionSubscribers.delete(callback)
    },
    runAction,
    attachLogEvent,
    getDoc: () => connections[0].doc,
    getLogDoc: () => connections[2].doc,
    onDocChange(callback) {
      docSubscribers.add(callback)
      return () => docSubscribers.delete(callback)
    },
    getPendingActions: buildPendingActions,
    getRejectedActions: () => [...rejectedItems],
    onRejectedChange(callback) {
      rejectedSubscribers.add(callback)
      callback([...rejectedItems])
      return () => rejectedSubscribers.delete(callback)
    },
    async dismissRejected(id) {
      const ids = id ? [id] : rejectedItems.map(item => item.id)
      if (!ids.length) return
      if (outbox) await outbox.clearRejected(ids)
      rejectedItems = id ? rejectedItems.filter(item => item.id !== id) : []
      notifyRejected()
    },
    onNetworkChange: network.subscribe,
    getIdentity() {
      return currentIdentity
    },
    onIdentityChange(callback) {
      identitySubscribers.add(callback)
      callback(currentIdentity)
      return () => identitySubscribers.delete(callback)
    },
    refreshIdentity: onConnectivity,
    async setUserRole(targetUserId, role) {
      if (!currentIdentity?.token) throw new Error('Not authenticated')
      const result = await identity.setRole(currentIdentity.token, targetUserId, role, abort.signal)
      if (!destroyed) {
        const nextUsers = result.users
        const updatedSelf = targetUserId === userId ? result.role : currentIdentity.role
        currentIdentity = { ...currentIdentity, role: updatedSelf, users: nextUsers }
        notifyIdentity()
      }
      return result
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      clearTimeout(timer)
      clearTimeout(identityTimer)
      identityCheck?.abort()
      abort.abort()
      window.removeEventListener('online', onConnectivity)
      window.removeEventListener('offline', onConnectivity)
      network.destroy()
      sim.destroy()
      metrics.destroy()
      identitySubscribers.clear()
      rejectedSubscribers.clear()
      docSubscribers.clear()
      networkTransitionSubscribers.clear()
      for (const room of connections) {
        room.doc.off('update', room.onUpdate)
        room.provider.off('sync', room.onSync)
        room.provider.destroy()
        room.cache.destroy()
        room.replica.destroy()
        room.doc.destroy()
      }
      outbox?.close()
    },
  }
}
