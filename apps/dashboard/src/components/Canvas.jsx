import { useLayoutEffect, useRef, useState } from 'react'
import { WidgetPreview } from './WidgetPreview.jsx'

function Widget({ widget, selected, dataset, readOnly, onSelect, onMove, onDelete }) {
  const card = useRef(null)
  const drag = useRef(null)
  const [preview, setPreview] = useState(null)
  const position = preview ?? widget

  function bounded(x, y) {
    const element = card.current
    const surface = element.parentElement
    const viewport = surface.parentElement
    // Each viewport has the same logical scroll range, with room to view its edges.
    const width = surface.clientWidth - viewport.clientWidth
    const height = surface.clientHeight - viewport.clientHeight
    return {
      x: Math.round(Math.max(0, Math.min(x, width - element.offsetWidth))),
      y: Math.round(Math.max(0, Math.min(y, height - element.offsetHeight))),
    }
  }

  function begin(event) {
    if (readOnly || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const viewport = card.current.parentElement.parentElement
    drag.current = {
      pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY,
      scrollX: viewport.scrollLeft, scrollY: viewport.scrollTop,
      x: widget.x, y: widget.y,
    }
  }

  function positionAt(event) {
    const start = drag.current
    const viewport = card.current.parentElement.parentElement
    return bounded(
      start.x + event.clientX - start.clientX + viewport.scrollLeft - start.scrollX,
      start.y + event.clientY - start.clientY + viewport.scrollTop - start.scrollY,
    )
  }

  function move(event) {
    if (drag.current?.pointer === event.pointerId) setPreview(positionAt(event))
  }

  function drop(event) {
    if (drag.current?.pointer !== event.pointerId) return
    const { x, y } = positionAt(event)
    cancel()
    onMove(widget.id, x, y)
  }

  function cancel() {
    drag.current = null
    setPreview(null)
  }

  function nudge(event) {
    if (readOnly) return
    const offsets = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }
    if (!Object.hasOwn(offsets, event.key)) return
    event.preventDefault()
    const [dx, dy] = offsets[event.key]
    const { x, y } = bounded(widget.x + dx, widget.y + dy)
    onMove(widget.id, x, y)
  }

  return (
    <article ref={card} className={selected ? 'widget selected' : 'widget'}
      style={{ left: position.x, top: position.y }}>
      <header className="widget-header">
        <button type="button" className="widget-title" aria-pressed={selected}
          onClick={() => onSelect(widget.id)}>{widget.title}</button>
        <div className="widget-actions">
          <button type="button" className="drag-handle" aria-label={`Move ${widget.title}`}
            title={readOnly ? 'View only' : 'Drag or use arrow keys'} disabled={readOnly}
            onPointerDown={begin} onPointerMove={move}
            onPointerUp={drop} onPointerCancel={cancel} onLostPointerCapture={cancel}
            onKeyDown={nudge}>⠿</button>
          {onDelete && (
            <button type="button" className="widget-delete" aria-label={`Delete ${widget.title}`}
              title={readOnly ? 'View only' : `Delete ${widget.title}`} disabled={readOnly}
              onClick={() => { if (!readOnly) onDelete(widget.id) }}>×</button>
          )}
        </div>
      </header>
      <WidgetPreview type={widget.type} dataset={dataset} filter={widget.config.filter} />
      <p className="widget-filter">{widget.config.filter || 'All records'}</p>
    </article>
  )
}

export function Canvas({ widgets, dataset, selectedId, scroll, restoreToken = 0, readOnly, onSelect, onScroll, onMove, onDelete }) {
  const viewport = useRef(null)
  const lastPosition = useRef({ x: scroll.x, y: scroll.y })
  const suppressScroll = useRef(false)

  useLayoutEffect(() => {
    const element = viewport.current
    if (element.scrollLeft !== scroll.x || element.scrollTop !== scroll.y) {
      suppressScroll.current = true
      element.scrollTo(scroll.x, scroll.y)
      requestAnimationFrame(() => {
        suppressScroll.current = false
      })
    }
    lastPosition.current = { x: element.scrollLeft, y: element.scrollTop }
  }, [scroll.x, scroll.y, restoreToken])

  function recordScroll(event) {
    if (suppressScroll.current) return
    const { scrollLeft: x, scrollTop: y } = event.currentTarget
    if (x === scroll.x && y === scroll.y) return
    if (lastPosition.current?.x === x && lastPosition.current?.y === y) return
    lastPosition.current = { x, y }
    onScroll({ x, y })
  }

  return (
    <section className="canvas-section" aria-label="Dashboard canvas">
      <div className="canvas-header">
        <strong>Dashboard canvas</strong>
        <span>{widgets.length} {widgets.length === 1 ? 'widget' : 'widgets'}</span>
      </div>
      <div className="viewport" ref={viewport} onScroll={recordScroll} tabIndex={0} aria-label="Scrollable canvas">
        <div className="canvas">
          {!widgets.length && <p className="empty-canvas">Add a widget to start building your dashboard.</p>}
          {widgets.map(widget => (
            <Widget key={widget.id} widget={widget} dataset={dataset} selected={widget.id === selectedId}
              readOnly={readOnly} onSelect={onSelect} onMove={onMove} onDelete={onDelete} />
          ))}
        </div>
      </div>
    </section>
  )
}
