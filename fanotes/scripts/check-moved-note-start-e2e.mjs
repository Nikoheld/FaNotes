// The real desktop app (Electron under Xvfb, temp profile, synthetic vault): a note that is moved or renamed is
// never listed at its old place after the app is killed right away, and an entry of the stored start list whose PDF is gone
// (moved while the app was closed) is no note one can write into: it disappears and leaves no empty note behind.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && node scripts/check-moved-note-start-e2e.mjs
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, quit, sleep, stop, until } from './lib/desktop-flow.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const profile = createProfile('moved-', { experimentalFanoteFormat: true, shapeSnapSensitivity: 0 })
const inVault = (name) => path.join(profile.vault, name)
for (const folder of ['Fach', 'Mathe']) fs.mkdirSync(inVault(folder), { recursive: true })
fs.writeFileSync(inVault('Start.md'), '# Start\n')
fs.writeFileSync(inVault('Mathe/Leer.md'), '# Leer\n')
const names = ['Skript', 'Blatt', 'Fremd']
for (const name of names) fs.writeFileSync(inVault(`Fach/${name}.pdf`), makePdf(['[0 0 595 842]'], name))
profile.answerDialogs({ message: [0] })

const cacheDirectory = path.join(profile.userData, 'tree-cache-v1')
/** The paths of the stored start list, or null when none is stored. */
const stored = () => {
  let files = []
  try { files = fs.readdirSync(cacheDirectory).filter((name) => /^[0-9a-f]{64}\.json$/u.test(name)) } catch { return null }
  if (!files.length) return null
  const paths = []
  const walk = (entries) => { for (const entry of entries) { paths.push(entry.relativePath); walk(entry.children ?? []) } }
  try { walk(JSON.parse(fs.readFileSync(path.join(cacheDirectory, files[0]), 'utf8')).entries) } catch { return null }
  return paths
}
const files = () => fs.readdirSync(inVault('Fach')).sort()
let app = null
let browser = null
let page = null
const start = async () => {
  app = launch(profile)
  ;({ page, browser } = await connect(app))
  await dismissNotices(page)
}
const kill = async () => {
  app.ending = true
  process.kill(-app.child.pid, 'SIGKILL')
  await sleep(1500)
  await browser?.close().catch(() => {})
  app = null
}
const row = (name) => page.locator(`.file-tree__entry-button[data-path$="/${name}.pdf"]`)
/** Opens both folders; which of their notes are listed shows whether one is open. */
const unfold = async () => {
  for (const folder of ['Fach', 'Mathe']) {
    const button = page.locator(`.file-tree__entry-button[data-path="${folder}"]`).first()
    await button.waitFor({ state: 'visible', timeout: 15_000 })
    if (await page.locator(`.file-tree__entry-button[data-path^="${folder}/"]`).count() === 0) await button.click()
    await sleep(500)
  }
}
const menu = async (name, item) => {
  await row(name).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: item }).first().click()
  await sleep(300)
}
/** The stored list from the change on: never one that names the old place. */
const change = async (label, oldPath, newPath, act) => {
  const target = oldPath.replace(/\.pdf$/u, '.fanote')
  await act()
  await until(() => !fs.existsSync(inVault(target)), `${label}: the file left its place`, 20_000)
  await sleep(150)
  const early = stored()
  ok(`${label}: right after it the stored list does not have the old place`, !early?.includes(oldPath), early ?? 'none')
  await until(() => stored() !== null, `${label}: a new list is stored`, 20_000).catch(() => {})
  const late = stored()
  ok(`${label}: within seconds the new state is stored`, Boolean(late) && !late.includes(oldPath) && (!newPath || late.includes(newPath)), late ?? 'none')
}
try {
  await start()
  await until(() => names.every((name) => fs.existsSync(inVault(`Fach/${name}.fanote`))), 'the notes are converted', 90_000)
  await sleep(2000)
  await unfold()
  await until(() => stored()?.includes('Fach/Skript.pdf'), 'the start list is stored', 30_000)

  await change('move', 'Fach/Skript.pdf', 'Mathe/Skript.pdf', async () => {
    await menu('Skript', 'Verschieben nach')
    await page.keyboard.type('Mathe')
    await sleep(300)
    await page.keyboard.press('Enter')
  })
  await change('rename', 'Fach/Blatt.pdf', 'Fach/Blatt neu.pdf', async () => {
    await menu('Blatt', 'Umbenennen')
    await page.keyboard.press('Control+a')
    await page.keyboard.type('Blatt neu')
    await page.keyboard.press('Enter')
  })
  await kill()

  await start()
  await sleep(1500)
  await unfold()
  ok('after a kill the moved note is listed once', await row('Skript').count() === 1, String(await row('Skript').count()))
  ok('after a kill the renamed note has its new name only', await row('Blatt').count() === 0 && await row('Blatt neu').count() === 1)
  await until(() => stored() !== null, 'a list is stored', 30_000)
  await quit(app, page)
  await stop(app, browser)

  // Moved by another program while the app is closed: the start list still has the old place.
  ok('the start list knows the old place', Boolean(stored()?.includes('Fach/Fremd.pdf')), stored() ?? 'none')
  fs.renameSync(inVault('Fach/Fremd.fanote'), inVault('Mathe/Fremd.fanote'))
  await start()
  await unfold()
  const before = files()
  await row('Fremd').first().click()
  await sleep(4000)
  ok('the entry without a file does not open', await page.getByText('PDF nicht verfügbar').count() === 0)
  await until(async () => await row('Fremd').count() === 1, 'the entry without a file is gone', 25_000).catch(() => {})
  ok('it disappears, the real one stays', await row('Fremd').count() === 1, String(await row('Fremd').count()))
  ok('nothing was written at the old place', JSON.stringify(files()) === JSON.stringify(before), files().join(', '))
  await row('Fremd').first().click()
  await sleep(3000)
  ok('the note opens at its new place', await page.locator('.pdf-note-error').count() === 0 && await page.locator('.pdf-note-canvas-host canvas').count() > 0)
  await quit(app, page)
  await stop(app, browser)
  app = null
  ok('and after the app was closed there is still nothing at the old place', JSON.stringify(files()) === JSON.stringify(before), files().join(', '))
} catch (error) {
  if (process.env.EVID) await page?.screenshot({ path: path.join(process.env.EVID, 'moved-error.png') }).catch(() => {})
  ok('the check ran to its end', false, String(error?.stack ?? error).slice(0, 700))
} finally {
  if (app) await stop(app, browser).catch(() => {})
  profile.dispose()
}
process.exit(failed() ? 1 : 0)
