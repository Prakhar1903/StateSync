import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getYDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import { roleFor } from './permissions.js'

const restored = Symbol('persisted update')

async function replaceFile(directory, file, update) {
  const temporary = file + '.tmp'
  try {
    const handle = await open(temporary, 'w')
    try {
      await handle.writeFile(update)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
    const folder = await open(directory, 'r')
    try {
      await folder.sync()
    } finally {
      await folder.close()
    }
  } finally {
    await rm(temporary, { force: true })
  }
}

export function createStore(directory) {
  const rooms = new Map()
  const ready = mkdir(directory, { recursive: true })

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

    function persist(update, publish = true) {
      const write = tail.then(async () => {
        const next = Y.mergeUpdates([snapshot, update])
        await replaceFile(directory, file, next)
        snapshot = next
        if (publish) Y.applyUpdate(doc, update, restored)
      })
      tail = write.catch(() => {})
      return write
    }

    if (name.startsWith('session:')) {
      const state = doc.getMap('state')
      const role = roleFor(name.slice('session:'.length))
      if (state.get('role') !== role) {
        const seed = new Y.Doc()
        try {
          Y.applyUpdate(seed, snapshot)
          seed.getMap('state').set('role', role)
          await persist(Y.encodeStateAsUpdate(seed, Y.encodeStateVector(doc)))
        } finally {
          seed.destroy()
        }
      }
    }

    // Standard Yjs peers can also send protocol updates over the socket.
    // StateSync's browser edits use persist() directly and receive a durable receipt.
    doc.on('update', (update, origin) => {
      if (origin !== restored) persist(update, false).catch(console.error)
    })
    return { persist }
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
  }
}
