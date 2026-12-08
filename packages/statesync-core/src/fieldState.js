import { fieldKey } from './conflicts.js'
import { transactForReplay } from './replay.js'

const defaultCanEdit = () => true
const createId = () => crypto.randomUUID()

/**
 * Shared conflict-tracked key/value field state backed by a Y.Map (`fields`)
 * plus `fieldVersions` and `editHistory` for concurrent edit detection and resolution.
 */
export function createFieldState(doc, logEvent, options = {}) {
  const { canEdit = defaultCanEdit, deviceId = 'unknown' } = options
  const fields = doc.getMap('fields')
  const fieldVersions = doc.getMap('fieldVersions')
  const editHistory = doc.getMap('editHistory')

  function readTarget(targetId) {
    if (targetId) {
      const prefix = `${targetId}:`
      const result = {}
      for (const [key, value] of fields.entries()) {
        if (key.startsWith(prefix)) {
          result[key.slice(prefix.length)] = value
        }
      }
      return result
    }
    const grouped = {}
    for (const [key, value] of fields.entries()) {
      const idx = key.indexOf(':')
      if (idx === -1) {
        grouped[key] = value
      } else {
        const tid = key.slice(0, idx)
        const fld = key.slice(idx + 1)
        if (!grouped[tid]) grouped[tid] = {}
        grouped[tid][fld] = value
      }
    }
    return grouped
  }

  return {
    read(targetId = null) {
      return readTarget(targetId)
    },
    getValue(targetId, field) {
      return fields.get(fieldKey(targetId, field))
    },
    editField(targetId, field, value, { label = targetId } = {}) {
      if (!canEdit()) return false
      if (!targetId || !field) return false
      const key = fieldKey(targetId, field)
      if (fields.get(key) === value) return false

      const observed = fieldVersions.get(key)
      const baseEditId = observed?.editId ?? null
      const baseValue = fields.get(key)
      const editId = createId()
      const now = Date.now()
      const record = {
        editId,
        targetId,
        widgetId: targetId,
        targetLabel: label,
        field,
        kind: 'field',
        deviceId,
        clientId: doc.clientID,
        proposedValue: value,
        baseEditId,
        baseValue,
        t: now,
      }

      const dashboardUpdate = transactForReplay(doc, () => {
        fields.set(key, value)
        fieldVersions.set(key, { editId, deviceId, value, t: now })
        editHistory.set(editId, record)
      })

      logEvent('editField', {
        targetId,
        label,
        field,
        value,
        editId,
        baseEditId,
        baseValue,
        clientId: doc.clientID,
        edits: [record],
        dashboardUpdate,
      })
      return true
    },
    onChange(callback, targetId = null) {
      const notify = () => callback(readTarget(targetId))
      fields.observe(notify)
      return () => fields.unobserve(notify)
    },
  }
}
