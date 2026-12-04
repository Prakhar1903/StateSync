import { createId } from './documentState.js'

const publishOrder = ['validate', 'snapshot', 'confirm']

function fnv1a(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function createPublishController({ doc, getDoc, getSession, setSession, logEvent, canEdit }) {
  const resolveDoc = typeof getDoc === 'function' ? getDoc : () => doc
  function readDashboard() {
    const doc = resolveDoc()
    const widgets = doc.getArray('widgets').toJSON()
    const meta = doc.getMap('meta').toJSON()
    return { widgets, meta }
  }

  function getPublishState() {
    const session = getSession()
    const action = session.pendingAction
    if (action && action.type === 'publish') return action
    return null
  }

  function ensurePublishAttempt() {
    const existing = getPublishState()
    if (existing) return existing
    const fresh = {
      id: createId(),
      type: 'publish',
      nextStep: 'validate',
      completed: {},
      startedAt: Date.now(),
    }
    setSession({ pendingAction: fresh, inProgress: true }, { touchActivity: true, startWork: true })
    return fresh
  }

  function runCheckpoint(requestedStep) {
    if (!canEdit()) return { ok: false, error: 'Read-only access' }
    const attempt = ensurePublishAttempt()
    const step = requestedStep || attempt.nextStep
    if (!publishOrder.includes(step)) {
      return { ok: false, error: `Unknown publish step: ${step}` }
    }

    // Never repeat an already-completed checkpoint for this publish attempt.
    if (attempt.completed?.[step]) {
      return { ok: true, skipped: true, step, attempt }
    }
    if (attempt.nextStep !== step) {
      return { ok: false, error: `Expected step ${attempt.nextStep}, got ${step}`, attempt }
    }

    if (step === 'confirm') {
      const snapshot = attempt.completed?.snapshot
      if (!snapshot?.snapshotId) {
        return { ok: false, error: 'No completed snapshot to publish.', attempt }
      }
      const { snapshotId, dataset, widgetCount, filterCount } = snapshot
      const confirmedAt = Date.now()
      const lastPublished = { id: attempt.id, snapshotId, confirmedAt, dataset, widgetCount, filterCount }
      logEvent('publishConfirm', { publishId: attempt.id, snapshotId, dataset, widgetCount })
      setSession({ pendingAction: null, inProgress: false, lastPublished }, { touchActivity: true })
      return {
        ok: true,
        step: 'confirm',
        lastPublished,
        attempt: {
          ...attempt,
          nextStep: null,
          completed: {
            ...attempt.completed,
            confirm: { at: confirmedAt, confirmed: true, snapshotId },
          },
        },
      }
    }

    const dashboard = readDashboard()
    const dataset = dashboard.meta.dataset || null
    const widgetCount = dashboard.widgets.length
    const filterCount = dashboard.widgets.filter(w => Boolean(w.config?.filter)).length

    if (step === 'validate') {
      const errors = []
      if (!dataset) errors.push('Select a dataset before publishing.')
      if (widgetCount === 0) errors.push('Add at least one widget before publishing.')
      if (dashboard.widgets.some(w => !String(w.title || '').trim())) {
        errors.push('Every widget must have a non-empty title.')
      }
      if (errors.length) {
        return { ok: false, error: errors.join(' '), attempt }
      }
      const next = {
        ...attempt,
        nextStep: 'snapshot',
        completed: {
          ...attempt.completed,
          validate: {
            at: Date.now(),
            valid: true,
            dataset,
            widgetCount,
            filterCount,
          },
        },
      }
      setSession({ pendingAction: next, inProgress: true }, { touchActivity: true, startWork: true })
      logEvent('publishValidate', { publishId: attempt.id, dataset, widgetCount })
      return { ok: true, step: 'validate', attempt: next }
    }

    const serialized = JSON.stringify(dashboard)
    const snapshotId = `snap-${fnv1a(serialized)}-${attempt.id.slice(0, 6)}`
    const next = {
      ...attempt,
      nextStep: 'confirm',
      completed: {
        ...attempt.completed,
        snapshot: {
          at: Date.now(),
          snapshotId,
          dataset,
          widgetCount,
          filterCount,
        },
      },
    }
    setSession({ pendingAction: next, inProgress: true }, { touchActivity: true, startWork: true })
    logEvent('publishSnapshot', { publishId: attempt.id, snapshotId, dataset, widgetCount })
    return { ok: true, step: 'snapshot', attempt: next }
  }

  return {
    getPublishState,
    runPublishCheckpoint: runCheckpoint,
    resetPublish() {
      setSession({ pendingAction: null }, { touchActivity: true })
    },
  }
}
