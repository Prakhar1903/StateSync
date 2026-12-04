const RTT_WINDOW_MS = 60_000

function summarize(samples) {
  if (!samples.length) {
    return { count: 0, latest: null, avg: null, p95: null }
  }
  const values = samples.map(s => (typeof s === 'number' ? s : s.ms))
  const latest = values[values.length - 1]
  const sum = values.reduce((a, b) => a + b, 0)
  const avg = Math.round((sum / values.length) * 10) / 10
  const sorted = [...values].sort((a, b) => a - b)
  const p95Index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))
  const p95 = sorted[p95Index]
  return { count: values.length, latest, avg, p95 }
}

export function createMetricsTracker({ httpOrigin, getEffectiveOnline }) {
  const subscribers = new Set()
  let rttSamples = []
  let socketCatchUpSamples = []
  let queueDrainSamples = []
  let resumeRenderSamples = []

  let offlineStartedAt = getEffectiveOnline() ? null : Date.now()
  let completedOfflineMs = 0
  let lastOfflineMs = null

  const offlineQueuedIds = new Set()
  const offlineAckedIds = new Set()
  const seenConflicts = new Set()
  const resolvedConflicts = new Set()
  let remoteUpdatesApplied = 0
  let stressReport = null

  let socketConnectStartedAt = null
  let queueDrainStartedAt = null
  let resumeStartedAt = null
  let destroyed = false
  let rttTimer = null

  function pruneRtt(now = Date.now()) {
    const cutoff = now - RTT_WINDOW_MS
    rttSamples = rttSamples.filter(s => s.t >= cutoff)
  }

  function snapshot() {
    const now = Date.now()
    pruneRtt(now)
    const rttSummary = summarize(rttSamples)
    const activeOfflineMs = offlineStartedAt !== null ? Math.max(0, now - offlineStartedAt) : 0
    return {
      capturedAt: now,
      rtt: {
        ...rttSummary,
        windowMs: RTT_WINDOW_MS,
        samples: rttSamples.map(s => ({ ...s })),
      },
      socketCatchUp: summarize(socketCatchUpSamples),
      queueDrain: summarize(queueDrainSamples),
      offline: {
        currentlyOffline: offlineStartedAt !== null,
        currentOfflineMs: activeOfflineMs,
        lastOfflineMs,
        totalOfflineMs: completedOfflineMs + activeOfflineMs,
        uniqueActionsQueued: offlineQueuedIds.size,
        uniqueActionsAcked: offlineAckedIds.size,
      },
      remoteUpdatesApplied,
      conflicts: {
        detected: seenConflicts.size,
        resolved: resolvedConflicts.size,
      },
      resumeRender: summarize(resumeRenderSamples),
      stressReport,
    }
  }

  function notify() {
    const data = snapshot()
    for (const cb of subscribers) cb(data)
  }

  async function samplePing() {
    if (destroyed) return null
    const realOnline = typeof navigator?.onLine === 'boolean' ? navigator.onLine : true
    if (!realOnline) return null
    const t0 = performance.now()
    try {
      const res = await fetch(`${httpOrigin}/ping`, { cache: 'no-store' })
      if (!res.ok) return null
      const ms = Math.round((performance.now() - t0) * 10) / 10
      const now = Date.now()
      rttSamples.push({ t: now, ms })
      pruneRtt(now)
      notify()
      return ms
    } catch {
      return null
    }
  }

  async function loadStressReport() {
    if (destroyed) return null
    try {
      const res = await fetch(`${httpOrigin}/stress-report`, { cache: 'no-store' })
      if (!res.ok) return null
      const data = await res.json()
      stressReport = data?.report || null
      notify()
      return stressReport
    } catch {
      return null
    }
  }

  function startPingPolling() {
    void samplePing()
    void loadStressReport()
    rttTimer = setInterval(() => {
      void samplePing()
    }, 2500)
  }

  function onEffectiveOnlineChange(effectiveOnline) {
    const now = Date.now()
    if (!effectiveOnline) {
      if (offlineStartedAt === null) offlineStartedAt = now
      socketConnectStartedAt = null
      queueDrainStartedAt = null
    } else {
      if (offlineStartedAt !== null) {
        const dur = Math.max(0, now - offlineStartedAt)
        completedOfflineMs += dur
        lastOfflineMs = dur
        offlineStartedAt = null
      }
      socketConnectStartedAt = performance.now()
    }
    notify()
  }

  function recordSocketConnectStart() {
    if (socketConnectStartedAt === null) {
      socketConnectStartedAt = performance.now()
    }
  }

  function recordSocketSynced() {
    if (socketConnectStartedAt === null) return
    const ms = Math.round((performance.now() - socketConnectStartedAt) * 10) / 10
    socketConnectStartedAt = null
    socketCatchUpSamples.push(ms)
    notify()
  }

  function recordActionQueued(actionId, offline) {
    if (!actionId) return
    if (offline) {
      offlineQueuedIds.add(actionId)
      notify()
    }
  }

  function recordQueueDrainStart() {
    if (queueDrainStartedAt === null) {
      queueDrainStartedAt = performance.now()
    }
  }

  function recordActionAcked(actionId, remainingPendingCount) {
    let changed = false
    if (actionId && offlineQueuedIds.has(actionId) && !offlineAckedIds.has(actionId)) {
      offlineAckedIds.add(actionId)
      changed = true
    }
    if (remainingPendingCount === 0 && queueDrainStartedAt !== null) {
      const ms = Math.round((performance.now() - queueDrainStartedAt) * 10) / 10
      queueDrainStartedAt = null
      queueDrainSamples.push(ms)
      changed = true
    }
    if (changed) notify()
  }

  function recordRemoteDocUpdate() {
    remoteUpdatesApplied += 1
    notify()
  }

  function recordConflicts(conflicts) {
    let changed = false
    for (const c of conflicts || []) {
      if (c?.conflictId && !seenConflicts.has(c.conflictId)) {
        seenConflicts.add(c.conflictId)
        changed = true
      }
    }
    if (changed) notify()
  }

  function recordConflictResolved(conflictId) {
    if (!conflictId || resolvedConflicts.has(conflictId)) return
    resolvedConflicts.add(conflictId)
    notify()
  }

  function markResumeStart() {
    resumeStartedAt = performance.now()
  }

  function markResumeRendered() {
    if (resumeStartedAt === null) return null
    const ms = Math.round((performance.now() - resumeStartedAt) * 10) / 10
    resumeStartedAt = null
    resumeRenderSamples.push(ms)
    notify()
    return ms
  }

  function reset() {
    rttSamples = []
    socketCatchUpSamples = []
    queueDrainSamples = []
    resumeRenderSamples = []
    completedOfflineMs = 0
    lastOfflineMs = null
    offlineStartedAt = getEffectiveOnline() ? null : Date.now()
    offlineQueuedIds.clear()
    offlineAckedIds.clear()
    seenConflicts.clear()
    resolvedConflicts.clear()
    remoteUpdatesApplied = 0
    notify()
  }

  return {
    startPingPolling,
    samplePing,
    loadStressReport,
    getMetrics: snapshot,
    onMetricsChange(cb) {
      subscribers.add(cb)
      cb(snapshot())
      return () => subscribers.delete(cb)
    },
    onEffectiveOnlineChange,
    recordSocketConnectStart,
    recordSocketSynced,
    recordActionQueued,
    recordQueueDrainStart,
    recordActionAcked,
    recordRemoteDocUpdate,
    recordConflicts,
    recordConflictResolved,
    markResumeStart,
    markResumeRendered,
    reset,
    exportJson() {
      return JSON.stringify(snapshot(), null, 2)
    },
    destroy() {
      destroyed = true
      clearInterval(rttTimer)
      subscribers.clear()
    },
  }
}
