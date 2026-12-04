import { fileURLToPath } from 'node:url'
import { createStateSyncServer } from './app.js'

const port = Number(process.env.PORT || 1234)
const directory = process.env.STATESYNC_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url))

const { server } = await createStateSyncServer({ directory })
server.listen(port, '0.0.0.0', () => console.log(`StateSync listening on port ${port}`))
