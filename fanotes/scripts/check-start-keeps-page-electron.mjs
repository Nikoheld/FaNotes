// A page the user opened right after the start (Tasks) stays: the app reads the whole tree 18 s after the start, and when no
// note was open then (all tabs closed, or the first note was just being converted) it opened one over the page, with what was
// being typed there.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`start keeps page: skipped (${skip})`); process.exit(77) }

const { ok, failed, count } = createReporter()
const profile = createProfile('start-keeps-page-')
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
let app = null
let browser = null
let broken = false
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('start keeps page: timed out'); await end(); process.exit(1) }, 230_000).unref()
try {
  app = launch(profile)
  let page
  ({ browser, page } = await connect(app))
  await dismissNotices(page)
  // A start with everything loaded before, so that a slow machine does not use up the 18 s.
  await page.waitForSelector('.note-tab', { timeout: 60_000 })
  await page.reload()
  await page.waitForSelector('.note-tab', { timeout: 60_000 })
  await page.keyboard.press('Control+w')
  await until(async () => await page.locator('.note-tab').count() === 0, 'no note is open', 10_000)
  await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
  const title = page.locator('.homework-composer input[required]')
  await title.fill('Halb getippt')
  // 18 s after the start plus an idle moment (at most 30 s later).
  const age = () => page.evaluate(() => performance.now())
  ok('the page was open before the app read the whole tree', await age() < 18_000, `${Math.round(await age() / 1000)} s after the start`)
  let lost = 0
  while (!lost && await age() < 55_000) {
    if (await title.count() !== 1) lost = await age()
    await sleep(500)
  }
  ok('the Tasks page stays open when the app reads the whole tree after the start', !lost, lost ? `gone ${Math.round(lost / 1000)} s after the start, ${await page.locator('.note-tab').count()} note(s) open` : '')
  ok('and so does what is being typed there', !lost && await title.inputValue() === 'Halb getippt')
} catch (error) {
  broken = true
  console.error(`start keeps page: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `start keeps page: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `start keeps page: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
