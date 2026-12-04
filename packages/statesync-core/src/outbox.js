function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function openOutbox() {
  const request = indexedDB.open('statesync-outbox', 3)
  request.onupgradeneeded = () => {
    const db = request.result
    if (!db.objectStoreNames.contains('batches')) {
      const batches = db.createObjectStore('batches', { keyPath: 'id', autoIncrement: true })
      batches.createIndex('scope', 'scope')
    }
    if (!db.objectStoreNames.contains('actions')) {
      const actions = db.createObjectStore('actions', { keyPath: 'actionId' })
      actions.createIndex('scope', 'scope')
    }
    if (!db.objectStoreNames.contains('rejected')) {
      const rejected = db.createObjectStore('rejected', { keyPath: 'id' })
      rejected.createIndex('scope', 'scope')
    }
  }
  const db = await result(request)

  function write(storeNames, operation) {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames]
    const transaction = db.transaction(names, 'readwrite', { durability: 'strict' })
    const done = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
    })
    const req = operation(transaction)
    return done.then(() => req?.result)
  }

  return {
    list(scope) {
      return result(db.transaction('batches').objectStore('batches').index('scope').getAll(scope))
    },
    add(batch) {
      return write('batches', tx => tx.objectStore('batches').add(batch))
    },
    remove(batches) {
      if (!batches.length) return Promise.resolve()
      return write('batches', tx => {
        const store = tx.objectStore('batches')
        for (const batch of batches) {
          if (batch.id != null) store.delete(batch.id)
        }
      })
    },
    listActions(scope) {
      return result(db.transaction('actions').objectStore('actions').index('scope').getAll(scope))
    },
    putAction(action) {
      return write('actions', tx => tx.objectStore('actions').put(action))
    },
    removeActions(actionIds) {
      if (!actionIds.length) return Promise.resolve()
      return write('actions', tx => {
        const store = tx.objectStore('actions')
        for (const id of actionIds) store.delete(id)
      })
    },
    listRejected(scope) {
      return result(db.transaction('rejected').objectStore('rejected').index('scope').getAll(scope))
    },
    putRejected(items) {
      if (!items.length) return Promise.resolve()
      return write('rejected', tx => {
        const store = tx.objectStore('rejected')
        for (const item of items) store.put(item)
      })
    },
    clearRejected(ids) {
      if (!ids.length) return Promise.resolve()
      return write('rejected', tx => {
        const store = tx.objectStore('rejected')
        for (const id of ids) store.delete(id)
      })
    },
    close() {
      db.close()
    },
  }
}
