import { transactForReplay } from './replay.js'

export function fieldKey(widgetId, field) {
  return `${widgetId}:${field}`
}

export function makeConflictId(widgetId, field, editIdA, editIdB) {
  const [first, second] = [editIdA, editIdB].sort()
  return `conflict:${widgetId}:${field}:${first}:${second}`
}

export const defaultFieldAdapter = {
  isTargetActive(doc, targetId, sampleRecord) {
    const widget = doc.getArray('widgets').toArray().find(w => w.get('id') === targetId)
    if (widget) return true
    if (sampleRecord?.kind === 'field') return true
    if (sampleRecord?.field && doc.getMap('fields').has(fieldKey(targetId, sampleRecord.field))) {
      return true
    }
    return false
  },
  getValue(doc, targetId, field) {
    const widget = doc.getArray('widgets').toArray().find(w => w.get('id') === targetId)
    if (widget) {
      if (field === 'title') return widget.get('title')
      const config = widget.get('config')
      return config ? config.get(field) : undefined
    }
    return doc.getMap('fields').get(fieldKey(targetId, field))
  },
  getLabel(doc, targetId, sampleRecord) {
    const widget = doc.getArray('widgets').toArray().find(w => w.get('id') === targetId)
    if (widget) return widget.get('title') || targetId
    return sampleRecord?.targetLabel || targetId
  },
  setValue(doc, targetId, field, value) {
    const widget = doc.getArray('widgets').toArray().find(w => w.get('id') === targetId)
    if (widget) {
      if (field === 'title') {
        if (widget.get('title') !== value) widget.set('title', value)
      } else {
        const config = widget.get('config')
        if (config && config.get(field) !== value) config.set(field, value)
      }
      return
    }
    const fieldsMap = doc.getMap('fields')
    const key = fieldKey(targetId, field)
    if (fieldsMap.get(key) !== value) fieldsMap.set(key, value)
  },
}

function isAncestor(ancestorId, targetId, parentMap) {
  if (!ancestorId || !targetId) return false
  if (ancestorId === targetId) return true
  const visited = new Set([targetId])
  const queue = [targetId]
  while (queue.length) {
    const cur = queue.shift()
    const parents = parentMap.get(cur)
    if (!parents) continue
    for (const parent of parents) {
      if (parent === ancestorId) return true
      if (!visited.has(parent)) {
        visited.add(parent)
        queue.push(parent)
      }
    }
  }
  return false
}

export function detectConflicts(doc, currentDeviceId, fieldAdapter = defaultFieldAdapter) {
  const editHistory = doc.getMap('editHistory')
  const resolutions = doc.getMap('conflictResolutions')

  // Group edits by targetId:field (skipping deleted targets)
  const byField = new Map()
  for (const record of editHistory.values()) {
    const targetId = record?.targetId || record?.widgetId
    if (!record || !record.editId || !targetId || !record.field) continue
    if (!fieldAdapter.isTargetActive(doc, targetId, record)) continue
    const key = fieldKey(targetId, record.field)
    if (!byField.has(key)) byField.set(key, [])
    byField.get(key).push({ ...record, targetId, widgetId: targetId })
  }

  // Build causal parent map across edits and conflict resolutions
  const parentMap = new Map()
  for (const record of editHistory.values()) {
    if (!record?.editId) continue
    if (!parentMap.has(record.editId)) parentMap.set(record.editId, new Set())
    if (record.baseEditId) parentMap.get(record.editId).add(record.baseEditId)
    if (Array.isArray(record.parents)) {
      for (const p of record.parents) parentMap.get(record.editId).add(p)
    }
  }

  const resolvedPairKeys = new Set()
  for (const res of resolutions.values()) {
    if (!res) continue
    if (res.conflictId) resolvedPairKeys.add(res.conflictId)
    if (res.resolutionEditId && Array.isArray(res.editIds)) {
      if (!parentMap.has(res.resolutionEditId)) parentMap.set(res.resolutionEditId, new Set())
      for (const eid of res.editIds) parentMap.get(res.resolutionEditId).add(eid)
    }
  }

  const conflicts = []

  for (const [key, records] of byField.entries()) {
    if (records.length < 2) continue
    const allIds = records.map(r => r.editId)

    // Determine "head" edits that have no descendants among edits or resolutions
    const hasDescendant = new Set()
    for (const r of records) {
      for (const p of parentMap.get(r.editId) || []) {
        hasDescendant.add(p)
      }
    }
    for (const res of resolutions.values()) {
      if (!res?.editIds) continue
      for (const eid of res.editIds) hasDescendant.add(eid)
    }

    const heads = records.filter(r => !hasDescendant.has(r.editId))
    if (heads.length < 2) continue

    // Keep latest head per deviceId
    const latestByDevice = new Map()
    for (const head of heads) {
      const prev = latestByDevice.get(head.deviceId)
      if (!prev || head.t > prev.t || (head.t === prev.t && head.editId > prev.editId)) {
        latestByDevice.set(head.deviceId, head)
      }
    }
    const deviceHeads = [...latestByDevice.values()].sort((a, b) => a.editId.localeCompare(b.editId))
    if (deviceHeads.length < 2) continue

    // Compare pairs of distinct-device heads that are genuinely concurrent
    for (let i = 0; i < deviceHeads.length; i++) {
      for (let j = i + 1; j < deviceHeads.length; j++) {
        const a = deviceHeads[i]
        const b = deviceHeads[j]
        if (isAncestor(a.editId, b.editId, parentMap) || isAncestor(b.editId, a.editId, parentMap)) {
          continue
        }
        if (a.proposedValue === b.proposedValue) continue
        const targetId = a.targetId || a.widgetId
        const conflictId = makeConflictId(targetId, a.field, a.editId, b.editId)
        if (resolutions.has(conflictId) || resolvedPairKeys.has(conflictId)) continue

        const mine = a.deviceId === currentDeviceId ? a : (b.deviceId === currentDeviceId ? b : a)
        const theirs = mine === a ? b : a
        const mergedValue = fieldAdapter.getValue(doc, targetId, a.field)
        const label = fieldAdapter.getLabel(doc, targetId, a)

        conflicts.push({
          conflictId,
          targetId,
          widgetId: targetId,
          targetTitle: label,
          widgetTitle: label,
          field: a.field,
          mine: {
            editId: mine.editId,
            deviceId: mine.deviceId,
            value: mine.proposedValue,
            t: mine.t,
          },
          theirs: {
            editId: theirs.editId,
            deviceId: theirs.deviceId,
            value: theirs.proposedValue,
            t: theirs.t,
          },
          mergedValue,
          editIds: [a.editId, b.editId],
        })
      }
    }
  }

  return conflicts.sort((a, b) => a.conflictId.localeCompare(b.conflictId))
}

