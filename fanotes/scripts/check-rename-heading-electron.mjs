// The real desktop app (Electron under Xvfb, temp profile, made-up vault): notes are renamed and moved in the sidebar while
// the window draws late, as on a slow computer. The generated heading of a new note must follow the new name all the same, a
// heading the user wrote is never touched, and words typed before the window shows the new place are saved there. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`rename heading: skipped (${skip})`); process.exit(77) }

const { ok, failed } = createReporter()
const profile = createProfile('rename-heading-')
const inVault = (name) => path.join(profile.vault, name)
const read = (name) => (fs.existsSync(inVault(name)) ? fs.readFileSync(inVault(name), 'utf8') : '')
const CASES = [
  { name: 'Unbenannte Notiz', to: 'Physik', text: '# Unbenannte Notiz\n', wanted: '# Physik\n', what: 'the generated heading follows the new name' },
  { name: 'Unbenannte Notiz 2', to: 'Chemie', text: '# Unbenannte Notiz 2\n\nSchon etwas geschrieben.\n', wanted: '# Chemie\n\nSchon etwas geschrieben.\n', what: 'the heading follows, the words under it stay' },
  { name: 'Unbenannte Notiz 3', to: 'Biologie', text: '# Mein Titel\n\nText.\n', wanted: '# Mein Titel\n\nText.\n', what: 'a heading the user wrote stays' },
]
for (const { name, text } of CASES) fs.writeFileSync(inVault(`${name}.md`), text)
/** Open while they get another place. The cursor is in the note already when the app takes over the new one, and the words come before the window shows it. */
const WORDS = ' Gleich danach getippt.'
const TYPED = [
  { from: 'Mathe', to: 'Algebra', how: 'renamed' },
  { from: 'Latein', to: 'Sprachen/Latein', how: 'moved into a folder' },
]
for (const { from } of TYPED) fs.writeFileSync(inVault(`${from}.md`), '# Mein Titel\n\nAnfang.\n')
fs.mkdirSync(inVault('Sprachen'))
/** How long the window draws nothing new after the rename: longer than the rename and the reading of the tree take. */
const LATE_MS = 2500

