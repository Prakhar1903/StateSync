import { fileURLToPath } from 'node:url'
import { createStateSyncServer } from './app.js'

const port = Number(process.env.PORT || 1234)
const isDemo = process.argv.includes('--demo') || process.env.STATESYNC_DEMO === '1'
const defaultDataDir = isDemo || process.argv.includes('--demo-data')
  ? new URL('../demo-data/', import.meta.url)
  : new URL('../data/', import.meta.url)
const directory = process.env.STATESYNC_DATA_DIR || fileURLToPath(defaultDataDir)
const staticDir = isDemo
  ? fileURLToPath(new URL('../../apps/dashboard/dist', import.meta.url))
  : null
const loanStaticDir = isDemo
  ? fileURLToPath(new URL('../../apps/application-form/dist', import.meta.url))
  : null

const { server } = await createStateSyncServer({ directory, staticDir, loanStaticDir })
server.listen(port, '0.0.0.0', () => {
  console.log(`StateSync listening on port ${port}`)
  if (isDemo) {
    console.log(`StateSync Dashboard demo: http://localhost:${port}/?demo=1`)
    console.log(`StateSync Loan Form demo: http://localhost:${port}/loan/?demo=1`)
  }
})
