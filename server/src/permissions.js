import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from './atomic.js'

export const VALID_ROLES = Object.freeze(['viewer', 'editor', 'admin'])

const DEFAULT_USERS = Object.freeze({
  alice: { userId: 'alice', name: 'Alice', role: 'editor' },
  bob: { userId: 'bob', name: 'Bob', role: 'viewer' },
  carol: { userId: 'carol', name: 'Carol', role: 'admin' },
})

function normalizeUsers(raw) {
  const map = new Map()
  for (const [id, entry] of Object.entries(raw || {})) {
    const role = typeof entry === 'string' ? entry : entry?.role
    if (!VALID_ROLES.includes(role)) continue
    const name = typeof entry === 'object' && entry?.name
      ? String(entry.name)
      : id[0].toUpperCase() + id.slice(1)
    map.set(id, { userId: id, name, role })
  }
  return map
}

function serializeUsers(users) {
  const obj = {}
  for (const [id, user] of users.entries()) {
    obj[id] = { userId: user.userId, name: user.name, role: user.role }
  }
  return JSON.stringify(obj, null, 2) + '\n'
}

export async function createAuthStore(directory) {
  await mkdir(directory, { recursive: true })
  const usersFile = join(directory, 'users.json')
  const secretFile = join(directory, 'auth-secret')

  let users
  try {
    const text = await readFile(usersFile, 'utf8')
    users = normalizeUsers(JSON.parse(text))
    if (!users.size) throw new Error('Empty users.json')
  } catch (error) {
    if (error.code !== 'ENOENT') {
      // Only fall back if file didn't exist; rethrow parse/permission errors.
      throw error
    }
    users = normalizeUsers(DEFAULT_USERS)
    await atomicWriteFile(directory, usersFile, serializeUsers(users))
  }

  let secret
  if (process.env.STATESYNC_AUTH_SECRET) {
    secret = process.env.STATESYNC_AUTH_SECRET
  } else {
    try {
      secret = (await readFile(secretFile, 'utf8')).trim()
      if (!secret) throw new Error('Empty auth-secret')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      secret = randomBytes(32).toString('hex')
      await atomicWriteFile(directory, secretFile, secret + '\n')
    }
  }

  let roleTail = Promise.resolve()

  function sign(payloadB64) {
    return createHmac('sha256', secret).update(payloadB64).digest('base64url')
  }

  return {
    getUser(userId) {
      const user = users.get(userId)
      return user ? { ...user } : null
    },
    roleFor(userId) {
      return users.get(userId)?.role ?? 'viewer'
    },
    authorizeRoom(userId, room, mode) {
      return canAccessRoom(users.get(userId) || null, room, mode)
    },
    listUsers() {
      return [...users.values()].map(user => ({ ...user }))
    },
    setRole(userId, role) {
      const task = roleTail.then(async () => {
        if (!users.has(userId)) {
          const err = new Error(`Unknown user: ${userId}`)
          err.status = 404
          throw err
        }
        if (!VALID_ROLES.includes(role)) {
          const err = new Error(`Invalid role: ${role}`)
          err.status = 400
          throw err
        }
        const next = new Map(users)
        const existing = next.get(userId)
        next.set(userId, { ...existing, role })
        await atomicWriteFile(directory, usersFile, serializeUsers(next))
        users = next
        return { ...next.get(userId) }
      })
      roleTail = task.catch(() => {})
      return task
    },
    issueToken(userId) {
      const user = users.get(userId)
      if (!user) return null
      const payload = { userId: user.userId, issuedAt: Date.now() }
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
      const sigB64 = sign(payloadB64)
      return `${payloadB64}.${sigB64}`
    },
    verifyToken(token) {
      if (typeof token !== 'string') return null
      const parts = token.split('.')
      if (parts.length !== 2) return null
      const [payloadB64, sigB64] = parts
      if (!payloadB64 || !sigB64) return null
      const expectedSig = sign(payloadB64)
      const actualBuf = Buffer.from(sigB64, 'utf8')
      const expectedBuf = Buffer.from(expectedSig, 'utf8')
      if (actualBuf.length !== expectedBuf.length) return null
      if (!timingSafeEqual(actualBuf, expectedBuf)) return null
      try {
        const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
        if (!parsed || typeof parsed.userId !== 'string' || !Number.isFinite(parsed.issuedAt)) {
          return null
        }
        const user = users.get(parsed.userId)
        if (!user) return null
        return {
          userId: user.userId,
          name: user.name,
          role: user.role,
          issuedAt: parsed.issuedAt,
        }
      } catch {
        return null
      }
    },
  }
}

export function canAccessRoom(user, room, mode) {
  if (!user) return { allowed: false, reason: 'Unauthenticated' }
  const colon = room.indexOf(':')
  if (colon === -1) return { allowed: false, reason: 'Invalid room' }
  const kind = room.slice(0, colon)
  const target = room.slice(colon + 1)
  const owner = target.includes('.') ? target.slice(target.lastIndexOf('.') + 1) : target

  if (kind === 'session' || kind === 'private') {
    if (user.userId !== owner) {
      return {
        allowed: false,
        reason: kind === 'session' ? 'Session ownership mismatch' : 'Private room ownership mismatch',
      }
    }
    if (mode !== 'read' && mode !== 'write') {
      return { allowed: false, reason: 'Invalid access mode' }
    }
    return { allowed: true }
  }

  if (kind === 'dashboard' || kind === 'log') {
    if (mode === 'read') return { allowed: true }
    if (mode === 'write') {
      if (user.role === 'editor' || user.role === 'admin') return { allowed: true }
      return { allowed: false, reason: `Role '${user.role}' cannot write to ${kind} room` }
    }
    return { allowed: false, reason: 'Invalid access mode' }
  }

  return { allowed: false, reason: 'Unknown room kind' }
}
