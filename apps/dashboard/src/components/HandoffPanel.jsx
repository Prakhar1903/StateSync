import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

export function HandoffView({ engine, status, autoStart = false, onClose }) {
  const [state, setState] = useState({ status: 'idle' })
  const [copied, setCopied] = useState(false)

  async function startHandoff() {
    setCopied(false)
    const isPending = engine.hasPendingSession() || status.pendingBatchesCount > 0
    setState({
      status: isPending ? 'pending' : 'creating',
    })
    try {
      const result = await engine.createHandoff()
      const target = new URL(location.href)
      target.searchParams.delete('code')
      target.searchParams.set('handoff', result.code)
      const url = target.toString()
      const svg = await QRCode.toString(url, { type: 'svg', margin: 2, width: 184 })
      setState({
        status: 'ready',
        code: result.code,
        url,
        svg,
        expiresAt: result.expiresAt,
      })
    } catch (error) {
      setState({ status: 'error', error: error.message || 'Could not start handoff' })
    }
  }

  useEffect(() => {
    if (autoStart) void startHandoff()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart])

  async function copyUrl() {
    if (!state.url) return
    try {
      await navigator.clipboard.writeText(state.url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="handoff-view" role="region" aria-label="Device handoff">
      <div className="handoff-actions-row">
        <button type="button" className="primary" onClick={startHandoff}>
          {state.status === 'ready' ? 'Generate new code' : 'Continue on another device'}
        </button>
        {onClose && (
          <button type="button" className="secondary" onClick={onClose}>Close</button>
        )}
      </div>

      {state.status === 'pending' && (
        <p className="handoff-pending" role="status">
          Session pending durable acknowledgement… waiting before showing QR code.
        </p>
      )}
      {state.status === 'creating' && (
        <p className="handoff-pending" role="status">Creating single-use handoff code…</p>
      )}
      {state.status === 'error' && (
        <p className="handoff-error" role="alert">{state.error}</p>
      )}
      {state.status === 'ready' && (
        <div className="handoff-ready">
          <div className="handoff-qr" dangerouslySetInnerHTML={{ __html: state.svg }} />
          <div className="handoff-details">
            <strong className="handoff-ready-badge">Ready to scan</strong>
            <p className="muted">
              Single-use · expires at {new Date(state.expiresAt).toLocaleTimeString()} (2 minutes).
            </p>
            <div className="handoff-url-row">
              <input
                type="text"
                readOnly
                aria-label="Handoff URL"
                value={state.url}
                onFocus={e => e.target.select()}
              />
              <button type="button" className="secondary" onClick={copyUrl}>
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
