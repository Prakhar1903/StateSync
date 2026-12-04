export function createNetworkStatus(providers, getSnapshot) {
  const subscribers = new Set()

  function status() {
    const realOnline = typeof navigator?.onLine === 'boolean' ? navigator.onLine : true
    const info = typeof getSnapshot === 'function' ? getSnapshot() : { batches: 0, actions: [] }
    const pendingBatchesCount = typeof info === 'number' ? info : (info.batches ?? 0)
    const pendingActions = typeof info === 'number' ? [] : (info.actions ?? [])
    const pendingActionsCount = typeof info === 'number' ? info : pendingActions.length
    const pendingChanges = pendingBatchesCount
    const sim = info.simulation || { mode: 'online', simulated: false, effectiveOnline: realOnline }
    const online = Boolean(sim.effectiveOnline)
    const synced = online && pendingBatchesCount === 0 && providers.every(provider => provider.synced)
    return {
      online,
      realOnline,
      simulated: Boolean(sim.simulated),
      simulatedMode: sim.mode || 'online',
      simulation: sim,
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
