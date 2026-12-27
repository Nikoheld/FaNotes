// The first start of the app: the setup page, one click, and the app is there with its first note; the next start goes straight
// in. Also after a setup that was cut off. And every start begins once: it began again whenever a function it uses changed, with
// the answer from before the setup or before the change of folder.
// Real Electron under Xvfb, temp profiles. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no Electron' : ''
if (skip) { console.log(`first run: skipped (${skip})`); process.exit(77) }

const { ok, failed, count } = createReporter()
const SETUP = '.first-run-continue'
const profiles = []
let running = null
const end = async () => { if (running) await stop(running.app, running.browser).catch(() => undefined); running = null; for (const profile of profiles.splice(0)) profile.dispose() }
setTimeout(async () => { console.error('first run: timed out'); await end(); process.exit(1) }, 280_000).unref()

/** A profile whose setup is still open. */
const fresh = () => {
  const profile = createProfile('first-run-')
  profiles.push(profile)
  const config = path.join(profile.userData, 'config.json')
  fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), onboarding: { version: 1, completed: false } }))
  return profile
}
const start = async (profile, ready) => {
  fs.rmSync(`${profile.dialogs}.startups`, { force: true })
  const app = launch(profile)
  running = { app, browser: null }
  const { browser, page } = await connect(app, ready)
  running.browser = browser
  return { app, page }
}
const leave = async ({ app, page }) => { await quit(app, page); await stop(app, running.browser); running = null }
const starts = (profile) => { try { return fs.readFileSync(`${profile.dialogs}.startups`, 'utf8').trim().split('\n').length } catch { return 0 } }
const state = (page) => page.evaluate(() => ({
  setup: Boolean(document.querySelector('.first-run-shell')), rows: document.querySelectorAll('.file-tree__row').length,
  active: document.querySelector('.note-tab.active')?.textContent.trim() ?? '', tabs: [...document.querySelectorAll('.note-tab')].map((tab) => tab.textContent.trim()),
}))
/** The app is there with a note, and still is a while later: the setup page came back after a moment. */
const arrives = async (page, note) => {
  const there = (now) => !now.setup && now.rows > 0 && now.active.includes(note)
  await until(async () => there(await state(page)), 'the app with its note', 20_000, 100).catch(() => undefined)
  await sleep(2500)
  const now = await state(page)
  return [there(now) && now.tabs.length === 1, JSON.stringify(now)]
}
const completed = (profile) => JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).onboarding.completed

try {
  // 1. A new user.
  const first = fresh()
  let run = await start(first, SETUP)
  await run.page.locator(SETUP).click()
  ok('one click on the setup page: the app is there with the first note', ...await arrives(run.page, 'Erste Notiz'))
  ok('the setup is noted as done', completed(first))
  await leave(run)

  // 2. The next start.
  run = await start(first, `${SETUP}, .file-tree__row`)
  ok('the next start goes straight in, with that note', ...await arrives(run.page, 'Erste Notiz'))
  ok('it begins once', starts(first) === 1, `${starts(first)} times`)

  // 3. Another folder: the window keeps the new one.
  const other = path.join(first.home, 'Zweiter')
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, 'Drüben.md'), '# Drüben\n')
  first.answerDialogs({ open: [other] })
  await run.page.locator('button:has-text("Einstellungen")').first().click()
  await run.page.locator('.settings-modal button', { hasText: 'Dateien & Vault' }).first().click()
  await run.page.getByRole('button', { name: 'Ordner wechseln' }).click()
  await until(async () => (await state(run.page)).active.includes('Drüben'), 'the note of the other folder', 20_000, 100).catch(() => undefined)
  await sleep(2500)
  const shown = await run.page.locator('.settings-modal .vault-path code').first().textContent()
  ok('another folder is chosen: the window says that one', shown === other, `${path.basename(shown ?? '')}, ${JSON.stringify(await state(run.page))}`)
  ok('and the start does not begin again', starts(first) === 1, `${starts(first)} times`)
  await leave(run)

  // 4. Cut off before the setup was noted: some folders are there already.
  const cut = fresh()
  for (const folder of ['Eingang', 'Mathematik']) fs.mkdirSync(path.join(cut.vault, folder))
  run = await start(cut, SETUP)
  await run.page.locator(SETUP).click()
  ok('a setup cut off halfway is done again', ...await arrives(run.page, 'Erste Notiz'))
  await leave(run)

  // 5. Cut off after that, while the templates are being written.
  const late = fresh()
  fs.writeFileSync(`${late.dialogs}.hold-write`, 'x')
  run = await start(late, SETUP)
  await run.page.locator(SETUP).click()
  await until(() => fs.existsSync(`${late.dialogs}.held-write`), 'a template is being written', 20_000, 50)
  ok('forced: the setup is noted, the first note is not there yet', completed(late) && !fs.existsSync(path.join(late.vault, 'Erste Notiz.md')))
  run.app.ending = true
  process.kill(-run.app.child.pid, 'SIGKILL')
  await stop(run.app, running.browser); running = null
  fs.rmSync(`${late.dialogs}.held-write`)
  run = await start(late, `${SETUP}, .file-tree__row`)
  await until(async () => (await state(run.page)).tabs.length > 0, 'a note', 20_000, 100).catch(() => undefined)
  const now = await state(run.page)
  ok('after a crash during the templates the app is there with a note', !now.setup && now.rows > 0 && now.tabs.length === 1, JSON.stringify(now))
  await leave(run)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await end()
}
console.log(failed() ? `first run: ${failed()} of ${count()} failed` : `first run: ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
