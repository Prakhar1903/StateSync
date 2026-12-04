import { randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'

export async function atomicWriteFile(directory, file, data) {
  const temporary = `${file}.tmp-${randomUUID()}`
  try {
    const handle = await open(temporary, 'w')
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
    const folder = await open(directory, 'r')
    try {
      await folder.sync()
    } finally {
      await folder.close()
    }
  } finally {
    await rm(temporary, { force: true })
  }
}
