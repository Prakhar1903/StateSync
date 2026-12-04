import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getYDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import { atomicWriteFile } from './atomic.js'

const restored = Symbol('persisted update')

export function createStore(directory, authStore) {
  const rooms = new Map()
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

  async function load(name) {
    await ready
    const file = join(directory, name.replace(':', '-') + '.bin')
    let snapshot = await readFile(file).catch(error => {
      if (error.code === 'ENOENT') return Y.mergeUpdates([])
      throw error
    })
    let tail = Promise.resolve()
    const doc = getYDoc(name)
    Y.applyUpdate(doc, snapshot, restored)

    function persist(update, publish = true, receiptInfo = null) {
      const write = tail.then(async () => {
        const next = Y.mergeUpdates([snapshot, update])
        await atomicWriteFile(directory, file, next)
        snapshot = next
        if (receiptInfo?.actionIds?.length) {
          await recordReceipts(name, receiptInfo.userId, receiptInfo.actionIds)
        }
        if (publish) Y.applyUpdate(doc, update, restored)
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
      const userId = name.slice('session:'.length)
      const role = authStore ? authStore.roleFor(userId) : 'viewer'
      await setSessionRole(role)
    }

    // Standard Yjs peers can also send protocol updates over the socket.
    // StateSync's browser edits use persist() directly and receive a durable receipt.
    doc.on('update', (update, origin) => {
      if (origin !== restored) persist(update, false).catch(console.error)
    })
    return { persist, setSessionRole, doc }
  }

  return {
    open(name) {
      if (!rooms.has(name)) {
        rooms.set(name, load(name).catch(error => {
          rooms.delete(name)
          throw error
        }))
      }
      return rooms.get(name)
    },
    async syncSessionRole(userId, role) {
      const room = await this.open(`session:${userId}`)
      if (room.setSessionRole) await room.setSessionRole(role)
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
