export function createNetworkStatus(providers, count) {
  const subscribers = new Set()

  function status() {
    const online = navigator.onLine
    const pendingChanges = count()
    const synced = online && pendingChanges === 0 && providers.every(provider => provider.synced)
    return { online, synced, pendingChanges }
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
