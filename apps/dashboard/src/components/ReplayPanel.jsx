import { useEffect } from 'react'
import { stepNames } from './Stepper.jsx'

const SPEEDS = [1, 2, 4]

export function ReplayPanel({
  timeline,
  active,
  frameIndex,
  playing,
  speed,
  selectedDeviceId,
  onToggleActive,
  onSelectFrame,
  onTogglePlay,
  onChangeSpeed,
  onSelectDevice,
}) {
  const frames = timeline.frames || []
  const maxIndex = Math.max(0, frames.length - 1)
  const clampedIndex = Math.min(frameIndex, maxIndex)
  const currentFrame = frames[clampedIndex] || frames[0]

  useEffect(() => {
    if (!active || !playing) return
    if (clampedIndex >= maxIndex) {
      onTogglePlay(false)
      return
    }
    const timer = setTimeout(() => {
      onSelectFrame(Math.min(maxIndex, clampedIndex + 1))
    }, Math.round(900 / speed))
    return () => clearTimeout(timer)
  }, [active, playing, clampedIndex, maxIndex, speed, onSelectFrame, onTogglePlay])

  const markerCounts = frames.reduce(
    (acc, f) => {
      if (f.markers?.includes('offline')) acc.offline += 1
      if (f.markers?.includes('conflict')) acc.conflict += 1
      if (f.markers?.includes('resume')) acc.resume += 1
      return acc
    },
    { offline: 0, conflict: 0, resume: 0 },
  )

  return (
    <div className="replay-panel" role="region" aria-label="Replay controls">
      <div className="replay-top">
        <div className="replay-status-group">
          <button
            type="button"
            className={active ? 'primary' : 'secondary'}
            onClick={() => onToggleActive(!active)}
          >
            {active ? 'Close Replay' : 'Open Replay'}
          </button>
          {active && <span className="replay-active-pill">Replay active (read-only)</span>}
          {timeline.hasLegacyHistory && (
            <span className="replay-incomplete-badge">{timeline.incompleteLabel}</span>
          )}
        </div>
        <div className="replay-device-picker">
          <label htmlFor="replay-device-select">Session device</label>
          <select
            id="replay-device-select"
            value={selectedDeviceId || ''}
            onChange={event => onSelectDevice(event.target.value)}
          >
            {(timeline.devices || []).map(dev => (
              <option key={dev.deviceId} value={dev.deviceId}>{dev.deviceLabel}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="replay-controls">
        <button
          type="button"
          className="secondary"
          disabled={!active || clampedIndex <= 0}
          onClick={() => {
            onTogglePlay(false)
            onSelectFrame(Math.max(0, clampedIndex - 1))
          }}
        >
          Previous
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!active || maxIndex === 0}
          onClick={() => {
            if (!playing && clampedIndex >= maxIndex) onSelectFrame(0)
            onTogglePlay(!playing)
          }}
        >
          {playing ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!active || clampedIndex >= maxIndex}
          onClick={() => {
            onTogglePlay(false)
            onSelectFrame(Math.min(maxIndex, clampedIndex + 1))
          }}
        >
          Next
        </button>
        <div className="replay-speeds" role="group" aria-label="Playback speed">
          {SPEEDS.map(s => (
            <button
              key={s}
              type="button"
              className={speed === s ? 'speed-btn active' : 'speed-btn'}
              aria-pressed={speed === s}
              onClick={() => onChangeSpeed(s)}
            >
              {s}×
            </button>
          ))}
        </div>
        <label className="replay-slider-label" htmlFor="replay-scrubber">
          <span>Frame {clampedIndex + 1} / {frames.length}</span>
          <input
            id="replay-scrubber"
            type="range"
            min={0}
            max={maxIndex}
            step={1}
            value={clampedIndex}
            disabled={!active || maxIndex === 0}
            aria-valuetext={currentFrame ? `Frame ${clampedIndex + 1} of ${frames.length}: ${currentFrame.label}` : undefined}
            onChange={event => {
              onTogglePlay(false)
              onSelectFrame(Number(event.target.value))
            }}
          />
        </label>
      </div>

      {currentFrame && (
        <div className="replay-frame-summary">
          <div>
            <strong>{currentFrame.label}</strong>
            <span>
              {' '}· {currentFrame.t ? new Date(currentFrame.t).toLocaleTimeString() : 'Checkpoint'}
              {currentFrame.committedSeq ? ` · seq #${currentFrame.committedSeq}` : ''}
            </span>
          </div>
          <div className="replay-session-snapshot">
            <span>Step {currentFrame.session.workflowStep} ({stepNames[(currentFrame.session.workflowStep || 1) - 1]})</span>
            <span>Scroll ({currentFrame.session.canvasScroll.x}, {currentFrame.session.canvasScroll.y})</span>
            <span>Selected: {currentFrame.session.selectedWidgetId ? currentFrame.session.selectedWidgetId.slice(0, 6) : 'none'}</span>
            <span>
              Markers: {markerCounts.offline} offline · {markerCounts.conflict} conflict · {markerCounts.resume} resume
            </span>
          </div>
        </div>
      )}

      <ol className="replay-timeline" aria-label="Replay event timeline">
        {frames.map(frame => {
          const isCurrent = frame.index === clampedIndex
          return (
            <li key={`${frame.index}-${frame.id || frame.kind}`}>
              <button
                type="button"
                className={isCurrent ? 'replay-event current' : 'replay-event'}
                aria-current={isCurrent ? 'true' : undefined}
                onClick={() => {
                  if (!active) onToggleActive(true)
                  onTogglePlay(false)
                  onSelectFrame(frame.index)
                }}
              >
                <span className="replay-event-idx">#{frame.index}</span>
                <span className="replay-event-source">{frame.source}</span>
                <span className="replay-event-label">{frame.label}</span>
                <span className="replay-event-markers">
                  {(frame.markers || []).map(m => (
                    <span key={m} className={`replay-marker marker-${m}`}>{m}</span>
                  ))}
                </span>
                <span className="replay-event-time">
                  {frame.t ? new Date(frame.t).toLocaleTimeString() : 'Base'}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
