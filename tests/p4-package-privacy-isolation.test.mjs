import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import * as Y from 'yjs'

import {
  buildReplayTimeline,
  createConflictController,
  createEmptyDashboardState,
  createFieldState,
  detectConflicts,
  isTrackableInput,
} from 'statesync'
import { createDomTrackers } from '../packages/statesync-core/src/domTrackers.js'
import { createSessionState } from '../packages/statesync-core/src/sessionState.js'
import { createStateSyncServer } from '../server/src/app.js'
import { seedDemoData } from '../scripts/seed.mjs'

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url))

function listJsFiles(dir, ignoreSubdir = null) {
  const results = []
  for (const entry of readdirSync(dir)) {
    if (ignoreSubdir && entry === ignoreSubdir) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) results.push(...listJsFiles(full))
    else if (entry.endsWith('.js') || entry.endsWith('.mjs')) results.push(full)
  }
  return results
}

function makeMockInput({ tagName = 'INPUT', type = 'text', name = '', id = '', value = '', checked = false, autocomplete = '', attrs = {} } = {}) {
  const attrMap = new Map(Object.entries(attrs))
  if (type) attrMap.set('type', type)
  if (name) attrMap.set('name', name)
  if (autocomplete) attrMap.set('autocomplete', autocomplete)
  return {
    tagName,
    type,
    name,
    id,
    value,
    checked,
    autocomplete,
    dataset: {},
    getAttribute(k) {
      return attrMap.has(k) ? attrMap.get(k) : null
    },
    hasAttribute(k) {
      return attrMap.has(k)
    },
  }
}