export function createConflictController({
  doc,
  getDoc,
  onDocChange,
  deviceId,
  logEvent,
  canEdit,
  fieldAdapter = defaultFieldAdapter,
}) {
  const resolveDoc = typeof getDoc === 'function' ? getDoc : () => doc
  let activeDoc = resolveDoc()
  const subscribers = new Set()
  let current = detectConflicts(activeDoc, deviceId, fieldAdapter)

  function refresh() {
    const next = detectConflicts(activeDoc, deviceId, fieldAdapter)
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      current = next
      for (const cb of subscribers) cb(current)
    }
  }

  const onUpdate = () => refresh()
  activeDoc.on('update', onUpdate)
  const unsubscribeDoc = onDocChange?.(nextDoc => {
    if (nextDoc === activeDoc) return
    activeDoc.off('update', onUpdate)
    activeDoc = nextDoc
    activeDoc.on('update', onUpdate)
    refresh()
  })

  function resolveConflict(conflictId, choice) {
    if (!canEdit()) return false
    const conflict = current.find(c => c.conflictId === conflictId)
    if (!conflict) return false
    if (!['mine', 'theirs', 'merged'].includes(choice)) return false

    const chosenValue = choice === 'mine'
      ? conflict.mine.value
      : choice === 'theirs'
        ? conflict.theirs.value
        : conflict.mergedValue

    const resolutionEditId = `res-${conflictId}-${choice}`
    const targetId = conflict.targetId || conflict.widgetId
    const resolutions = activeDoc.getMap('conflictResolutions')
    const fieldVersions = activeDoc.getMap('fieldVersions')
    const editHistory = activeDoc.getMap('editHistory')

    const dashboardUpdate = transactForReplay(activeDoc, () => {
      fieldAdapter.setValue(activeDoc, targetId, conflict.field, chosenValue)
      fieldVersions.set(fieldKey(targetId, conflict.field), {
        editId: resolutionEditId,
        deviceId,
        value: chosenValue,
        t: Date.now(),
      })
      editHistory.set(resolutionEditId, {
        editId: resolutionEditId,
        targetId,
        widgetId: targetId,
        targetLabel: conflict.targetTitle || conflict.widgetTitle,
        field: conflict.field,
        kind: conflict.kind,
        deviceId,
        proposedValue: chosenValue,
        parents: conflict.editIds,
        t: Date.now(),
      })
      resolutions.set(conflictId, {
        conflictId,
        targetId,
        widgetId: targetId,
        field: conflict.field,
        choice,
        chosenValue,
        editIds: conflict.editIds,
        resolutionEditId,
        resolvedByDevice: deviceId,
        resolvedAt: Date.now(),
      })
    })

    logEvent('resolveConflict', {
      dashboardUpdate,
      conflictId,
      targetId,
      widgetId: targetId,
      field: conflict.field,
      choice,
      chosenValue,
      resolutionEditId,
      editIds: conflict.editIds,
      clientId: activeDoc.clientID,
    })
    refresh()
    return true
  }

  return {
    getConflicts: () => current,
    onConflictsChange(callback) {
      subscribers.add(callback)
      callback(current)
      return () => subscribers.delete(callback)
    },
    resolveConflict,
    destroyConflicts() {
      unsubscribeDoc?.()
      activeDoc.off('update', onUpdate)
      subscribers.clear()
    },
  }
}