const app = launch(profile)
let browser = null
setTimeout(async () => { console.error('rename heading: timed out'); await stop(app, browser).catch(() => undefined); process.exit(1) }, 150_000).unref()
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  // React draws through a MessageChannel it takes at the start: its messages can be held back.
  await page.addInitScript(() => {
    const post = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function postMessage(...message) {
      const wait = (window.__drawAt ?? 0) - performance.now()
      if (wait <= 0) return post.apply(this, message)
      window.__held = (window.__held ?? 0) + 1
      setTimeout(() => post.apply(this, message), wait)
      return undefined
    }
  })
  await page.reload()
  await page.locator('.file-tree__entry-button').first().waitFor({ timeout: 30_000 })
  await dismissNotices(page)
  const drawLate = () => page.evaluate((ms) => { window.__held = 0; window.__drawAt = performance.now() + ms }, LATE_MS)
  for (const { name, to, wanted, what } of CASES) {
    const row = page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(`${name}.md`)}]`).first()
    await row.click()
    await page.locator('.note-tab.active').filter({ hasText: name }).first().waitFor({ timeout: 10_000 })
    await sleep(500)
    await row.click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
    const field = page.locator('.file-tree__rename-input')
    await field.fill(to)
    await drawLate()
    await field.press('Enter')
    await until(() => fs.existsSync(inVault(`${to}.md`)) && !fs.existsSync(inVault(`${name}.md`)), `${name} is ${to}`, 10_000)
    await page.locator('.note-tab.active').filter({ hasText: to }).first().waitFor({ timeout: 15_000 })
    ok(`${to}: the window drew late`, await page.evaluate(() => window.__held > 0))
    // Longer than the app waits before it saves.
    await until(() => read(`${to}.md`) === wanted, what, 6000).catch(() => undefined)
    await sleep(1500)
    ok(`${to}: ${what}`, read(`${to}.md`) === wanted, JSON.stringify(read(`${to}.md`)))
    ok(`${to}: the note on the screen shows the same heading`, (await page.locator('.cm-content').first().innerText()).includes(wanted.split('\n')[0].slice(2)))
  }
  for (const { from, to, how } of TYPED) {
    const row = page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(`${from}.md`)}]`).first()
    await row.click()
    await page.locator('.note-tab.active').filter({ hasText: from }).first().waitFor({ timeout: 10_000 })
    await until(async () => (await page.locator('.cm-content').first().innerText()).includes('Anfang.'), `${from} is open`)
    await sleep(500)
    fs.writeFileSync(`${profile.dialogs}.hold-gone`, '1')
    await row.click({ button: 'right' })
    if (how === 'renamed') {
      await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
      const field = page.locator('.file-tree__rename-input')
      await field.fill(to)
      await field.press('Enter')
    } else {
      await page.locator('.file-tree__context-menu button', { hasText: 'Verschieben nach' }).first().click()
      const field = page.locator('.move-to-dialog__search input, input.move-to-dialog__search').first()
      await field.fill('Sprachen')
      await page.locator('.move-to-dialog__list [role=option]', { hasText: 'Sprachen' }).first().waitFor()
      await field.press('Enter')
    }
    await until(() => fs.existsSync(`${profile.dialogs}.held-gone`), `${from} is ${to} and the app does not know yet`, 10_000, 5)
    // In one step, the cursor at the end of the note: after a moment the app would find the file at its new place by itself.
    // The editor is marked: it is the note's own and stays when the window draws the new place.
    const known = await page.evaluate((ms) => {
      window.__editor = document.querySelector('.cm-content')
      window.__editor.focus()
      document.getSelection().selectAllChildren(window.__editor.lastElementChild)
      document.getSelection().collapseToEnd()
      window.__held = 0
      window.__drawAt = performance.now() + ms
      return [...document.querySelectorAll('.file-tree__entry-button')].map((node) => node.dataset.path)
    }, LATE_MS)
    const moved = fs.existsSync(inVault(`${to}.md`)) && !fs.existsSync(inVault(`${from}.md`))
    fs.rmSync(`${profile.dialogs}.held-gone`)
    // The app has the new place, React wants to draw it and may not yet.
    await until(() => page.evaluate(() => window.__held > 0), 'a drawing is held', 5000, 10)
    await page.keyboard.insertText(WORDS)
    const typed = await page.evaluate((words) => window.__editor.isConnected && window.__editor.textContent.includes(words), WORDS)
    ok(`${from} ${how}: the words were typed after the app took over the new place and before the window showed it`, typed && moved && !known.includes(`${to}.md`), JSON.stringify({ typed, moved, known }))
    await until(() => page.evaluate((place) => performance.now() > window.__drawAt && document.querySelector('.note-tab.active')?.title === place, `${to}.md`), 'the window shows the new place', 15_000)
    await until(() => read(`${to}.md`).includes(WORDS), 'the words in the file', 6000).catch(() => undefined)
    await sleep(1500)
    ok(`${from} ${how}: the words are in the file at the new place, once, with the text before them`, read(`${to}.md`).trimEnd() === `# Mein Titel\n\nAnfang.${WORDS}`, JSON.stringify(read(`${to}.md`)))
    ok(`${from} ${how}: and in the note on the screen`, (await page.locator('.cm-content').first().innerText()).includes(WORDS))
    ok(`${from} ${how}: nothing is at the old place`, !fs.existsSync(inVault(`${from}.md`)))
  }
  const names = fs.readdirSync(profile.vault, { recursive: true }).filter((name) => name.endsWith('.md') && !name.startsWith('.')).sort()
  ok('only the renamed and moved notes are there', names.join() === [...CASES, ...TYPED].map(({ to }) => `${to}.md`).sort().join(), names.join(', '))
} catch (error) {
  ok('the check ran to its end', false, error instanceof Error ? error.stack : String(error))
} finally {
  await stop(app, browser).catch(() => undefined)
  profile.dispose()
}
if (failed()) { console.error(`rename heading: ${failed()} failed`); process.exit(1) }
console.log('rename heading: ok')
process.exit(0)
