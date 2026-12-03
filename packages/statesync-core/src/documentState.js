import * as Y from 'yjs'

export const widgetTypes = ['kpi', 'chart', 'table']

export function createId() {
  return [...crypto.getRandomValues(new Uint8Array(12))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export function createDocumentState(doc, logEvent) {
  const widgets = doc.getArray('widgets')
  const meta = doc.getMap('meta')
  const find = id => widgets.toArray().find(widget => widget.get('id') === id)

  return {
    read() {
      return { widgets: widgets.toJSON(), meta: meta.toJSON() }
    },
    chooseDataset(dataset) {
      doc.transact(() => {
        if (!meta.has('name')) meta.set('name', 'Dashboard studio')
        if (meta.get('dataset') !== dataset) meta.set('dataset', dataset)
      })
    },
    addWidget(type) {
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
      const widget = find(id)
      if (!widget || (widget.get('x') === x && widget.get('y') === y)) return
      doc.transact(() => {
        widget.set('x', x)
        widget.set('y', y)
      })
      logEvent('moveWidget', { id, x, y })
    },
    editWidget(id, fields) {
      const widget = find(id)
      if (!widget) return false
      const config = widget.get('config')
      const changed = {}
      doc.transact(() => {
        if ('title' in fields && widget.get('title') !== fields.title) {
          widget.set('title', fields.title)
          changed.title = fields.title
        }
        if ('filter' in fields && config.get('filter') !== fields.filter) {
          config.set('filter', fields.filter)
          changed.filter = fields.filter
        }
      })
      if (Object.keys(changed).length) logEvent('editWidget', { id, ...changed })
      return true
    },
  }
}
