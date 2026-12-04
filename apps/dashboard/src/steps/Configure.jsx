import { WidgetPanel } from '../components/WidgetPanel.jsx'

export function Configure({ widget, drafts, draftFocus, focusRequest, onFocusRestored, readOnly, onDraft, onFocusField, onApply }) {
  if (!widget) return <section className="panel-content"><h2>Widget settings</h2><p>Select a widget on the canvas.</p></section>
  return <WidgetPanel key={widget.id} {...{ widget, drafts, draftFocus, focusRequest, onFocusRestored, readOnly, onDraft, onFocusField, onApply }} />
}
