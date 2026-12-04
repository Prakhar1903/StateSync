import { useEffect, useRef } from 'react'

export function WidgetPanel({ widget, drafts, draftFocus, focusRequest, onFocusRestored, readOnly, onDraft, onFocusField, onApply }) {
  const titleRef = useRef(null)
  const filterRef = useRef(null)
  const widgetDraft = drafts?.[widget.id] || {}
  const title = typeof widgetDraft.title === 'string' ? widgetDraft.title : widget.title
  const filter = typeof widgetDraft.filter === 'string' ? widgetDraft.filter : widget.config.filter

  useEffect(() => {
    if (!focusRequest) return
    if (draftFocus?.widgetId === widget.id) {
      const target = draftFocus.field === 'title' ? titleRef.current : filterRef.current
      target?.focus()
    }
    onFocusRestored?.()
  }, [focusRequest, draftFocus?.widgetId, draftFocus?.field, widget.id, onFocusRestored])

  function submit(event) {
    event.preventDefault()
    if (readOnly) return
    onApply(widget.id, { title: title.trim(), filter })
  }

  return (
    <form className="panel-content" onSubmit={submit}>
      <h2>Widget settings</h2>
      <label htmlFor="widget-title">Title</label>
      <input
        ref={titleRef}
        id="widget-title"
        value={title}
        disabled={readOnly}
        onFocus={() => { if (!readOnly) onFocusField(widget.id, 'title') }}
        onChange={event => onDraft(widget.id, 'title', event.target.value, widget.title)}
        required
      />
      <label htmlFor="widget-filter">Filter</label>
      <input
        ref={filterRef}
        id="widget-filter"
        autoComplete="off"
        placeholder="e.g. region = West"
        value={filter}
        disabled={readOnly}
        onFocus={() => { if (!readOnly) onFocusField(widget.id, 'filter') }}
        onChange={event => onDraft(widget.id, 'filter', event.target.value, widget.config.filter)}
      />
      <p className="muted">Applied filter <strong>{widget.config.filter || 'All records'}</strong></p>
      <button className="primary" type="submit" disabled={readOnly || !title.trim()}>Apply</button>
    </form>
  )
}
