export const SIMULATION_MODES = Object.freeze(['online', 'offline', 'slow', 'flaky'])

function mulberry32(seed) {
  let a = (Number(seed) || 1) >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createNetworkSimulator({ onStateChange } = {}) {
  let mode = 'online'
  let slowDelayMs = 600
  let slowJitterMs = 200
  let flakySeed = 42
  let flakyOnline = true
  let flakyTimer = null
  let rng = mulberry32(flakySeed)
  let generation = 0
  let modeAbort = new AbortController()
  const activeTimers = new Set()
  const subscribers = new Set()

  function getRealOnline() {
    return typeof navigator?.onLine === 'boolean' ? navigator.onLine : true
  }

  function isEffectiveOnline() {
    if (!getRealOnline()) return false
    if (mode === 'offline') return false
    if (mode === 'flaky') return flakyOnline
    return true
  }

  function getState() {
    const realOnline = getRealOnline()
    return {
      mode,
      simulated: mode !== 'online',
      realOnline,
      effectiveOnline: isEffectiveOnline(),
      slowDelayMs,
      slowJitterMs,
      flakySeed,
      flakyOnline,
    }
  }

  function notify() {
    const state = getState()
    onStateChange?.(state)
    for (const cb of subscribers) cb(state)
  }

  function clearPendingWork() {
    generation += 1
    clearTimeout(flakyTimer)
    flakyTimer = null
    modeAbort.abort()
    modeAbort = new AbortController()
    for (const t of activeTimers) clearTimeout(t)
    activeTimers.clear()
  }

  function scheduleFlakyStep() {
    if (mode !== 'flaky') return
    const gen = generation
    const interval = 3000 + Math.floor(rng() * 5001) // [3000, 8000] ms
    flakyTimer = setTimeout(() => {
      if (gen !== generation || mode !== 'flaky') return
      flakyOnline = !flakyOnline
      notify()
      scheduleFlakyStep()
    }, interval)
  }

  function setConfig(patch = {}) {
    const nextMode = patch.mode ?? mode
    if (!SIMULATION_MODES.includes(nextMode)) {
      throw new Error(`Invalid simulation mode: ${nextMode}`)
    }
    const modeChanged = nextMode !== mode
    const seedChanged = patch.flakySeed !== undefined && Number(patch.flakySeed) !== flakySeed

    if (patch.slowDelayMs !== undefined) {
      slowDelayMs = Math.max(0, Number(patch.slowDelayMs) || 0)
    }
    if (patch.slowJitterMs !== undefined) {
      slowJitterMs = Math.max(0, Number(patch.slowJitterMs) || 0)
    }
    if (patch.flakySeed !== undefined) {
      flakySeed = Number(patch.flakySeed) || 1
    }

    if (modeChanged || seedChanged) {
      clearPendingWork()
      mode = nextMode
      if (mode === 'flaky') {
        rng = mulberry32(flakySeed)
        flakyOnline = false
        scheduleFlakyStep()
      } else {
        flakyOnline = true
      }
    }
    notify()
    return getState()
  }

  function waitCancellable(ms, externalSignal) {
    if (ms <= 0) return Promise.resolve()
    const gen = generation
    const signal = externalSignal
      ? AbortSignal.any([modeAbort.signal, externalSignal])
      : modeAbort.signal

    if (signal.aborted) {
      return Promise.reject(new DOMException('Simulation aborted', 'AbortError'))
    }
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort)
        activeTimers.delete(timer)
      }
      const onAbort = () => {
        clearTimeout(timer)
        cleanup()
        reject(new DOMException('Simulation aborted', 'AbortError'))
      }
      const timer = setTimeout(() => {
        cleanup()
        if (gen !== generation || !isEffectiveOnline()) {
          reject(new DOMException('Network mode changed', 'AbortError'))
        } else {
          resolve()
        }
      }, ms)
      activeTimers.add(timer)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  function sampleSlowDelay() {
    if (mode !== 'slow') return 0
    const jitter = slowJitterMs > 0 ? Math.round((Math.random() * 2 - 1) * slowJitterMs) : 0
    return Math.max(0, slowDelayMs + jitter)
  }

  async function simulatedFetch(url, init = {}) {
    const gen = generation
    if (!isEffectiveOnline()) {
      throw new TypeError('Network unavailable (offline)')
    }
    const signal = init.signal
      ? AbortSignal.any([modeAbort.signal, init.signal])
      : modeAbort.signal

    if (mode === 'slow') {
      await waitCancellable(sampleSlowDelay(), signal)
    }
    if (gen !== generation || !isEffectiveOnline()) {
      throw new DOMException('Aborted on network mode change', 'AbortError')
    }
    const response = await fetch(url, { ...init, signal })
    if (mode === 'slow') {
      await waitCancellable(sampleSlowDelay(), signal)
    }
    if (gen !== generation || !isEffectiveOnline()) {
      throw new DOMException('Aborted before acknowledgement delivery', 'AbortError')
    }
    return response
  }

  function createWebSocketClass(NativeWS = globalThis.WebSocket) {
    return class SimulatedWebSocket {
      static CONNECTING = 0
      static OPEN = 1
      static CLOSING = 2
      static CLOSED = 3

      constructor(url, protocols) {
        this.CONNECTING = 0
        this.OPEN = 1
        this.CLOSING = 2
        this.CLOSED = 3
        this._listeners = new Map()
        this._pendingTimers = new Set()
        this._closed = false
        this.binaryType = 'blob'
        this.onopen = null
        this.onmessage = null
        this.onerror = null
        this.onclose = null

        const gen = generation
        const ws = protocols ? new NativeWS(url, protocols) : new NativeWS(url)
        this._ws = ws

        const scheduleOp = (delay, fn) => {
          if (delay <= 0) {
            if (!this._closed && gen === generation && isEffectiveOnline()) fn()
            return
          }
          const t = setTimeout(() => {
            this._pendingTimers.delete(t)
            activeTimers.delete(t)
            if (!this._closed && gen === generation && isEffectiveOnline()) fn()
          }, delay)
          this._pendingTimers.add(t)
          activeTimers.add(t)
        }

        ws.onopen = ev => {
          if (this._closed || !isEffectiveOnline()) {
            ws.close()
            return
          }
          this.onopen?.(ev)
        }
        ws.onmessage = ev => {
          if (this._closed || !isEffectiveOnline()) return
          scheduleOp(sampleSlowDelay(), () => this.onmessage?.(ev))
        }
        ws.onerror = ev => {
          if (!this._closed) this.onerror?.(ev)
        }
        ws.onclose = ev => {
          this._clearTimers()
          this._closed = true
          this.onclose?.(ev)
        }
      }

      get readyState() {
        return this._ws.readyState
      }

      set binaryType(val) {
        if (this._ws) this._ws.binaryType = val
        this._binaryType = val
      }

      get binaryType() {
        return this._ws ? this._ws.binaryType : this._binaryType
      }

      _clearTimers() {
        for (const t of this._pendingTimers) {
          clearTimeout(t)
          activeTimers.delete(t)
        }
        this._pendingTimers.clear()
      }

      send(data) {
        if (this._closed || !isEffectiveOnline()) return
        const delay = sampleSlowDelay()
        if (delay <= 0) {
          if (this._ws.readyState === 1) this._ws.send(data)
          return
        }
        const gen = generation
        const t = setTimeout(() => {
          this._pendingTimers.delete(t)
          activeTimers.delete(t)
          if (!this._closed && gen === generation && isEffectiveOnline() && this._ws.readyState === 1) {
            this._ws.send(data)
          }
        }, delay)
        this._pendingTimers.add(t)
        activeTimers.add(t)
      }

      close(code, reason) {
        this._closed = true
        this._clearTimers()
        this._ws.close(code, reason)
      }
    }
  }

  function onRealConnectivity() {
    notify()
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onRealConnectivity)
    window.addEventListener('offline', onRealConnectivity)
  }

  return {
    getState,
    isEffectiveOnline,
    setConfig,
    simulatedFetch,
    createWebSocketClass,
    subscribe(callback) {
      subscribers.add(callback)
      callback(getState())
      return () => subscribers.delete(callback)
    },
    destroy() {
      clearPendingWork()
      subscribers.clear()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', onRealConnectivity)
        window.removeEventListener('offline', onRealConnectivity)
      }
    },
  }
}
