const EXCLUDED_INPUT_TYPES = new Set(['password', 'file', 'hidden'])

/**
 * Determines whether a DOM form control is eligible for StateSync session capture.
 * Passwords, file inputs, hidden inputs, explicitly ignored controls, and any
 * credit-card / payment autocomplete field (`cc-*`) or password autocomplete token
 * are unconditionally excluded and cannot be overridden by `options.fields`.
 */
export function isTrackableInput(element, options = {}) {
  if (!element || typeof element !== 'object') return false
  const tag = String(element.tagName || '').toUpperCase()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false

  if (tag === 'INPUT') {
    const type = String(element.getAttribute?.('type') ?? element.type ?? 'text').trim().toLowerCase()
    if (EXCLUDED_INPUT_TYPES.has(type)) return false
  }

  if (element.hasAttribute?.('data-statesync-ignore') || element.dataset?.statesyncIgnore !== undefined) {
    return false
  }

  const autocompleteRaw = String(element.getAttribute?.('autocomplete') ?? element.autocomplete ?? '')
  const tokens = autocompleteRaw.toLowerCase().split(/\s+/).filter(Boolean)
  for (const token of tokens) {
    if (token.startsWith('cc-') || token === 'current-password' || token === 'new-password') {
      return false
    }
  }

  const fieldName = getElementFieldKey(element)
  if (!fieldName) return false

  if (Array.isArray(options.fields)) {
    return options.fields.includes(fieldName)
  }

  const optInAttr = element.getAttribute?.('data-statesync-track')
  return optInAttr !== null && optInAttr !== undefined && optInAttr !== 'false'
}

export function getElementFieldKey(element) {
  if (!element) return ''
  const custom = element.getAttribute?.('data-statesync-track')
  if (custom && custom !== 'true' && custom !== '') return custom
  return element.getAttribute?.('name') || element.name || element.id || ''
}

function readElementValue(element) {
  const tag = String(element.tagName || '').toUpperCase()
  const type = tag === 'INPUT' ? String(element.type || 'text').toLowerCase() : ''
  if (type === 'checkbox') return Boolean(element.checked)
  return element.value ?? ''
}

function writeElementValue(element, value) {
  const tag = String(element.tagName || '').toUpperCase()
  const type = tag === 'INPUT' ? String(element.type || 'text').toLowerCase() : ''
  if (type === 'checkbox') {
    const next = Boolean(value)
    if (element.checked !== next) element.checked = next
    return
  }
  const next = value === undefined || value === null ? '' : String(value)
  if (element.value !== next) element.value = next
}

function resolveElement(target, rootDoc = globalThis.document) {
  if (!target) return null
  if (typeof target !== 'string') return target
  return rootDoc?.querySelector?.(target) || null
}

/**
 * Manages app-level `track`, `trackScroll`, `trackInputs`, and `onResume`
 * bindings with a restore guard that suppresses spurious edit/history writes.
 */
