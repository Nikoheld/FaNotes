// On battery no handwriting is read for the search (FN-15): not the open page, not the notes nobody opened. Back on mains
// power both are read. A search on battery asks for them, so they are read then too. Real Electron under Xvfb, temp profile; electron-test-stub.cjs says whether there is mains power.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Without them it fails: this is no optional check.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, openFile, root, sleep, stop } from './lib/desktop-flow.mjs'
import { buildConvertPage } from './lib/convert-page-fixture.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'

const { serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const at = '2026-12-01T00:00:00.000Z'
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', name), 'utf8'))
const template = buildConvertPage(60).strokes[0]
const german = benchPages('held', fixture('recognition-bench-ink.json'), fixture('ink-recognition-cases.json')).filter((page) => /^held-german/u.test(page.id))
/** `way`: what ends the pause, mains power or a search in the sidebar while the battery is still in use. */
const run = async (way) => {
const profile = createProfile('reading-battery-', { recognitionLanguage: 'de' })
for (const [index, name] of ['Offen', 'Ungelesen'].entries()) {
  const page = german[index]
  const strokes = page.strokes.map((stroke) => ({ ...template, ...stroke, points: stroke.points.map((point) => ({ ...template.points[0], ...point })) }))
  fs.writeFileSync(path.join(profile.vault, `${name}.famd`), serializeFamd(`# ${name}\n\n`, { ...emptyFamdPayload(at), paperStyle: 'plain', textFields: [], ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: page.width, sourceHeight: page.height, createdAt: at, updatedAt: at, strokes } }))
}
const readings = path.join(profile.userData, 'ink-readings')
const read = () => (fs.existsSync(readings) ? fs.readdirSync(readings).filter((name) => name.endsWith('.txt')).length : 0)
const battery = path.join(profile.temporary, 'on-battery')
fs.writeFileSync(battery, '')
process.env.FANOTES_TEST_BATTERY = battery

const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await openFile(page, 'Offen')
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  ok('the app knows that it runs on battery', (await page.evaluate(() => window.fanotes.getOcrIndexInfo())).onBattery === true)
  // The open page is due after 4 s at rest, the first other note after 30 s + 8 s.
  await sleep(way === 'mains' ? 55_000 : 40_000)
  ok('on battery nothing is read', read() === 0, `${read()} read`)
  if (way === 'mains') fs.rmSync(battery)
  else await page.locator('.sidebar-search input').first().fill('Haus')
  for (let waited = 0; read() < 2 && waited < 90; waited += 1) await sleep(1000)
  ok(`${way === 'mains' ? 'on mains power' : 'after a search on battery'} the open page and the other note are read`, read() === 2, `${read()} read`)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
}
await run('mains')
await run('search')
console.log(failed() ? `page-reading-battery-electron: ${failed()} failed` : 'page-reading-battery-electron: ok')
process.exit(failed() ? 1 : 0)