test('Package boundary: core has zero React imports and packed tarball imports cleanly without React installed', () => {
  const coreSrc = join(ROOT_DIR, 'packages/statesync-core/src')
  const coreFiles = listJsFiles(coreSrc, 'react')
  for (const file of coreFiles) {
    const content = readFileSync(file, 'utf8')
    assert.equal(/\bfrom\s+['"]react/.test(content), false, `Unexpected React import in ${file}`)
  }

  const work = mkdtempSync(join(tmpdir(), 'statesync-pack-'))
  try {
    const tgzName = execFileSync('npm', ['pack', join(ROOT_DIR, 'packages/statesync-core'), '--pack-destination', work], {
      encoding: 'utf8',
    }).trim().split('\n').pop()
    const consumerDir = join(work, 'consumer')
    mkdirSync(join(consumerDir, 'node_modules/statesync'), { recursive: true })
    execFileSync('tar', ['-xzf', join(work, tgzName), '-C', join(consumerDir, 'node_modules/statesync'), '--strip-components=1'])
    execFileSync('ln', ['-s', join(ROOT_DIR, 'node_modules/yjs'), join(consumerDir, 'node_modules/yjs')])
    execFileSync('ln', ['-s', join(ROOT_DIR, 'node_modules/lib0'), join(consumerDir, 'node_modules/lib0')])
    execFileSync('ln', ['-s', join(ROOT_DIR, 'node_modules/y-indexeddb'), join(consumerDir, 'node_modules/y-indexeddb')])
    execFileSync('ln', ['-s', join(ROOT_DIR, 'node_modules/y-websocket'), join(consumerDir, 'node_modules/y-websocket')])

    writeFileSync(
      join(consumerDir, 'check.mjs'),
      "import { createStateSync, isTrackableInput, detectConflicts } from 'statesync'\nif (typeof createStateSync !== 'function' || typeof isTrackableInput !== 'function' || typeof detectConflicts !== 'function') process.exit(1)\n",
    )
    execFileSync('node', [join(consumerDir, 'check.mjs')], { cwd: consumerDir })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('React entry point exports all required hooks and UI components', async () => {
  const reactEntry = await import('statesync/react')
  for (const name of [
    'StateSyncProvider',
    'useStateSync',
    'useSessionField',
    'useNetworkStatus',
    'useConflicts',
    'useFields',
    'ResumeBanner',
    'StatusBar',
    'ConflictPanel',
  ]) {
    assert.equal(typeof reactEntry[name], 'function', `Expected export ${name} from statesync/react`)
  }
})

test('trackInputs requires opt-in and unconditionally excludes password, file, hidden, and payment autocomplete fields', () => {
  const plainText = makeMockInput({ name: 'plain', value: 'hello' })
  const optedText = makeMockInput({ name: 'fullName', value: 'Alice', attrs: { 'data-statesync-track': '' } })
  const passwordInput = makeMockInput({ type: 'password', name: 'pass', value: 's3cr3t', attrs: { 'data-statesync-track': '' } })
  const fileInput = makeMockInput({ type: 'file', name: 'idScan', value: 'fakepath', attrs: { 'data-statesync-track': '' } })
  const hiddenInput = makeMockInput({ type: 'hidden', name: 'csrf', value: 'tok', attrs: { 'data-statesync-track': '' } })
  const ccBilling = makeMockInput({ name: 'cardNum', value: '4111', autocomplete: 'billing cc-number', attrs: { 'data-statesync-track': '' } })
  const ccExp = makeMockInput({ name: 'cardExp', value: '12/29', autocomplete: 'cc-exp', attrs: { 'data-statesync-track': '' } })
  const ignored = makeMockInput({ name: 'ssn', value: '999', attrs: { 'data-statesync-track': '', 'data-statesync-ignore': '' } })

  assert.equal(isTrackableInput(plainText), false)
  assert.equal(isTrackableInput(optedText), true)
  assert.equal(isTrackableInput(passwordInput, { fields: ['pass'] }), false)
  assert.equal(isTrackableInput(fileInput, { fields: ['idScan'] }), false)
  assert.equal(isTrackableInput(hiddenInput, { fields: ['csrf'] }), false)
  assert.equal(isTrackableInput(ccBilling, { fields: ['cardNum'] }), false)
  assert.equal(isTrackableInput(ccExp, { fields: ['cardExp'] }), false)
  assert.equal(isTrackableInput(ignored, { fields: ['ssn'] }), false)

  const listeners = new Map()
  const mockForm = {
    querySelectorAll: () => [optedText, passwordInput, ccBilling, plainText],
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: type => listeners.delete(type),
  }

  const sessionDoc = new Y.Doc()
  const sessionApi = createSessionState(sessionDoc, 'loan-app', 'dev-1', () => true)
  const trackers = createDomTrackers({ sessionApi })
  const unsub = trackers.trackInputs(mockForm, { key: 'loanInputs', debounceMs: 0 })

  listeners.get('input')?.({ target: passwordInput })
  listeners.get('input')?.({ target: ccBilling })
  listeners.get('input')?.({ target: plainText })
  listeners.get('input')?.({ target: optedText })

  const stored = sessionApi.getSession()
  assert.deepEqual(stored.tracked.loanInputs, { fullName: 'Alice' })
  assert.equal(JSON.stringify(stored).includes('s3cr3t'), false)
  assert.equal(JSON.stringify(stored).includes('4111'), false)
  assert.equal(JSON.stringify(sessionApi.getSessionHistory()).includes('s3cr3t'), false)
  unsub()
  trackers.destroy()
  sessionDoc.destroy()
})

test('Controlled restore via track/onResume does not emit spurious edit or navigation events', () => {
  const sessionDoc = new Y.Doc()
  const sharedDoc = new Y.Doc()
  const loggedEvents = []
  const sessionApi = createSessionState(sessionDoc, 'loan-app', 'dev-2', () => true)
  const fieldsApi = createFieldState(sharedDoc, (op, payload) => loggedEvents.push({ op, payload }), { deviceId: 'dev-2' })
  const trackers = createDomTrackers({ sessionApi })

  let reactState = { fullName: 'Alice' }
  const handle = trackers.track('loanDraft', {
    get: () => reactState,
    set: restored => {
      reactState = restored
      // Simulated React onChange/effect re-entrant capture during restore
      handle.capture(restored)
      fieldsApi.editField('loan', 'fullName', restored.fullName)
    },
  })

  fieldsApi.editField('loan', 'fullName', 'Alice')
  const countBeforeRestore = loggedEvents.length
  const historyBefore = sessionApi.getSessionHistory().length

  trackers.applyResume({
    workflowStep: 2,
    selectedWidgetId: null,
    canvasScroll: { x: 0, y: 0 },
    tracked: { loanDraft: { fullName: 'Alice' } },
  })

  assert.equal(loggedEvents.length, countBeforeRestore)
  assert.equal(sessionApi.getSessionHistory().length, historyBefore)
  trackers.destroy()
  sessionDoc.destroy()
  sharedDoc.destroy()
})

test('editField concurrent updates surface conflict, resolveConflict applies choice, and replay matches', () => {
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  docA.clientID = 10
  docB.clientID = 20

  const events = []
  const log = (op, payload) => {
    events.push({ schemaVersion: 3, id: `ev-${events.length + 1}`, op, payload, t: Date.now() })
  }

  const fieldsA = createFieldState(docA, log, { deviceId: 'dev-a' })
  const fieldsB = createFieldState(docB, log, { deviceId: 'dev-b' })

  fieldsA.editField('loan', 'amount', '25000', { label: 'Loan Application' })
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))

  fieldsA.editField('loan', 'amount', '40000', { label: 'Loan Application' })
  fieldsB.editField('loan', 'amount', '60000', { label: 'Loan Application' })

  Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB))
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))

  const conflicts = detectConflicts(docA, 'dev-a')
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].targetId, 'loan')
  assert.equal(conflicts[0].field, 'amount')
  assert.equal(conflicts[0].mine.value, '40000')
  assert.equal(conflicts[0].theirs.value, '60000')

  const ctrl = createConflictController({
    getDoc: () => docA,
    deviceId: 'dev-a',
    logEvent: log,
    canEdit: () => true,
  })
  assert.equal(ctrl.resolveConflict(conflicts[0].conflictId, 'mine'), true)
  assert.equal(docA.getMap('fields').get('loan:amount'), '40000')
  assert.equal(ctrl.getConflicts().length, 0)

  const timeline = buildReplayTimeline({
    checkpoint: { cursorIndex: 0, checkpointState: createEmptyDashboardState() },
    sharedEvents: events,
    commitMeta: Object.fromEntries(events.map((e, i) => [e.id, { seq: i + 1 }])),
  })
  assert.equal(timeline.frames.at(-1).dashboard.fields['loan:amount'], '40000')

  ctrl.destroyConflicts()
  docA.destroy()
  docB.destroy()
})

