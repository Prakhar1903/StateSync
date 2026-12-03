import { useState } from 'react'

export function WidgetPanel({ widget, draft, onDraft, onApply }) {
  const [title, setTitle] = useState(null)
  const filter = draft?.widgetId === widget.id && draft.field === 'filter'
    ? draft.value : widget.config.filter

  function submit(event) {
    event.preventDefault()
    if (onApply(widget.id, { title: (title ?? widget.title).trim(), filter })) setTitle(null)
  }

  return (
    <form className="panel-content" onSubmit={submit}>
      <h2>Widget settings</h2>
      <label htmlFor="widget-title">Title</label>
      <input id="widget-title" value={title ?? widget.title} onChange={event => setTitle(event.target.value)} required />
      <label htmlFor="widget-filter">Filter</label>
      <input id="widget-filter" autoComplete="off" placeholder="e.g. region = West"
        value={filter} onChange={event => onDraft(widget.id, event.target.value)} />
      <p className="muted">Applied filter <strong>{widget.config.filter || 'All records'}</strong></p>
      <button className="primary" type="submit" disabled={!(title ?? widget.title).trim()}>Apply</button>
    </form>
  )
}
