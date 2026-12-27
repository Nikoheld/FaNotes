// The real desktop app (Electron under Xvfb, temp profile, made-up vault), real key presses without a pause, at full speed and on
// a slowed processor: whoever makes a note, names it with Enter and types on writes into that note, below its heading. The keys
// reached the list of notes instead: a letter searched there, and the first space opened whatever note it had found. Typed before the
// new note was there, they went into the old one. The auto-correction is loaded first, so that every run meets the same app; the
// sentences typed here are ones it leaves alone. NEW_NOTE_CPU=<times> slows the processor in every case. NEW_NOTE_ONLY=<part of a name>[,…] runs only these cases.
// Needs a built renderer with the word lists (`node scripts/build-spelling-filters.cjs`, then `vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(path.join(root, 'dist', 'spell', 'manifest.json')) ? 'no word lists in dist/ (run scripts/build-spelling-filters.cjs before vite build)'
        : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`new note typing: skipped (${skip})`); process.exit(77) }

const { ok, failed } = createReporter()
const profile = createProfile('new-note-typing-')
const inVault = (name) => path.join(profile.vault, name)
const read = (name) => (fs.existsSync(inVault(name)) ? fs.readFileSync(inVault(name), 'utf8').trimEnd() : null)
/** The notes that are there already: nothing of what is typed may reach them. */
const OLD = Object.fromEntries(['Drei', 'Mappe 1', 'Mappe 2', 'Vier', 'Willkommen', 'Schule/Alt'].map((name) => [`${name}.md`, `# ${name.split('/').pop()}\n\nBleibt so.`]))
fs.mkdirSync(inVault('Schule'))
fs.writeFileSync(inVault('Probe.md'), '# Probe\n\nBleibt so.\n')
for (const [name, text] of Object.entries(OLD)) fs.writeFileSync(inVault(name), `${text}\n`)