test('Owner-only private scope isolates loan-app documents and sessions between accounts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-private-scope-'))
  const srv = await createStateSyncServer({ directory: dir })
  await new Promise(resolve => srv.server.listen(0, '127.0.0.1', resolve))
  const { port } = srv.server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const login = async userId => {
      const r = await fetch(`${baseUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      })
      return r.json()
    }
    const alice = await login('alice')
    const bob = await login('bob')

    const doc = new Y.Doc()
    doc.getMap('fields').set('loan:fullName', 'Alice Private')
    const bytes = Y.encodeStateAsUpdate(doc)

    const aliceWrite = await fetch(`${baseUrl}/durable/private:loan-app.alice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice.token}` },
      body: bytes,
    })
    assert.equal(aliceWrite.status, 204)

    const bobWriteAlicePrivate = await fetch(`${baseUrl}/durable/private:loan-app.alice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bob.token}` },
      body: bytes,
    })
    assert.equal(bobWriteAlicePrivate.status, 403)

    const bobWsStatus = await new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/private:loan-app.alice?token=${bob.token}`)
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode))
      ws.on('open', () => {
        ws.close()
        resolve(101)
      })
    })
    assert.equal(bobWsStatus, 403)

    const aliceWsStatus = await new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/private:loan-app.alice?token=${alice.token}`)
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode))
      ws.on('open', () => {
        ws.close()
        resolve(101)
      })
    })
    assert.equal(aliceWsStatus, 101)
    doc.destroy()
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('seedDemoData creates users, Sales Dashboard with 3 widgets, clears stale stress reports, and rotates epoch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-seed-test-'))
  const reportFile = join(dir, 'stress-report.json')
  try {
    await seedDemoData({ directory: dir })
    writeFileSync(reportFile, '{"stale":true}\n')
    const first = await seedDemoData({
      directory: dir,
      reset: true,
      stressReportPaths: [reportFile],
    })
    assert.equal(first.dashboard.name, 'Sales Dashboard')
    assert.equal(first.dashboard.widgetCount, 3)
    assert.deepEqual(
      first.users.map(u => [u.userId, u.role]),
      [['alice', 'editor'], ['bob', 'viewer'], ['carol', 'admin']],
    )
    assert.throws(() => statSync(reportFile), { code: 'ENOENT' })

    const second = await seedDemoData({ directory: dir, reset: false })
    assert.notEqual(second.epoch, first.epoch)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('seed refuses a non-demo directory and preserves its files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'statesync-seed-guard-'))
  try {
    const existing = join(dir, 'existing.txt')
    writeFileSync(existing, 'keep this')
    await assert.rejects(seedDemoData({ directory: dir }), /empty directory or a StateSync demo directory/)
    assert.ok(statSync(existing).isFile())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
