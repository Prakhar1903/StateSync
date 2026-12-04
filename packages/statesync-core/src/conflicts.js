import { transactForReplay } from './replay.js'

export function fieldKey(widgetId, field) {
  return `${widgetId}:${field}`
}

export function makeConflictId(widgetId, field, editIdA, editIdB) {
  const [first, second] = [editIdA, editIdB].sort()
  return `conflict:${widgetId}:${field}:${first}:${second}`
}

function getWidgetCurrentValue(doc, widgetId, field) {
  const widgets = doc.getArray('widgets').toArray()
  const widget = widgets.find(w => w.get('id') === widgetId)
  if (!widget) return undefined
  if (field === 'title') return widget.get('title')
  const config = widget.get('config')
  if (!config) return undefined
  return config.get(field)
}

function getWidgetLabel(doc, widgetId) {
  const widgets = doc.getArray('widgets').toArray()
  const widget = widgets.find(w => w.get('id') === widgetId)
  return widget?.get('title') || widgetId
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

export function detectConflicts(doc, currentDeviceId) {
  const editHistory = doc.getMap('editHistory')
  const resolutions = doc.getMap('conflictResolutions')
  const activeWidgetIds = new Set(doc.getArray('widgets').toArray().map(w => w.get('id')))

  // Group edits by widgetId:field (skipping widgets that were deleted)
  const byField = new Map()
  for (const record of editHistory.values()) {
    if (!record || !record.editId || !record.widgetId || !record.field) continue
    if (!activeWidgetIds.has(record.widgetId)) continue
    const key = fieldKey(record.widgetId, record.field)
    if (!byField.has(key)) byField.set(key, [])
    byField.get(key).push(record)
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
        const conflictId = makeConflictId(a.widgetId, a.field, a.editId, b.editId)
        if (resolutions.has(conflictId) || resolvedPairKeys.has(conflictId)) continue

        const mine = a.deviceId === currentDeviceId ? a : (b.deviceId === currentDeviceId ? b : a)
        const theirs = mine === a ? b : a
        const mergedValue = getWidgetCurrentValue(doc, a.widgetId, a.field)

        conflicts.push({
          conflictId,
          widgetId: a.widgetId,
          widgetTitle: getWidgetLabel(doc, a.widgetId),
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

export function createConflictController({ doc, getDoc, onDocChange, deviceId, logEvent, canEdit }) {
  const resolveDoc = typeof getDoc === 'function' ? getDoc : () => doc
  let activeDoc = resolveDoc()
  const subscribers = new Set()
  let current = detectConflicts(activeDoc, deviceId)

  function refresh() {
    const next = detectConflicts(activeDoc, deviceId)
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
    const widgets = activeDoc.getArray('widgets').toArray()
    const widget = widgets.find(w => w.get('id') === conflict.widgetId)
    const resolutions = activeDoc.getMap('conflictResolutions')
    const fieldVersions = activeDoc.getMap('fieldVersions')
    const editHistory = activeDoc.getMap('editHistory')

    const dashboardUpdate = transactForReplay(activeDoc, () => {
      if (widget) {
        if (conflict.field === 'title') {
          if (widget.get('title') !== chosenValue) widget.set('title', chosenValue)
        } else {
          const config = widget.get('config')
          if (config && config.get(conflict.field) !== chosenValue) {
            config.set(conflict.field, chosenValue)
          }
        }
      }
      fieldVersions.set(fieldKey(conflict.widgetId, conflict.field), {
        editId: resolutionEditId,
        deviceId,
        value: chosenValue,
        t: Date.now(),
      })
      editHistory.set(resolutionEditId, {
        editId: resolutionEditId,
        widgetId: conflict.widgetId,
        field: conflict.field,
        deviceId,
        proposedValue: chosenValue,
        parents: conflict.editIds,
        t: Date.now(),
      })
      resolutions.set(conflictId, {
        conflictId,
        widgetId: conflict.widgetId,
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
      widgetId: conflict.widgetId,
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
