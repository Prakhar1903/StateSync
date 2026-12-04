import { useState } from 'react'
import { HandoffView } from './HandoffPanel.jsx'
import { MetricsPanel } from './MetricsPanel.jsx'
import { NetworkPanel } from './NetworkPanel.jsx'
import { ReplayPanel } from './ReplayPanel.jsx'

export function DemoToolbar({ replayProps, networkProps, metricsProps, handoffProps }) {
  const [tab, setTab] = useState('replay')

  return (
    <section className="demo-toolbar" aria-label="Demo tools">
      <div className="demo-toolbar-head">
        <div className="demo-tabs" role="tablist" aria-label="Demo panels">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'replay'}
            className={tab === 'replay' ? 'demo-tab active' : 'demo-tab'}
            onClick={() => setTab('replay')}
          >
            Replay ({replayProps.timeline.frames.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'network'}
            className={tab === 'network' ? 'demo-tab active' : 'demo-tab'}
            onClick={() => setTab('network')}
          >
            Network{networkProps.simState?.simulated ? ` · Simulated (${networkProps.simState.mode})` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'metrics'}
            className={tab === 'metrics' ? 'demo-tab active' : 'demo-tab'}
            onClick={() => setTab('metrics')}
          >
            Metrics
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'handoff'}
            className={tab === 'handoff' ? 'demo-tab active' : 'demo-tab'}
            onClick={() => setTab('handoff')}
          >
            QR Handoff
          </button>
        </div>
        {networkProps.simState?.simulated && (
          <span className="simulated-badge">Simulated</span>
        )}
      </div>
      {tab === 'replay' && <ReplayPanel {...replayProps} />}
      {tab === 'network' && <NetworkPanel {...networkProps} />}
      {tab === 'metrics' && <MetricsPanel {...metricsProps} />}
      {tab === 'handoff' && <HandoffView {...handoffProps} />}
    </section>
  )
}
