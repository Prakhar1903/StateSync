import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getYDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import { atomicWriteFile } from './atomic.js'

const restored = Symbol('persisted update')

export function createStore(directory, authStore) {
  const rooms = new Map()
  const checkpoints = new Map()
  const ready = mkdir(directory, { recursive: true })
  const receiptsFile = join(directory, 'receipts.json')
  let receiptsCache = null
  let receiptTail = Promise.resolve()

  async function ensureReceipts() {
    if (receiptsCache) return receiptsCache
    await ready
    try {
      const raw = await readFile(receiptsFile, 'utf8')
      receiptsCache = JSON.parse(raw) || {}
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      receiptsCache = {}
    }
    return receiptsCache
  }

  function recordReceipts(roomName, userId, actionIds) {
    if (!Array.isArray(actionIds) || !actionIds.length) return Promise.resolve()
    const task = receiptTail.then(async () => {
      const current = await ensureReceipts()
      const next = { ...current }
      const now = Date.now()
      for (const actionId of actionIds) {
        if (typeof actionId !== 'string' || !actionId) continue
        const existing = next[actionId] || { userId, rooms: [], persistedAt: now }
        const roomsSet = new Set(existing.rooms || [])
        roomsSet.add(roomName)
        next[actionId] = {
          userId: existing.userId || userId,
          rooms: [...roomsSet],
          persistedAt: now,
        }
      }
      await atomicWriteFile(directory, receiptsFile, JSON.stringify(next, null, 2) + '\n')
      receiptsCache = next
    })
    receiptTail = task.catch(() => {})
    return task
  }

  async function loadRoomRaw(name) {
    await ready
    const file = join(directory, name.replace(':', '-') + '.bin')
    let snapshot = await readFile(file).catch(error => {
      if (error.code === 'ENOENT') return Y.mergeUpdates([])
      throw error
    })
    let tail = Promise.resolve()
    const doc = getYDoc(name)
    Y.applyUpdate(doc, snapshot, restored)

    function stampLogCommits() {
      if (!name.startsWith('log:')) return null
      const replayMeta = doc.getMap('replayMeta')
      if (!replayMeta.has('checkpoint')) return null
      const checkpoint = replayMeta.get('checkpoint')
      const cursorIndex = checkpoint?.cursorIndex || 0
      const events = doc.getArray('events')
      const commitMeta = doc.getMap('commitMeta')
      let nextSeq = Number(replayMeta.get('nextSeq') || (cursorIndex + 1))

      const pendingStamps = []
      const allEvents = events.toArray()
      for (let i = cursorIndex; i < allEvents.length; i++) {
        const ev = allEvents[i]
        if (ev?.id && !commitMeta.has(ev.id)) {
          pendingStamps.push(ev.id)
        }
      }
      if (!pendingStamps.length) return null

      const seed = new Y.Doc()
      try {
        Y.applyUpdate(seed, snapshot)
        const seedMeta = seed.getMap('commitMeta')
        const seedReplay = seed.getMap('replayMeta')
        const committedAt = Date.now()
        for (const id of pendingStamps) {
          seedMeta.set(id, { seq: nextSeq++, committedAt })
        }
        seedReplay.set('nextSeq', nextSeq)
        return Y.encodeStateAsUpdate(seed, Y.encodeStateVector(doc))
      } finally {
        seed.destroy()
      }
    }

    function persist(update, publish = true, receiptInfo = null) {
      const write = tail.then(async () => {
        let next = Y.mergeUpdates([snapshot, update])
        if (publish) {
          Y.applyUpdate(doc, update, restored)
        }
        snapshot = next
        if (name.startsWith('log:') || (name.startsWith('private:') && name.includes('-log.'))) {
          const stampUpdate = stampLogCommits()
          if (stampUpdate && stampUpdate.length > 2) {
            next = Y.mergeUpdates([next, stampUpdate])
            snapshot = next
            Y.applyUpdate(doc, stampUpdate, restored)
          }
        }
        await atomicWriteFile(directory, file, next)
        if (receiptInfo?.actionIds?.length) {
          await recordReceipts(name, receiptInfo.userId, receiptInfo.actionIds)
        }
      })
      tail = write.catch(() => {})
      return write
    }

    async function setSessionRole(role) {
      const state = doc.getMap('state')
      if (state.get('role') === role) return
      const seed = new Y.Doc()
      try {
        Y.applyUpdate(seed, snapshot)
        seed.getMap('state').set('role', role)
        await persist(Y.encodeStateAsUpdate(seed, Y.encodeStateVector(doc)))
      } finally {
        seed.destroy()
      }
    }

    if (name.startsWith('session:')) {
      const target = name.slice('session:'.length)
      const userId = target.includes('.') ? target.slice(target.lastIndexOf('.') + 1) : target
      const role = authStore ? authStore.roleFor(userId) : 'viewer'
      await setSessionRole(role)
    }

    // Standard Yjs peers can also send protocol updates over the socket.
    // StateSync's browser edits use persist() directly and receive a durable receipt.
    doc.on('update', (update, origin) => {
      if (origin !== restored) persist(update, false).catch(console.error)
    })
    return { persist, setSessionRole, doc, getSnapshot: () => snapshot }
  }

  function openRaw(name) {
    if (!rooms.has(name)) {
      rooms.set(name, loadRoomRaw(name).catch(error => {
        rooms.delete(name)
        throw error
      }))
    }
    return rooms.get(name)
  }

  function ensureReplayCheckpoint(dashboardId) {
    if (!checkpoints.has(dashboardId)) {
      const task = (async () => {
        const [dashRoom, logRoom] = await Promise.all([
          openRaw(`dashboard:${dashboardId}`),
          openRaw(`log:${dashboardId}`),
        ])
        const replayMeta = logRoom.doc.getMap('replayMeta')
        if (!(replayMeta.get('checkpoint')?.dashboardUpdate instanceof Uint8Array)) {
          const widgets = dashRoom.doc.getArray('widgets').toJSON()
          const meta = dashRoom.doc.getMap('meta').toJSON()
          const events = logRoom.doc.getArray('events')
          const legacyCount = events.length
          const hasLegacyHistory = legacyCount > 0 || widgets.length > 0 || Object.keys(meta).length > 0
          const checkpoint = {
            schemaVersion: 3,
            dashboardUpdate: Y.encodeStateAsUpdate(dashRoom.doc),
            cursorIndex: legacyCount,
            cursorSeq: legacyCount,
            incompleteBeforeSeq: legacyCount,
            hasLegacyHistory,
            checkpointState: { meta, widgets },
            capturedAt: Date.now(),
          }
          const seed = new Y.Doc()
          try {
            Y.applyUpdate(seed, logRoom.getSnapshot())
            const seedReplay = seed.getMap('replayMeta')
            seedReplay.set('checkpoint', checkpoint)
            seedReplay.set('nextSeq', legacyCount + 1)
            const diff = Y.encodeStateAsUpdate(seed, Y.encodeStateVector(logRoom.doc))
            await logRoom.persist(diff)
          } finally {
            seed.destroy()
          }
        }
      })().catch(error => {
        checkpoints.delete(dashboardId)
        throw error
      })
      checkpoints.set(dashboardId, task)
    }
    return checkpoints.get(dashboardId)
  }

  return {
    async open(name) {
      if (name.startsWith('dashboard:') || name.startsWith('log:')) {
        const dashboardId = name.slice(name.indexOf(':') + 1)
        await ensureReplayCheckpoint(dashboardId)
      }
      return openRaw(name)
    },
    async syncSessionRole(userId, role) {
      const room = await openRaw(`session:${userId}`)
      if (room.setSessionRole) await room.setSessionRole(role)
      for (const [roomName, roomPromise] of rooms.entries()) {
        if (roomName.startsWith('session:') && roomName.endsWith(`.${userId}`)) {
          const scopedRoom = await roomPromise
          if (scopedRoom.setSessionRole) await scopedRoom.setSessionRole(role)
        }
      }
    },
    async getReceipts(actionIds, userId) {
      const all = await ensureReceipts()
      const result = {}
      for (const actionId of actionIds) {
        const rec = all[actionId]
        if (rec && (!userId || rec.userId === userId)) {
          result[actionId] = rec
        }
      }
      return result
    },
  }
}