const app = launch(profile)
let browser = null
setTimeout(async () => { console.error('new note typing: timed out'); await stop(app, browser).catch(() => undefined); process.exit(1) }, 280_000).unref()
const only = (process.env.NEW_NOTE_ONLY || '').split(',').filter(Boolean)
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const base = Number(process.env.NEW_NOTE_CPU) || 1
  const slow = (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate: Math.max(rate, base) })
  /** Real key presses, one after the other. */
  const keys = async (text, gap = 0) => {
    for (const key of text) {
      await page.keyboard.press(key === ' ' ? 'Space' : key === '\n' ? 'Enter' : key)
      if (gap) await sleep(gap)
    }
  }
  const field = page.locator('.file-tree__rename-input')
  const row = (name) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first()
  const newNote = () => page.locator('button[aria-label="Neue Notiz"]').first().click()
  const tab = () => page.locator('.note-tab.active').first().innerText()
  const place = () => page.evaluate(() => {
    const at = document.activeElement
    return at?.closest('.cm-content') ? 'text' : at?.closest('.file-tree__entry-button') ? `row ${at.closest('.file-tree__entry-button').dataset.path}` : at?.matches('.file-tree__rename-input') ? 'name' : 'elsewhere'
  })
  const open = async (name) => {
    await row(`${name}.md`).click()
    await until(async () => (await tab()).includes(name) && (await page.locator('.cm-content').first().innerText()).includes('Bleibt so.'), `${name} is open`)
    await page.locator('.cm-content').first().click()
  }
  const oldNotesKept = () => Object.entries(OLD).filter(([name, text]) => read(name) !== text).map(([name]) => `${name}: ${JSON.stringify(read(name))}`).join(' ')
  /** The file holds exactly `text`, still does after the app had time for another save, and no other note got anything. */
  const written = async (what, name, text) => {
    await until(() => read(name) === text, what, 12_000).catch(() => undefined)
    await sleep(900)
    ok(`${what}: all of it is in ${name}, below its heading`, read(name) === text, JSON.stringify(read(name)))
    const changed = oldNotesKept()
    ok(`${what}: the other notes stay as they were`, changed === '', changed)
    for (const [old, kept] of Object.entries(OLD)) if (read(old) !== kept) fs.writeFileSync(inVault(old), `${kept}\n`)
  }
  const run = async (name, steps) => {
    if (only.length > 0 && !only.some((part) => name.includes(part))) return
    try { await steps(name) } catch (error) { ok(name, false, String(error).split('\n')[0]); if (process.env.NEW_NOTE_SHOTS) await page.screenshot({ path: path.join(process.env.NEW_NOTE_SHOTS, `${name}.png`) }) }
    await slow(1)
    if (await field.count() || await page.locator('.command-palette').count()) await page.keyboard.press('Escape')
  }
  // Only words the auto-correction leaves as they are: no ae, oe, ue, and no noun it would write with a capital letter.
  const BODY = 'das ist wichtig und bleibt so'
  const LINE = 'und noch mehr'

  // The word lists load some seconds after a note was opened. Until then nothing is corrected, and the cases would see one app or the other.
  await open('Probe')
  const asked = Date.now()
  let corrected = false
  while (!corrected && Date.now() - asked < 60_000) {
    await page.keyboard.press('Control+End')
    await keys('\ndas ist fuer ', 40)
    await sleep(700)
    corrected = (await page.locator('.cm-content').first().innerText()).includes('das ist f\u00fcr')
  }
  ok('the auto-correction is loaded and at work', corrected, `after ${((Date.now() - asked) / 1000).toFixed(1)} s`)
  await slow(1)

  await run('named Sieben and typed on', async (what) => {
    await open('Willkommen')
    await newNote()
    await field.waitFor()
    await keys(`Sieben\n${BODY}`)
    await written(what, 'Sieben.md', `# Sieben\n\n${BODY}`)
    ok(`${what}: it is the note on the screen, the cursor in its text`, (await tab()).includes('Sieben') && await place() === 'text', `${await tab()} ${await place()}`)
    await keys(' und mehr', 40)
    await written(`${what}, later`, 'Sieben.md', `# Sieben\n\n${BODY} und mehr`)
  })
  await run('named Sechs, a pause, then typed', async (what) => {
    await newNote()
    await field.waitFor()
    await keys('Sechs\n', 40)
    await sleep(1200)
    await keys(BODY, 40)
    await written(what, 'Sechs.md', `# Sechs\n\n${BODY}`)
  })
  await run('a word without a space', async (what) => {
    await newNote()
    await field.waitFor()
    await keys('Elf\ndanach')
    await written(what, 'Elf.md', '# Elf\n\ndanach')
  })
  await run('slow computer, two lines', async (what) => {
    await open('Willkommen')
    await slow(6)
    await newNote()
    await field.waitFor()
    await keys(`Acht\n${BODY}\n${LINE}`)
    await written(what, 'Acht.md', `# Acht\n\n${BODY}\n${LINE}`)
  })
  await run('slow computer, typed right after the click', async (what) => {
    await open('Willkommen')
    await slow(6)
    await newNote()
    await keys(`Physikk`)
    await page.keyboard.press('Backspace')
    await keys(`\n${BODY}`)
    await written(what, 'Physik.md', `# Physik\n\n${BODY}`)
  })
  await run('Ctrl+N while writing, typed at once', async (what) => {
    await open('Willkommen')
    await slow(6)
    await page.keyboard.press('Control+n')
    await keys(`Titel neu\n${BODY}`)
    const made = () => fs.readdirSync(profile.vault).find((name) => name.endsWith('.md') && read(name)?.includes('Titel neu'))
    await until(made, 'the new note', 12_000).catch(() => undefined)
    await written(what, made() ?? 'Unbenannte Notiz.md', `# Titel neu\n${BODY}`)
    await open('Willkommen')
  })
  await run('in a folder, by its menu', async (what) => {
    await row('Schule').click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Neue Notiz' }).first().click()
    await field.waitFor()
    await keys(`Zehn\n${BODY}`)
    await written(what, 'Schule/Zehn.md', `# Zehn\n\n${BODY}`)
  })
  await run('Enter keeps the offered name', async (what) => {
    await newNote()
    await field.waitFor()
    const name = await field.inputValue()
    await keys(`\n${BODY}`)
    const stem = name.replace(/\.md$/u, '')
    await written(what, `${stem}.md`, `# ${stem}\n\n${BODY}`)
  })
  await run('a template, typed at once', async (what) => {
    await open('Willkommen')
    const before = new Set(fs.readdirSync(profile.vault))
    await page.keyboard.press('Control+p')
    await page.locator('.command-palette input').first().fill('Vorlage')
    await page.locator('.palette-results button.selected').filter({ hasText: 'Vorlage:' }).first().waitFor()
    await page.keyboard.press('Enter')
    await keys(BODY)
    const made = () => fs.readdirSync(profile.vault).find((name) => !before.has(name) && name.endsWith('.md'))
    await until(() => made() && read(made())?.includes(BODY), 'the text in the template', 12_000).catch(() => undefined)
    await sleep(900)
    const text = made() ? read(made()) : ''
    ok(`${what}: it is at the end of the new note, its heading first`, /^(?:---[\s\S]*?---\s*)?# /u.test(text) && text.endsWith(`\n${BODY}`), JSON.stringify([made(), text]).slice(0, 300))
    ok(`${what}: the other notes stay as they were`, oldNotesKept() === '', oldNotesKept())
  })
  await run('pen tools out: the new note takes no text', async (what) => {
    await open('Willkommen')
    const pen = page.locator('button[aria-label="Stift"][aria-pressed]').first()
    await pen.click()
    await until(async () => await pen.getAttribute('aria-pressed') === 'true', 'the pen tools are out')
    await newNote()
    await field.waitFor()
    await keys(`Neun\n${BODY}`)
    await sleep(1500)
    ok(`${what}: the new note stays on the screen, the pen tools too, and the list has no focus`, (await tab()).includes('Neun') && await pen.getAttribute('aria-pressed') === 'true' && !(await place()).startsWith('row'), `${await tab()} ${await place()}`)
    await written(what, 'Neun.md', '# Neun')
    // The old note keeps the pen as its own mode.
    await row('Willkommen.md').click()
    await until(async () => (await tab()).includes('Willkommen'), 'Willkommen is open')
    await page.locator('button[aria-label="Tastatur"][aria-pressed]').first().click()
  })
  await run('F2, renamed and typed on', async (what) => {
    await open('Willkommen')
    await row('Vier.md').focus()
    await page.keyboard.press('F2')
    await field.waitFor()
    await keys('Fuenf\n')
    await until(async () => await place() === 'row Fuenf.md', 'the focus on the renamed row')
    await keys('das ist drei ')
    await sleep(600)
    ok(`${what}: no note opens`, (await tab()).includes('Willkommen'), await tab())
    ok(`${what}: the focus stays in the list`, (await place()).startsWith('row'), await place())
    ok(`${what}: no note got the letters`, read('Fuenf.md') === '# Fuenf\n\nBleibt so.' || read('Fuenf.md') === OLD['Vier.md'], JSON.stringify(read('Fuenf.md')))
    fs.renameSync(inVault('Fuenf.md'), inVault('Vier.md'))
    fs.writeFileSync(inVault('Vier.md'), `${OLD['Vier.md']}\n`)
    await row('Vier.md').waitFor()
    ok(`${what}: the other notes stay as they were`, oldNotesKept() === '', oldNotesKept())
  })
  await run('a new folder, named at once and typed on', async (what) => {
    await open('Willkommen')
    await slow(6)
    await page.locator('button[aria-label="Neuer Ordner"]').first().click()
    await keys('Fach')
    await until(async () => await field.count() && await field.inputValue() === 'Fach', 'the name in its field').catch(() => undefined)
    await page.keyboard.press('Enter')
    await until(async () => await place() === 'row Fach', 'the focus on the folder').catch(() => undefined)
    await keys('das drei ')
    await sleep(800)
    ok(`${what}: the folder has its name`, fs.existsSync(inVault('Fach')))
    ok(`${what}: no note opens`, (await tab()).includes('Willkommen'), await tab())
    ok(`${what}: the other notes stay as they were`, oldNotesKept() === '', oldNotesKept())
  })
  await run('the list by keyboard', async (what) => {
    await open('Willkommen')
    await row('Mappe 1.md').focus()
    await page.keyboard.press('ArrowDown')
    ok(`${what}: an arrow goes to the next row`, await place() === 'row Mappe 2.md', await place())
    await page.keyboard.press('ArrowUp')
    await keys('dr')
    ok(`${what}: letters search`, await place() === 'row Drei.md', await place())
    await sleep(900)
    await keys('mappe 2')
    ok(`${what}: a space belongs to the search`, await place() === 'row Mappe 2.md' && (await tab()).includes('Willkommen'), `${await place()} ${await tab()}`)
    await sleep(900)
    await page.keyboard.press('Space')
    await until(async () => (await tab()).includes('Mappe 2'), 'Mappe 2').catch(() => undefined)
    ok(`${what}: a space on its own opens the row`, (await tab()).includes('Mappe 2'), await tab())
    await row('Drei.md').focus()
    await page.keyboard.press('Enter')
    await until(async () => (await tab()).includes('Drei'), 'Drei').catch(() => undefined)
    ok(`${what}: Enter opens the row`, (await tab()).includes('Drei'), await tab())
    ok(`${what}: the notes stay as they were`, oldNotesKept() === '', oldNotesKept())
  })
} catch (error) {
  ok('the check ran to its end', false, String(error).slice(0, 400))
} finally {
  await stop(app, browser).catch(() => undefined)
  profile.dispose()
}
if (failed()) { console.error(`new note typing: ${failed()} failed`); process.exit(1) }
console.log('new note typing: ok')
process.exit(0)
