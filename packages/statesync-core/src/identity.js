export function toHttpOrigin(serverUrl) {
  const base = new URL(serverUrl)
  base.protocol = base.protocol === 'wss:' ? 'https:' : 'http:'
  return base.href.replace(/\/$/, '')
}

function memoryStorage() {
  const map = new Map()
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  }
}

export function createIdentityClient({
  serverUrl,
  storage = globalThis.localStorage ?? memoryStorage(),
  fetchImpl = (...args) => globalThis.fetch(...args),
}) {
  const httpOrigin = toHttpOrigin(serverUrl)
  const keyFor = userId => `statesync-auth:${userId}`
  function getStoredAuth(userId) {
    try {
      const raw = storage.getItem(keyFor(userId))
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (!parsed || parsed.userId !== userId || typeof parsed.token !== 'string') return null
      return parsed
    } catch {
      return null
    }
  }

  function setStoredAuth(userId, auth) {
    storage.setItem(keyFor(userId), JSON.stringify({
      userId: auth.userId,
      name: auth.name,
      role: auth.role,
      token: auth.token,
    }))
  }

  function clearStoredAuth(userId) {
    storage.removeItem(keyFor(userId))
  }

  async function login(userId, signal, customFetch = fetchImpl) {
    const response = await customFetch(`${httpOrigin}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
      signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const err = new Error(data.error || `Login failed (${response.status})`)
      err.status = response.status
      throw err
    }
    setStoredAuth(userId, data)
    return data
  }

  async function fetchMe(token, signal, customFetch = fetchImpl) {
    const response = await customFetch(`${httpOrigin}/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const err = new Error(data.error || `Auth check failed (${response.status})`)
      err.status = response.status
      throw err
    }
    return data
  }

  async function setRole(token, targetUserId, role, signal, customFetch = fetchImpl) {
    const response = await customFetch(`${httpOrigin}/admin/role`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ userId: targetUserId, role }),
      signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const err = new Error(data.error || `Role update failed (${response.status})`)
      err.status = response.status
      throw err
    }
    const storedTarget = getStoredAuth(targetUserId)
    if (storedTarget) {
      setStoredAuth(targetUserId, { ...storedTarget, role: data.role })
    }
    return data
  }

  async function resolveAuth(userId, signal, { online = true, fetchFn = fetchImpl } = {}) {
    const stored = getStoredAuth(userId)
    const isOnline = online && (typeof navigator?.onLine === 'boolean' ? navigator.onLine : true)
    if (!isOnline) {
      return stored
        ? { ...stored, verified: false, offline: true }
        : { userId, name: userId, role: null, token: null, verified: false, offline: true }
    }

    try {
      let token = stored?.token
      let me
      if (token) {
        try {
          me = await fetchMe(token, signal, fetchFn)
        } catch (error) {
          if (error.status !== 401) throw error
          clearStoredAuth(userId)
          token = null
        }
      }
      if (!token) {
        const loggedIn = await login(userId, signal, fetchFn)
        token = loggedIn.token
        me = await fetchMe(token, signal, fetchFn)
      }
      const next = { ...me, token }
      setStoredAuth(userId, next)
      return { ...next, verified: true, offline: false }
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      return stored
        ? { ...stored, verified: false, offline: true }
        : { userId, name: userId, role: null, token: null, verified: false, offline: true }
    }
  }

  async function createHandoffCode(token, { appId = 'dashboard', dashboardId, deviceId } = {}, signal, customFetch = fetchImpl) {
    const response = await customFetch(`${httpOrigin}/handoff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ appId, dashboardId, deviceId }),
      signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const err = new Error(data.error || `Handoff failed (${response.status})`)
      err.status = response.status
      throw err
    }
    return data
  }

  async function redeemHandoffCode(code, signal, customFetch = fetchImpl) {
    const response = await customFetch(`${httpOrigin}/handoff/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const err = new Error(data.error || `Handoff redemption failed (${response.status})`)
      err.status = response.status
      throw err
    }
    setStoredAuth(data.userId, data)
    return data
  }

  return {
    httpOrigin,
    getStoredAuth,
    setStoredAuth,
    clearStoredAuth,
    login,
    fetchMe,
    setRole,
    resolveAuth,
    createHandoffCode,
    redeemHandoffCode,
  }
}
