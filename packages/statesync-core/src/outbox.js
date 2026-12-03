function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function openOutbox() {
  const request = indexedDB.open('statesync-outbox', 1)
  request.onupgradeneeded = () => {
    const batches = request.result.createObjectStore('batches', { keyPath: 'id', autoIncrement: true })
    batches.createIndex('scope', 'scope')
  }
  const db = await result(request)

  function write(operation) {
    const transaction = db.transaction('batches', 'readwrite', { durability: 'strict' })
    const done = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
    })
    const request = operation(transaction.objectStore('batches'))
    return done.then(() => request?.result)
  }

  return {
    list(scope) {
      return result(db.transaction('batches').objectStore('batches').index('scope').getAll(scope))
    },
    add(batch) {
      return write(store => store.add(batch))
    },
    remove(batches) {
      return write(store => {
        for (const batch of batches) store.delete(batch.id)
      })
    },
    close() {
      db.close()
    },
  }
}
