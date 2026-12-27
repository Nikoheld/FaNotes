// What the user chose wins over the note the app opens by itself (start, first run, another folder, the reading of the whole
// list after the start), whichever is read first. A page (Tasks, settings) stays in front, with what is typed there. And not too
// far: with nothing chosen the last note opens, and a choice whose file is gone does not leave the user with nothing.
// Every order is forced: the read of one note, or the list, is held until the other side is through.
// Real Electron under Xvfb, temp profiles. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
// OWN_NOTE_CASES=start-tap,reread-tap runs only these.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no Electron' : ''
if (skip) { console.log(`own note yields: skipped (${skip})`); process.exit(77) }

const { ok, failed, count } = createReporter()
const CASES = {
  'start-nothing': 'start, nothing chosen',
  'start-own': 'start, the app\'s note is read last',
  'start-tap': 'start, the tapped note is read last',
  'start-gone': 'start, the file of the tapped note is gone',
  'start-file': 'start with a file from the file manager, read last',
  'start-tasks': 'start, Tasks opened before the list is there',
  'start-settings': 'start, settings opened before the list is there',
  'reread-own': 'the whole list is read, the app\'s note last',
  'reread-tap': 'the whole list is read, the tapped note last',
  'first-nothing': 'first run, nothing chosen',
  'first-own': 'first run, the app\'s note is read last',
  'first-tap': 'first run, the tapped note is read last',
  'first-tasks': 'first run, Tasks opened before the list is there',
  'folder-nothing': 'another folder, nothing chosen',
  'folder-own': 'another folder, the app\'s note is read last',
  'folder-tap': 'another folder, the tapped note is read last',
  'folder-tasks': 'another folder, Tasks opened before the list is there',
}
const wanted = process.env.OWN_NOTE_CASES?.split(',') ?? Object.keys(CASES)
let current = null
const limit = setTimeout(async () => { console.error('own note yields: timed out'); if (current) await stop(current.app, current.browser).catch(() => undefined); process.exit(1) }, 560_000)
limit.unref()

