import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { chromium } from 'playwright'

const directory = await mkdtemp(join(tmpdir(), 'statesync-demo-browser-'))
const origin = 'http://127.0.0.1:44174'
const env = { ...process.env, STATESYNC_DATA_DIR: directory, PORT: '44174' }
const framesDir = process.env.STATESYNC_DEMO_FRAMES
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const synced = page => page.getByText('Online · Synced', { exact: true }).waitFor({ timeout: 10000 })
let server
let browser

async function startServer() {
  server = spawn(process.execPath, ['server/src/index.js', '--demo'], { env, stdio: 'inherit' })
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error('Demo server exited during startup')
    if (await fetch(origin + '/health').then(response => response.ok, () => false)) return
    await setTimeout(100)
  }
  throw new Error('Demo server did not start')
}

async function stopServer() {
  if (server && server.exitCode === null) {
    const closed = once(server, 'exit')
    server.kill()
    await closed
  }
}

async function open(context, path) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto(origin + path)
  await synced(page)
  return page
}

async function frame(page, name, index) {
  if (framesDir) await page.screenshot({ path: join(framesDir, `${name}-${index}.png`) })
}

try {
  if (framesDir) await mkdir(framesDir, { recursive: true })
  execFileSync('npm', ['run', 'seed'], { env, stdio: 'inherit' })
  await startServer()
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
  const desktop = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 900 } })
  const receiver = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 900 } })
  const dashboard = await open(desktop, '/?demo=1')
  await dashboard.getByRole('heading', { name: 'Sales Dashboard', exact: true }).waitFor()
  await button(dashboard, 'Open Replay').click()
  await dashboard.getByText('3 widgets', { exact: true }).waitFor()
  await frame(dashboard, 'replay', 1)
  await button(dashboard, 'Close Replay').click()
  await button(dashboard, /Add widgets/).last().click()
  await button(dashboard, /Add chart/).click()
  await synced(dashboard)
  await button(dashboard, 'Open Replay').click()
  await dashboard.getByText('4 widgets', { exact: true }).waitFor()
  await frame(dashboard, 'replay', 2)
  await button(dashboard, 'Close Replay').click()

  await dashboard.getByRole('navigation', { name: 'Builder steps' }).getByRole('button', { name: /Configure/ }).click()
  await dashboard.getByLabel('Title', { exact: true }).fill('Draft over QR handoff')
  await dashboard.getByRole('tab', { name: 'QR Handoff' }).click()
  const handoff = dashboard.getByRole('region', { name: 'Device handoff' })
  await button(handoff, 'Continue on another device').click()
  await handoff.getByText('Ready to scan', { exact: true }).waitFor()
  const destination = await handoff.getByLabel('Handoff URL').inputValue()
  const handoffTarget = await receiver.newPage()
  await handoffTarget.goto(destination)
  await button(handoffTarget, 'Resume').click({ timeout: 10000 })
  assert.equal(await handoffTarget.getByLabel('Title', { exact: true }).inputValue(), 'Draft over QR handoff')
  assert.equal(new URL(handoffTarget.url()).searchParams.has('handoff'), false)
  await handoffTarget.close()

  await dashboard.getByRole('link', { name: 'Loan Application', exact: true }).click()
  const source = dashboard
  await synced(source)
  await button(source, /Employment/).click()
  await source.getByLabel('Employer name', { exact: true }).fill('Northstar draft')
  await synced(source)
  await frame(source, 'resume', 1)
  const target = await open(receiver, '/loan/?demo=1')
  await frame(target, 'resume', 2)
  await button(target, 'Resume').click()
  assert.equal(await target.getByLabel('Employer name', { exact: true }).inputValue(), 'Northstar draft')
  await frame(target, 'resume', 3)

  for (const [page, value] of [[source, 'Northstar Desktop'], [target, 'Northstar Second Profile']]) {
    await button(page, 'Go Offline').click()
    await page.getByText('Offline · Syncing', { exact: true }).waitFor()
    await page.getByLabel('Employer name', { exact: true }).fill(value)
    await button(page, 'Save step fields').click()
    await button(page, /[1-9] pending/).waitFor()
  }
  for (const page of [source, target]) await button(page, /Go Online/).click()
  for (const page of [source, target]) await page.getByRole('region', { name: 'Field conflicts' }).waitFor()
  await frame(source, 'conflict', 1)
  await button(source, 'Use this device').click()
  for (const page of [source, target]) {
    await synced(page)
    assert.equal(await page.getByLabel('Employer name', { exact: true }).inputValue(), 'Northstar Desktop')
  }
  await frame(target, 'conflict', 2)

  await Promise.all([source.close(), target.close()])
  await stopServer()
  execFileSync('npm', ['run', 'demo:reset'], { env, stdio: 'inherit' })
  await startServer()
  const cleanDashboard = await open(desktop, '/?demo=1')
  await cleanDashboard.getByText('3 widgets', { exact: true }).waitFor()
  assert.equal(await button(cleanDashboard, 'Resume').count(), 0)
  const cleanLoan = await open(desktop, '/loan/?demo=1')
  assert.equal(await button(cleanLoan, 'Resume').count(), 0)
  await button(cleanLoan, /Employment/).click()
  assert.equal(await cleanLoan.getByLabel('Employer name', { exact: true }).inputValue(), '')
  await cleanLoan.getByLabel('Employer name', { exact: true }).fill('New draft after reset')
  await synced(cleanLoan)
  const freshLoan = await open(await browser.newContext({ serviceWorkers: 'block' }), '/loan/')
  await button(freshLoan, 'Resume').click()
  assert.equal(await freshLoan.getByLabel('Employer name', { exact: true }).inputValue(), 'New draft after reset')
  console.log('Passed seeded Replay, cross-profile resume and conflict, app switch, and same-profile reset')
} finally {
  await browser?.close()
  await stopServer()
  await rm(directory, { recursive: true, force: true })
}