export function createDomTrackers({ sessionApi }) {
  const trackedRegistry = new Map()
  const inputSubscriptions = new Set()
  const scrollSubscriptions = new Set()
  const resumeSubscribers = new Set()
  let restoringDepth = 0
  let suppressScrollUntil = 0

  function isRestoring() {
    return restoringDepth > 0
  }

  function runWithoutRecording(fn) {
    restoringDepth += 1
    try {
      return fn()
    } finally {
      restoringDepth -= 1
    }
  }

  function getTrackedValue(name) {
    const session = sessionApi.getSession()
    if (name === 'workflowStep' || name === 'selectedWidgetId' || name === 'canvasScroll') {
      return session[name]
    }
    return session.tracked?.[name]
  }

  function writeTrackedValue(name, nextValue) {
    if (isRestoring()) return false
    if (name === 'workflowStep' || name === 'selectedWidgetId' || name === 'canvasScroll') {
      const prev = sessionApi.getSession()[name]
      if (JSON.stringify(prev) === JSON.stringify(nextValue)) return false
      sessionApi.setSession({ [name]: nextValue }, { touchActivity: true, startWork: name !== 'canvasScroll' })
      return true
    }
    return sessionApi.setTrackedValue(name, nextValue, { touchActivity: true, startWork: true })
  }

  function capture(name = null) {
    if (isRestoring()) return
    if (name) {
      const entry = trackedRegistry.get(name)
      if (!entry?.get) return
      writeTrackedValue(name, entry.get())
      return
    }
    for (const [entryName, entry] of trackedRegistry.entries()) {
      if (entry?.get) writeTrackedValue(entryName, entry.get())
    }
  }

  function track(name, handlers = {}) {
    if (!name || typeof name !== 'string') throw new Error('track(name, handlers) requires a string name')
    const prevEntry = trackedRegistry.get(name)
    prevEntry?.unsubExternal?.()

    let unsubExternal = null
    if (typeof handlers.subscribe === 'function') {
      unsubExternal = handlers.subscribe(() => {
        if (!isRestoring() && typeof handlers.get === 'function') {
          writeTrackedValue(name, handlers.get())
        }
      })
    }

    trackedRegistry.set(name, {
      get: handlers.get || null,
      set: handlers.set || null,
      unsubExternal,
    })

    return {
      capture: value => {
        if (isRestoring()) return false
        const next = value !== undefined ? value : handlers.get?.()
        return writeTrackedValue(name, next)
      },
      restore: () => {
        const stored = getTrackedValue(name)
        if (stored !== undefined && handlers.set) {
          runWithoutRecording(() => handlers.set(stored))
        }
      },
      unregister: () => {
        unsubExternal?.()
        trackedRegistry.delete(name)
      },
    }
  }

  function trackScroll(selectorOrElement, { doc = globalThis.document, debounceMs = 150 } = {}) {
    let targetEl = null
    let timer = null

    const onScroll = () => {
      if (isRestoring() || Date.now() < suppressScrollUntil || !targetEl) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (isRestoring() || Date.now() < suppressScrollUntil || !targetEl) return
        sessionApi.setSession(
          { canvasScroll: { x: targetEl.scrollLeft, y: targetEl.scrollTop } },
          { touchActivity: true },
        )
      }, debounceMs)
    }

    function attach() {
      if (targetEl) return targetEl
      targetEl = resolveElement(selectorOrElement, doc)
      targetEl?.addEventListener?.('scroll', onScroll, { passive: true })
      return targetEl
    }

    attach()

    const handle = {
      restore(coords) {
        const el = attach()
        if (!el || !coords) return
        suppressScrollUntil = Date.now() + 120
        runWithoutRecording(() => {
          el.scrollLeft = coords.x ?? 0
          el.scrollTop = coords.y ?? 0
        })
      },
      destroy() {
        clearTimeout(timer)
        targetEl?.removeEventListener?.('scroll', onScroll)
        scrollSubscriptions.delete(handle)
      },
    }
    scrollSubscriptions.add(handle)
    return () => handle.destroy()
  }

  function trackInputs(formOrSelector, options = {}) {
    const doc = options.doc || globalThis.document
    const key = options.key || 'inputs'
    const debounceMs = options.debounceMs ?? 120
    let formEl = resolveElement(formOrSelector, doc)
    let timer = null

    function collectValues() {
      const container = formEl || resolveElement(formOrSelector, doc)
      if (!container) return {}
      const elements = container.querySelectorAll
        ? [...container.querySelectorAll('input, textarea, select')]
        : (Array.isArray(container.elements) ? container.elements : [])
      const snapshot = {}
      for (const el of elements) {
        if (!isTrackableInput(el, options)) continue
        const fieldKey = getElementFieldKey(el)
        snapshot[fieldKey] = readElementValue(el)
      }
      return snapshot
    }

    function flushInputs() {
      if (isRestoring()) return
      const values = collectValues()
      writeTrackedValue(key, values)
    }

    const onInputEvent = event => {
      if (isRestoring()) return
      const el = event?.target
      if (el && !isTrackableInput(el, options)) return
      clearTimeout(timer)
      if (debounceMs <= 0) flushInputs()
      else timer = setTimeout(flushInputs, debounceMs)
    }

    if (formEl?.addEventListener) {
      formEl.addEventListener('input', onInputEvent)
      formEl.addEventListener('change', onInputEvent)
    }

    const entry = {
      key,
      restore(trackedState) {
        const values = trackedState?.[key]
        if (!values || typeof values !== 'object') return
        const container = formEl || resolveElement(formOrSelector, doc)
        runWithoutRecording(() => {
          if (container?.querySelectorAll) {
            for (const el of container.querySelectorAll('input, textarea, select')) {
              if (!isTrackableInput(el, options)) continue
              const fieldKey = getElementFieldKey(el)
              if (Object.hasOwn(values, fieldKey)) {
                writeElementValue(el, values[fieldKey])
              }
            }
          }
          options.onRestore?.(structuredClone(values))
        })
      },
      destroy() {
        clearTimeout(timer)
        formEl?.removeEventListener?.('input', onInputEvent)
        formEl?.removeEventListener?.('change', onInputEvent)
        inputSubscriptions.delete(entry)
      },
    }
    inputSubscriptions.add(entry)
    return () => entry.destroy()
  }

  function applyResume(snapshot) {
    if (!snapshot) return
    const session = sessionApi.getSession()
    const tracked = session.tracked || snapshot.tracked || {}
    runWithoutRecording(() => {
      for (const [name, entry] of trackedRegistry.entries()) {
        if (!entry.set) continue
        const value = (name === 'workflowStep' || name === 'selectedWidgetId' || name === 'canvasScroll')
          ? snapshot[name]
          : tracked[name]
        if (value !== undefined) entry.set(value)
      }
      for (const scrollHandle of scrollSubscriptions) {
        scrollHandle.restore(snapshot.canvasScroll)
      }
      for (const inputEntry of inputSubscriptions) {
        inputEntry.restore(tracked)
      }
      for (const cb of resumeSubscribers) {
        cb({ ...snapshot, tracked })
      }
    })
  }

  function onResume(callback) {
    resumeSubscribers.add(callback)
    return () => resumeSubscribers.delete(callback)
  }

  function destroy() {
    for (const entry of trackedRegistry.values()) entry.unsubExternal?.()
    trackedRegistry.clear()
    for (const handle of [...scrollSubscriptions]) handle.destroy()
    for (const entry of [...inputSubscriptions]) entry.destroy()
    resumeSubscribers.clear()
  }

  return {
    track,
    trackScroll,
    trackInputs,
    capture,
    onResume,
    applyResume,
    isRestoring,
    runWithoutRecording,
    destroy,
  }
}