const run = async (name) => {
  const [where, what] = name.split('-')
  const say = (text) => `${CASES[name]}: ${text}`
  const profile = createProfile(`own-note-${name}-`, where === 'start' || where === 'reread' ? { lastOpenNotePath: 'Beta.md' } : {})
  // The app opens the last note, or the first of a folder it does not know.
  let [own, tapped] = where === 'start' || where === 'reread' ? ['Beta', 'Alpha'] : ['Alpha', 'Beta']
  const write = (folder, names) => { for (const note of names) fs.writeFileSync(path.join(folder, `${note}.md`), `# ${note}\n\nText in ${note}.\n`) }
  write(profile.vault, ['Alpha', 'Beta', 'Weg'])
  if (where === 'first') {
    const config = path.join(profile.userData, 'config.json')
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), onboarding: { version: 1, completed: false } }))
  }
  process.env.FANOTES_TEST_READ_DELAY = path.join(profile.temporary, 'read-delay')
  const holdRead = (note) => fs.writeFileSync(process.env.FANOTES_TEST_READ_DELAY, `hold ${note}`)
  const goOn = () => fs.writeFileSync(process.env.FANOTES_TEST_READ_DELAY, '0')
  const holdList = () => fs.writeFileSync(`${profile.dialogs}.hold-tree`, 'x')
  const listHeld = () => until(() => fs.existsSync(`${profile.dialogs}.held-tree`), 'the list is held', 40_000, 30)
  const listGoesOn = () => fs.rmSync(`${profile.dialogs}.held-tree`)
  const app = launch(profile, what === 'file' ? [path.join(profile.vault, `${tapped}.md`)] : [])
  current = { app, browser: null }
  try {
    const fromStart = where !== 'reread' && where !== 'folder'
    if (fromStart && what === 'own') holdRead(own)
    if (fromStart && (what === 'tap' || what === 'file')) holdRead(tapped)
    if (what === 'gone') holdRead(own)
    const listWaits = where === 'start' && (what === 'tasks' || what === 'settings')
    if (listWaits) holdList()
    const { browser, page } = await connect(app, where === 'first' ? '.first-run-continue' : listWaits ? 'button[title="Dateien"]' : undefined)
    current.browser = browser
    const state = () => page.evaluate(() => ({
      active: document.querySelector('.note-tab.active')?.textContent.trim() ?? '', tabs: [...document.querySelectorAll('.note-tab')].map((tab) => tab.textContent.trim()), text: document.querySelector('.cm-content')?.textContent ?? '',
    }))
    const shown = async (note) => { const now = await state(); return now.active.includes(note) && now.text.includes(`Text in ${note}.`) }
    const comes = (note, wait = 12_000) => until(() => shown(note), `${note} is shown`, wait, 50).then(() => true, () => false)
    const row = (note) => page.locator(`.file-tree__entry-button[data-path="${note}.md"]`).first()
    const tap = async (note) => { await row(note).waitFor({ timeout: 40_000 }); await row(note).dispatchEvent('click') }
    const age = () => page.evaluate(() => performance.now())
    const tasks = async () => {
      await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
      const title = page.locator('.homework-composer input[required]')
      await title.fill('Halb '); await title.focus()
      return title
    }

    if (where === 'first') { if (what === 'tasks') holdList(); await page.locator('.first-run-continue').click() }
    if (where === 'reread') {
      await dismissNotices(page)
      await page.waitForSelector('.note-tab', { timeout: 60_000 })
      // A start with everything loaded before, so that a slow machine does not use up the 18 s.
      await page.reload(); await page.waitForSelector('.note-tab', { timeout: 60_000 })
      while (await page.locator('.note-tab').count()) { await page.keyboard.press('Control+w'); await sleep(200) }
      ok(say('no note is open before the list is read'), await age() < 17_000, `${Math.round(await age())} ms after the start`)
      if (what === 'own') { holdRead(own); while (await age() < 17_000) await sleep(50); holdList(); await listHeld(); listGoesOn(); await sleep(400) }
      // Tapped while the list is being read: the app chooses its note after that.
      if (what === 'tap') { holdRead(tapped); while (await age() < 17_000) await sleep(50); holdList(); await listHeld() }
    }
    if (where === 'folder') {
      await page.waitForSelector('.note-tab.active', { timeout: 60_000 }); await dismissNotices(page)
      const other = path.join(profile.home, 'Zweiter'); fs.mkdirSync(other); [own, tapped] = ['Delta', 'Gamma']; write(other, [own, tapped]); profile.answerDialogs({ open: [other] })
      await page.locator('button:has-text("Einstellungen")').first().click()
      await page.locator('.settings-modal button', { hasText: 'Dateien & Vault' }).first().click()
      if (what === 'own') holdRead(own); if (what === 'tap') holdRead(tapped); if (what === 'tasks') holdList()
      await page.getByRole('button', { name: 'Ordner wechseln' }).click()
      if (what === 'tasks') await listHeld()
      await page.keyboard.press('Escape'); await page.locator('.settings-modal').waitFor({ state: 'detached', timeout: 10_000 })
    }

    if (what === 'nothing') { ok(say('the app opens its note'), await comes(own), JSON.stringify(await state())); return }
    if (what === 'gone') {
      await row('Weg').waitFor({ timeout: 40_000 })
      fs.rmSync(path.join(profile.vault, 'Weg.md')); await tap('Weg')
      await until(() => page.locator('.toast-stack', { hasText: 'gibt es nicht mehr' }).count(), 'the window says that the note is gone', 15_000)
      goOn()
      // Before the whole list is read 18 s after the start: that would open one as well.
      ok(say('the app\'s own note comes after all'), await comes(own, 8000), JSON.stringify(await state()))
      return
    }
    if (what === 'tasks' || what === 'settings') {
      let field
      if (what === 'tasks') { if (where === 'first') await listHeld(); field = await tasks() } else {
        await listHeld()
        await page.locator('button:has-text("Einstellungen")').first().click()
        field = page.locator('.settings-modal input[type="search"], .settings-modal input[placeholder*="uchen"]').first()
        await field.fill('Halb '); await field.focus()
      }
      ok(say('no note is open yet'), !(await state()).tabs.length, JSON.stringify(await state()))
      listGoesOn()
      const behind = await until(async () => (await state()).tabs.some((tab) => tab.includes(own)), 'the tab', 12_000, 50).then(() => true, () => false)
      ok(say('the app\'s note opens as a tab'), behind, JSON.stringify(await state()))
      await sleep(1200)
      const there = await field.count() === 1 && await field.isVisible()
      ok(say('the page stays in front'), there)
      await page.keyboard.type('getippt')
      ok(say('what is typed goes into its field'), there && await field.inputValue({ timeout: 1000 }).catch(() => '') === 'Halb getippt', there ? await field.inputValue({ timeout: 1000 }).catch(() => 'gone') : 'the page is gone')
      await sleep(1500)
      ok(say('and not into the note'), !fs.readFileSync(path.join(where === 'folder' ? path.join(profile.home, 'Zweiter') : profile.vault, `${own}.md`), 'utf8').includes('getippt'))
      return
    }
    if (what !== 'file') await tap(tapped)
    if (what === 'own') {
      ok(say('forced: the tapped note is there, the app\'s is still being read'), await comes(tapped) && !(await state()).tabs.some((tab) => tab.includes(own)), JSON.stringify(await state()))
    } else {
      if (where === 'reread') listGoesOn()
      await sleep(2500)
      ok(say('forced: the chosen note is still being read'), !await shown(tapped), JSON.stringify(await state()))
    }
    goOn()
    await comes(tapped, 5000)
    await sleep(2000)
    ok(say('the chosen note is on the screen at the end'), await shown(tapped), JSON.stringify(await state()))
  } catch (error) {
    ok(say('the case ran to its end'), false, error?.stack ?? error)
    if (process.env.OWN_NOTE_SHOTS) await current.browser?.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.OWN_NOTE_SHOTS, `own-note-${name}.png`) }).catch(() => undefined)
  } finally {
    goOn()
    await stop(app, current.browser).catch(() => undefined)
    current = null
    profile.dispose()
  }
}
for (const name of wanted) await run(name)
console.log(failed() ? `own note yields: ${failed()} of ${count()} failed` : `own note yields: ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
