import * as Y from 'yjs'
import { fieldKey } from './conflicts.js'

export const widgetTypes = ['kpi', 'chart', 'table']

export function createId() {
  return [...crypto.getRandomValues(new Uint8Array(12))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export function createDocumentState(doc, logEvent, canEdit = () => true, deviceId = null) {
  const widgets = doc.getArray('widgets')
  const meta = doc.getMap('meta')
  const fieldVersions = doc.getMap('fieldVersions')
  const editHistory = doc.getMap('editHistory')
  const find = id => widgets.toArray().find(widget => widget.get('id') === id)

  return {
    read() {
      return { widgets: widgets.toJSON(), meta: meta.toJSON() }
    },
    chooseDataset(dataset) {
      if (!canEdit()) return false
      doc.transact(() => {
        if (!meta.has('name')) meta.set('name', 'Dashboard studio')
        if (meta.get('dataset') !== dataset) meta.set('dataset', dataset)
      })
      return true
    },
    addWidget(type) {
      if (!canEdit()) return null
      if (!widgetTypes.includes(type)) throw new Error('Unknown widget type')
      const id = createId()
      const offset = widgets.length % 24
      const config = new Y.Map([['filter', '']])
      const title = { kpi: 'Key metric', chart: 'Trend chart', table: 'Data table' }[type]
      const x = 32 + (offset % 4) * 300
      const y = 32 + Math.floor(offset / 4) * 172
      doc.transact(() => {
        if (!meta.has('name')) meta.set('name', 'Dashboard studio')
        widgets.push([new Y.Map(Object.entries({ id, type, title, config, x, y }))])
      })
      logEvent('addWidget', { id, type, title, x, y })
      return id
    },
    moveWidget(id, x, y) {
      if (!canEdit()) return false
      const widget = find(id)
      if (!widget || (widget.get('x') === x && widget.get('y') === y)) return false
      doc.transact(() => {
        widget.set('x', x)
        widget.set('y', y)
      })
      logEvent('moveWidget', { id, x, y })
      return true
    },
    editWidget(id, fields) {
      if (!canEdit()) return false
      const widget = find(id)
      if (!widget) return false
      const config = widget.get('config')
      const changed = {}
      const editMetadata = []
      const now = Date.now()

      doc.transact(() => {
        if ('title' in fields && widget.get('title') !== fields.title) {
          const key = fieldKey(id, 'title')
          const observed = fieldVersions.get(key)
          const baseEditId = observed?.editId ?? null
          const baseValue = widget.get('title')
          const editId = createId()
          widget.set('title', fields.title)
          changed.title = fields.title
          const record = {
            editId,
            widgetId: id,
            field: 'title',
            deviceId,
            proposedValue: fields.title,
            baseEditId,
            baseValue,
            t: now,
          }
          fieldVersions.set(key, { editId, deviceId, value: fields.title, t: now })
          editHistory.set(editId, record)
          editMetadata.push(record)
        }
        if ('filter' in fields && config.get('filter') !== fields.filter) {
          const key = fieldKey(id, 'filter')
          const observed = fieldVersions.get(key)
          const baseEditId = observed?.editId ?? null
          const baseValue = config.get('filter')
          const editId = createId()
          config.set('filter', fields.filter)
          changed.filter = fields.filter
          const record = {
            editId,
            widgetId: id,
            field: 'filter',
            deviceId,
            proposedValue: fields.filter,
            baseEditId,
            baseValue,
            t: now,
          }
          fieldVersions.set(key, { editId, deviceId, value: fields.filter, t: now })
          editHistory.set(editId, record)
          editMetadata.push(record)
        }
      })
      if (Object.keys(changed).length) {
        logEvent('editWidget', { id, ...changed, edits: editMetadata })
      }
      return true
    },
  }
}
