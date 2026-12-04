export function NetworkPanel({ simState, onConfigure }) {
  const mode = simState?.mode || 'online'

  return (
    <div className="network-panel" role="region" aria-label="Network simulation">
      <div className="network-modes" role="group" aria-label="Simulation mode">
        {[
          { id: 'online', label: 'Online' },
          { id: 'offline', label: 'Offline' },
          { id: 'slow', label: 'Slow' },
          { id: 'flaky', label: 'Flaky' },
        ].map(opt => (
          <button
            key={opt.id}
            type="button"
            className={mode === opt.id ? 'mode-btn active' : 'mode-btn'}
            aria-pressed={mode === opt.id}
            onClick={() => onConfigure({ mode: opt.id })}
          >
            {opt.label}
          </button>
        ))}
        {simState?.simulated && (
          <span className="simulated-badge">
            Simulated · {mode}
            {!simState.realOnline ? ' (real offline overrides)' : ''}
          </span>
        )}
      </div>

      <div className="network-params">
        <label htmlFor="sim-slow-delay">
          Slow delay (ms)
          <input
            id="sim-slow-delay"
            type="number"
            min={0}
            max={10000}
            step={50}
            value={simState?.slowDelayMs ?? 600}
            onChange={e => onConfigure({ slowDelayMs: Number(e.target.value) })}
          />
        </label>
        <label htmlFor="sim-slow-jitter">
          Jitter (ms)
          <input
            id="sim-slow-jitter"
            type="number"
            min={0}
            max={5000}
            step={50}
            value={simState?.slowJitterMs ?? 200}
            onChange={e => onConfigure({ slowJitterMs: Number(e.target.value) })}
          />
        </label>
        <label htmlFor="sim-flaky-seed">
          Flaky seed
          <input
            id="sim-flaky-seed"
            type="number"
            min={1}
            step={1}
            value={simState?.flakySeed ?? 42}
            onChange={e => onConfigure({ flakySeed: Number(e.target.value) })}
          />
        </label>
        <div className="network-effective">
          <span>Effective link:</span>
          <strong>{simState?.effectiveOnline ? 'Online' : 'Offline'}</strong>
        </div>
      </div>
    </div>
  )
}
