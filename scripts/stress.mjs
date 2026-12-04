import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { createDocumentState, createId } from '../packages/statesync-core/src/documentState.js'
import { createEventLog } from '../packages/statesync-core/src/eventLog.js'
import { buildReplayTimeline } from '../packages/statesync-core/src/replay.js'
import { createStateSyncServer } from '../server/src/app.js'

function parseArgs(argv) {
  let seed = 1
  let cycles = 100
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--seed' && argv[i + 1]) seed = Number(argv[++i])
    else if (arg.startsWith('--seed=')) seed = Number(arg.slice('--seed='.length))
    else if (arg === '--cycles' && argv[i + 1]) cycles = Number(argv[++i])
    else if (arg.startsWith('--cycles=')) cycles = Number(arg.slice('--cycles='.length))
  }
  if (!Number.isFinite(seed) || seed < 1) seed = 1
  if (!Number.isFinite(cycles) || cycles < 1) cycles = 100
  return { seed: Math.floor(seed), cycles: Math.floor(cycles) }
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

async function createStressClient({ name, userId, deviceId, baseUrl, wsUrl, token }) {
  const doc = new Y.Doc({ guid: 'dashboard:studio' })
  const logDoc = new Y.Doc({ guid: 'log:studio' })
  const dashReplica = new Y.Doc()
  const logReplica = new Y.Doc()

  const dashProvider = new WebsocketProvider(wsUrl, 'dashboard:studio', dashReplica, {
    connect: false,
    disableBc: true,
    WebSocketPolyfill: WebSocket,
    params: { token, userId, deviceId },
  })
  const logProvider = new WebsocketProvider(wsUrl, 'log:studio', logReplica, {
    connect: false,
    disableBc: true,
    WebSocketPolyfill: WebSocket,
    params: { token, userId, deviceId },
  })

  dashReplica.on('update', update => Y.applyUpdate(doc, update, dashProvider))
  logReplica.on('update', update => Y.applyUpdate(logDoc, update, logProvider))

  const outbox = []
  let activeActionId = null
  let online = true
  let dropNextAck = false
  let droppedAcks = 0
  const ackedActionIds = new Set()
  const reconnectTimings = []

  doc.on('update', (update, _origin, _d, transaction) => {
    if (!transaction.local) return
    outbox.push({ room: 'dashboard:studio', update, actionId: activeActionId })
  })
  logDoc.on('update', (update, _origin, _d, transaction) => {
    if (!transaction.local) return
    outbox.push({ room: 'log:studio', update, actionId: activeActionId })
  })

  const eventLog = createEventLog(() => logDoc, userId, deviceId, () => true, null, () => online)
  const state = createDocumentState(doc, eventLog.logEvent, () => true, deviceId)

  function runWithAction(actionId, fn) {
    activeActionId = actionId
    try {
      return fn()
    } finally {
      activeActionId = null
    }
  }

  async function waitProvidersSynced(timeoutMs = 10000) {
    if (dashProvider.synced && logProvider.synced) return
    const deadline = Date.now() + timeoutMs
    while (!(dashProvider.synced && logProvider.synced)) {
      if (Date.now() > deadline) throw new Error(`${name}: WebSocket sync timeout`)
      await new Promise(r => setTimeout(r, 15))
    }
  }

  async function setOnline(nextOnline) {
    if (online === nextOnline) return
    online = nextOnline
    if (!online) {
      dashProvider.disconnect()
      logProvider.disconnect()
      return
    }
    const t0 = performance.now()
    dashProvider.connect()
    logProvider.connect()
    await waitProvidersSynced()
    await flushOutbox()
    reconnectTimings.push(Math.round((performance.now() - t0) * 10) / 10)
  }

  async function flushOutbox() {
    if (!online || !outbox.length) return
    await waitProvidersSynced()
    for (const room of ['dashboard:studio', 'log:studio']) {
      const batches = outbox.filter(b => b.room === room)
      if (!batches.length) continue
      const actionIds = [...new Set(batches.map(b => b.actionId).filter(Boolean))]
      const merged = Y.mergeUpdates(batches.map(b => b.update))

      const res = await fetch(`${baseUrl}/durable/${room}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'X-StateSync-Action-Ids': JSON.stringify(actionIds),
        },
        body: merged,
      })
      if (res.status !== 204) {
        throw new Error(`${name} durable POST failed (${res.status})`)
      }

      if (dropNextAck && room === 'dashboard:studio') {
        // Server persisted update & receipt, but client simulates losing the 204 ack!
        dropNextAck = false
        droppedAcks += 1
        throw new Error('Simulated dropped 204 acknowledgement')
      }

      for (const b of batches) {
        const idx = outbox.indexOf(b)
        if (idx !== -1) outbox.splice(idx, 1)
      }
      for (const aid of actionIds) {
        if (!outbox.some(b => b.actionId === aid)) {
          ackedActionIds.add(aid)
        }
      }
    }
  }

  return {
    name,
    userId,
    deviceId,
    doc,
    logDoc,
    state,
    outbox,
    ackedActionIds,
    reconnectTimings,
    get online() { return online },
    get droppedAcks() { return droppedAcks },
    scheduleDropAck() { dropNextAck = true },
    runWithAction,
    setOnline,
    flushOutbox,
    async connectInitial() {
      dashProvider.connect()
      logProvider.connect()
      await waitProvidersSynced()
    },
    destroy() {
      dashProvider.destroy()
      logProvider.destroy()
      dashReplica.destroy()
      logReplica.destroy()
      doc.destroy()
      logDoc.destroy()
    },
  }
}

async function runStress({ seed, cycles }) {
  const startedAt = Date.now()
  const rng = mulberry32(seed)
  const dir = mkdtempSync(join(tmpdir(), `statesync-stress-${seed}-`))

  const srv = await createStateSyncServer({ directory: dir })
  await new Promise(resolve => srv.server.listen(0, '127.0.0.1', resolve))
  const { port } = srv.server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  const wsUrl = `ws://127.0.0.1:${port}`

  async function login(userId) {
    const res = await fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    })
    if (!res.ok) throw new Error(`Login failed for ${userId}`)
    return res.json()
  }

  const clients = []
  try {
    const aliceAuth = await login('alice')
    const carolAuth = await login('carol')

    const c0 = await createStressClient({ name: 'alice-dev1', userId: 'alice', deviceId: 'stress-dev-1', baseUrl, wsUrl, token: aliceAuth.token })
    const c1 = await createStressClient({ name: 'alice-dev2', userId: 'alice', deviceId: 'stress-dev-2', baseUrl, wsUrl, token: aliceAuth.token })
    const c2 = await createStressClient({ name: 'carol-dev3', userId: 'carol', deviceId: 'stress-dev-3', baseUrl, wsUrl, token: carolAuth.token })
    clients.push(c0, c1, c2)

    await Promise.all(clients.map(c => c.connectInitial()))

    const ledger = []
    const knownWidgetIds = []

    function issueOp(client, op, targetWidgetId, fn) {
      const actionId = createId()
      const res = client.runWithAction(actionId, fn)
      if (!res) return null
      const entry = {
        seq: ledger.length + 1,
        actionId,
        client: client.name,
        deviceId: client.deviceId,
        op,
        widgetId: targetWidgetId || res.widgetId,
        fields: res.fields || {},
        issuedOffline: !client.online,
      }
      ledger.push(entry)
      return entry
    }

    // Seed dataset + 2 initial widgets online
    issueOp(c0, 'chooseDataset', '__meta__', () => {
      c0.state.chooseDataset('sales')
      return { widgetId: '__meta__', fields: { dataset: 'sales' } }
    })
    for (const type of ['chart', 'kpi']) {
      issueOp(c0, 'addWidget', null, () => {
        const id = c0.state.addWidget(type)
        knownWidgetIds.push(id)
        return { widgetId: id, fields: { type } }
      })
    }
    await c0.flushOutbox()
    await new Promise(r => setTimeout(r, 30))

    const dropAckCycles = new Set([
      Math.max(1, Math.floor(cycles * 0.15)),
      Math.max(2, Math.floor(cycles * 0.45)),
      Math.max(3, Math.floor(cycles * 0.75)),
    ])

    for (let cycle = 1; cycle <= cycles; cycle++) {
      const client = clients[Math.floor(rng() * clients.length)]

      // Cycle offline/online probabilistically
      if (rng() < 0.28) {
        await client.setOnline(!client.online)
      }

      if (dropAckCycles.has(cycle)) {
        if (!client.online) await client.setOnline(true)
        client.scheduleDropAck()
      }

      const activeWidgets = client.state.read().widgets
      const pick = rng()
      let issued = null

      if (pick < 0.24 || activeWidgets.length === 0) {
        const types = ['kpi', 'chart', 'table']
        const type = types[Math.floor(rng() * types.length)]
        issued = issueOp(client, 'addWidget', null, () => {
          const id = client.state.addWidget(type)
          knownWidgetIds.push(id)
          return { widgetId: id, fields: { type } }
        })
      } else if (pick < 0.62) {
        const target = activeWidgets[Math.floor(rng() * activeWidgets.length)]
        const editTitle = rng() < 0.65
        const editFilter = rng() < 0.55
        const fields = {}
        if (editTitle || !editFilter) fields.title = `S${seed}-C${cycle}-${Math.floor(rng() * 1000)}`
        if (editFilter) {
          const candidate = rng() < 0.5 ? 'region = West' : 'month = Jan'
          fields.filter = target.config?.filter === candidate
            ? (candidate === 'region = West' ? 'month = Feb' : 'region = East')
            : candidate
        }
        issued = issueOp(client, 'editWidget', target.id, () => {
          if (!client.state.editWidget(target.id, fields)) return null
          return { widgetId: target.id, fields }
        })
      } else if (pick < 0.86) {
        const target = activeWidgets[Math.floor(rng() * activeWidgets.length)]
        const x = 32 + Math.floor(rng() * 600)
        const y = 32 + Math.floor(rng() * 400)
        issued = issueOp(client, 'moveWidget', target.id, () => {
          if (!client.state.moveWidget(target.id, x, y)) return null
          return { widgetId: target.id, fields: { x, y } }
        })
      } else if (activeWidgets.length > 1) {
        const target = activeWidgets[Math.floor(rng() * activeWidgets.length)]
        issued = issueOp(client, 'deleteWidget', target.id, () => {
          if (!client.state.deleteWidget(target.id)) return null
          return { widgetId: target.id, fields: { deleted: true } }
        })
      }

      if (!issued) {
        const type = 'chart'
        issueOp(client, 'addWidget', null, () => {
          const id = client.state.addWidget(type)
          knownWidgetIds.push(id)
          return { widgetId: id, fields: { type } }
        })
      }

      if (client.online) {
        try {
          await client.flushOutbox()
        } catch {
          // Dropped-ack simulation throws once; retry immediately on next attempt!
          await client.flushOutbox()
        }
      }
    }

    // Reconnect everyone, drain all outboxes, wait for full convergence
    await Promise.all(clients.map(c => c.setOnline(true)))
    for (const c of clients) {
      await c.flushOutbox()
    }

    // Verify all outboxes are empty
    for (const c of clients) {
      if (c.outbox.length !== 0) {
        throw new Error(`${c.name} still has ${c.outbox.length} pending outbox batches`)
      }
    }

    // Allow WebSocket broadcast catch-up to settle
    await new Promise(r => setTimeout(r, 150))

    // Verify server durable receipts for every issued actionId
    const allActionIds = ledger.map(e => e.actionId)
    const receiptsRes = await fetch(
      `${baseUrl}/durable/receipts?actions=${encodeURIComponent(allActionIds.join(','))}`,
      { headers: { Authorization: `Bearer ${aliceAuth.token}` } },
    )
    const aliceReceipts = receiptsRes.ok ? (await receiptsRes.json()).receipts : {}
    const carolReceiptsRes = await fetch(
      `${baseUrl}/durable/receipts?actions=${encodeURIComponent(allActionIds.join(','))}`,
      { headers: { Authorization: `Bearer ${carolAuth.token}` } },
    )
    const carolReceipts = carolReceiptsRes.ok ? (await carolReceiptsRes.json()).receipts : {}
    const mergedReceipts = { ...aliceReceipts, ...carolReceipts }

    // Load a fresh client from the server
    const freshClient = await createStressClient({
      name: 'fresh-verifier',
      userId: 'alice',
      deviceId: 'stress-fresh',
      baseUrl,
      wsUrl,
      token: aliceAuth.token,
    })
    clients.push(freshClient)
    await freshClient.connectInitial()

    const freshDash = freshClient.state.read()
    const converged = clients.slice(0, 3).every(
      c => isDeepStrictEqual(c.state.read(), freshDash),
    )

    // Verify replay timeline last shared frame matches fresh server state
    const logMeta = freshClient.logDoc.getMap('replayMeta')
    const commitMeta = freshClient.logDoc.getMap('commitMeta').toJSON()
    const replayTimeline = buildReplayTimeline({
      checkpoint: logMeta.get('checkpoint') || null,
      sharedEvents: freshClient.logDoc.getArray('events').toJSON(),
      commitMeta,
      sessionEvents: [],
    })
    const replayLast = replayTimeline.frames[replayTimeline.frames.length - 1].dashboard
    const replayMatchesServer = isDeepStrictEqual(replayLast, freshDash)
    if (!replayMatchesServer) {
      const mismatchIndex = replayLast.widgets.findIndex((widget, index) => !isDeepStrictEqual(widget, freshDash.widgets[index]))
      console.error('REPLAY DIFF:', {
        metaEqual: isDeepStrictEqual(replayLast.meta, freshDash.meta),
        replayLen: replayLast.widgets.length,
        freshLen: freshDash.widgets.length,
        firstMismatch: replayLast.widgets[mismatchIndex],
        freshAtMismatch: freshDash.widgets[mismatchIndex],
      })
    }

    // Audit acknowledgements and final effects separately
    let acknowledgedCount = 0
    let unacknowledgedCount = 0
    let effectAppliedCount = 0
    let supersededCount = 0
    let lostEdits = 0

    const finalWidgetMap = new Map(freshDash.widgets.map(w => [w.id, w]))
    const ackedByWidget = new Map()
    for (const entry of ledger) {
      const rec = mergedReceipts[entry.actionId]
      const acked = Boolean(
        rec && rec.rooms?.includes('dashboard:studio') && rec.rooms?.includes('log:studio'),
      )
      entry.acknowledged = acked
      if (acked) {
        acknowledgedCount += 1
        if (!ackedByWidget.has(entry.widgetId)) ackedByWidget.set(entry.widgetId, [])
        ackedByWidget.get(entry.widgetId).push(entry)
      } else {
        unacknowledgedCount += 1
        lostEdits += 1
      }
    }

    for (const entry of ledger) {
      if (!entry.acknowledged) continue
      const peers = ackedByWidget.get(entry.widgetId) || []
      const deletedLater = peers.some(p => p.op === 'deleteWidget' && p.seq > entry.seq)
      const finalWidget = finalWidgetMap.get(entry.widgetId)

      if (entry.op === 'chooseDataset') {
        if (freshDash.meta.dataset === entry.fields.dataset) effectAppliedCount += 1
        else if (peers.some(p => p.op === 'chooseDataset' && p.seq !== entry.seq && p.fields.dataset === freshDash.meta.dataset)) supersededCount += 1
        else lostEdits += 1
      } else if (entry.op === 'addWidget') {
        if (finalWidget) effectAppliedCount += 1
        else if (deletedLater || peers.some(p => p.op === 'deleteWidget')) supersededCount += 1
        else lostEdits += 1
      } else if (entry.op === 'deleteWidget') {
        if (!finalWidget) effectAppliedCount += 1
        else lostEdits += 1
      } else if (entry.op === 'moveWidget') {
        if (finalWidget && finalWidget.x === entry.fields.x && finalWidget.y === entry.fields.y) {
          effectAppliedCount += 1
        } else if (!finalWidget && peers.some(p => p.op === 'deleteWidget')) {
          supersededCount += 1
        } else if (finalWidget && peers.some(p => p.op === 'moveWidget' && p.seq !== entry.seq
          && p.fields.x === finalWidget.x && p.fields.y === finalWidget.y)) {
          supersededCount += 1
        } else {
          lostEdits += 1
        }
      } else if (entry.op === 'editWidget') {
        const fields = Object.keys(entry.fields)
        let allApplied = true
        let allSuperseded = true
        for (const f of fields) {
          const val = f === 'title' ? finalWidget?.title : finalWidget?.config?.[f]
          if (finalWidget && val === entry.fields[f]) {
            continue
          }
          allApplied = false
          const fieldSuperseder = !finalWidget
            ? peers.some(p => p.op === 'deleteWidget')
            : peers.some(p => p.op === 'editWidget' && p.seq !== entry.seq && f in p.fields && p.fields[f] === val)
          if (!fieldSuperseder) {
            allSuperseded = false
          }
        }
        if (allApplied) effectAppliedCount += 1
        else if (allSuperseded) supersededCount += 1
        else lostEdits += 1
      }
    }

    const allReconnects = clients.slice(0, 3).flatMap(c => c.reconnectTimings)
    const droppedAckCount = clients.slice(0, 3).reduce((sum, c) => sum + c.droppedAcks, 0)

    const report = {
      seed,
      cycles,
      runAt: Date.now(),
      durationMs: Date.now() - startedAt,
      clients: 3,
      droppedAckCount,
      issuedCount: ledger.length,
      acknowledgedCount,
      unacknowledgedCount,
      effectAppliedCount,
      supersededCount,
      lostEdits,
      converged,
      replayMatchesServer,
      finalWidgetCount: freshDash.widgets.length,
      reconnectTimingsMs: {
        count: allReconnects.length,
        avg: allReconnects.length
          ? Math.round((allReconnects.reduce((a, b) => a + b, 0) / allReconnects.length) * 10) / 10
          : 0,
        max: allReconnects.length ? Math.max(...allReconnects) : 0,
        samples: allReconnects,
      },
    }

    const reportPath = process.env.STATESYNC_STRESS_REPORT
      || fileURLToPath(new URL('../server/stress-report.json', import.meta.url))
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')

    console.log(JSON.stringify(report, null, 2))

    if (!converged || !replayMatchesServer || unacknowledgedCount > 0 || lostEdits > 0) {
      process.exitCode = 1
    }
  } finally {
    for (const c of clients) c.destroy()
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
  process.exit(process.exitCode || 0)
}

const args = parseArgs(process.argv.slice(2))
await runStress(args)
