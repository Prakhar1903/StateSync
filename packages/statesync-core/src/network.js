export function createNetworkStatus(providers, getSnapshot) {
  const subscribers = new Set()

  function status() {
    const online = navigator.onLine
    const info = typeof getSnapshot === 'function' ? getSnapshot() : { batches: 0, actions: [] }
    const pendingBatchesCount = typeof info === 'number' ? info : (info.batches ?? 0)
    const pendingActions = typeof info === 'number' ? [] : (info.actions ?? [])
    const pendingActionsCount = typeof info === 'number' ? info : pendingActions.length
    const pendingChanges = pendingBatchesCount
    const synced = online && !info.uploadsPaused && pendingBatchesCount === 0
      && providers.every(provider => provider.synced)
    return {
      online,
      synced,
      pendingChanges,
      pendingActionsCount,
      pendingBatchesCount,
      pendingActions,
    }
  }

  function notify() {
    const snapshot = status()
    for (const callback of subscribers) callback(snapshot)
  }

  return {
    notify,
    subscribe(callback) {
      subscribers.add(callback)
      callback(status())
      return () => subscribers.delete(callback)
    },
    destroy() {
      subscribers.clear()
    },
  }
}
