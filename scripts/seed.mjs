import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as Y from 'yjs'
import { createAuthStore } from '../server/src/permissions.js'
import { atomicWriteFile } from '../server/src/atomic.js'

export const DEFAULT_DEMO_DIR = fileURLToPath(new URL('../server/demo-data/', import.meta.url))
export const DEFAULT_STRESS_REPORT = fileURLToPath(new URL('../server/stress-report.json', import.meta.url))

function seedWidgets(doc) {
  const meta = doc.getMap('meta')
  const widgets = doc.getArray('widgets')

  const initialWidgets = [
    { id: 'seed-kpi-rev', type: 'kpi', title: 'Quarterly revenue', filter: '', x: 32, y: 32 },
    { id: 'seed-chart-sales', type: 'chart', title: 'Sales trend', filter: '', x: 332, y: 32 },
    { id: 'seed-table-regions', type: 'table', title: 'Top regions', filter: '', x: 632, y: 32 },
  ]

  doc.transact(() => {
    meta.set('name', 'Sales Dashboard')
    meta.set('dataset', 'sales')
    for (const item of initialWidgets) {
      const config = new Y.Map([['filter', item.filter]])
      widgets.push([new Y.Map(Object.entries({
        id: item.id,
        type: item.type,
        title: item.title,
        config,
        x: item.x,
        y: item.y,
      }))])
    }
  })
}

export async function seedDemoData({
  directory = process.env.STATESYNC_DATA_DIR || DEFAULT_DEMO_DIR,
  reset = false,
  stressReportPaths = [
    join(directory, 'stress-report.json'),
    DEFAULT_STRESS_REPORT,
  ].filter(Boolean),
} = {}) {
  mkdirSync(directory, { recursive: true })
  const entries = readdirSync(directory)
  if (entries.length && !statSync(join(directory, 'demo-epoch'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Seed requires an empty directory or a StateSync demo directory with a demo-epoch marker')
  }

  for (const entry of entries) {
    if (/^(dashboard|session|log|private)-[a-z0-9_.-]+\.bin$/i.test(entry)
      || ['receipts.json', 'users.json', 'auth-secret'].includes(entry)) {
      rmSync(join(directory, entry), { force: true })
    }
  }

  if (reset) {
    for (const reportPath of stressReportPaths) {
      rmSync(reportPath, { force: true })
    }
  }

  const auth = await createAuthStore(directory)
  await auth.setRole('alice', 'editor')
  await auth.setRole('bob', 'viewer')
  await auth.setRole('carol', 'admin')

  const seedDoc = new Y.Doc()
  let widgetCount
  try {
    seedWidgets(seedDoc)
    widgetCount = seedDoc.getArray('widgets').length
    // The server captures its starting replay checkpoint after the seed exists.
    await atomicWriteFile(directory, join(directory, 'dashboard-studio.bin'), Y.encodeStateAsUpdate(seedDoc))
  } finally {
    seedDoc.destroy()
  }

  const epoch = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(join(directory, 'demo-epoch'), `${epoch}\n`)

  return {
    directory,
    reset,
    epoch,
    dashboard: {
      name: 'Sales Dashboard',
      dataset: 'sales',
      widgetCount,
    },
    users: auth.listUsers(),
  }
}

const isEntrypoint = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url
if (isEntrypoint) {
  const reset = process.argv.includes('--reset')
  const result = await seedDemoData({ reset })
  console.log(JSON.stringify(result, null, 2))
  process.exit(0)
}
