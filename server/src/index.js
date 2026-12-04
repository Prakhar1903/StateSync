import { fileURLToPath } from 'node:url'
import { createStateSyncServer } from './app.js'

const port = Number(process.env.PORT || 1234)
const directory = process.env.STATESYNC_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url))
const isDemo = process.argv.includes('--demo') || process.env.STATESYNC_DEMO === '1'
const staticDir = isDemo
  ? fileURLToPath(new URL('../../apps/dashboard/dist', import.meta.url))
  : null

const { server } = await createStateSyncServer({ directory, staticDir })
server.listen(port, '0.0.0.0', () => {
  console.log(`StateSync listening on port ${port}`)
  if (isDemo) {
    console.log(`StateSync same-origin demo: http://localhost:${port}/?demo=1`)
  }
})
