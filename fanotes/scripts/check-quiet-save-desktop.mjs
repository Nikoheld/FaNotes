// The save of a note's page statistics never puts an older text back over a newer one (real Electron under Xvfb, made-up
// notes). That save comes by itself every 90 s, looks at the file first and writes the text the tab had when it began. What
// was saved, inserted, undone or redone during that look was on the screen, but no longer in the file (2026-12-26).
// The look is held back here (FANOTES_TEST_READ_DELAY) until the change is through, so this does not depend on the computer.
// What was typed was lost for good when FaNotes was quit right after that: `close` and `quit` end the note there, at once.
// QUIET_SAVE=famd,fanote,md, QUIET_SAVE_CASES=typed,insert,undo,redo and QUIET_SAVE_ENDS=stay,close,quit,kill,switch narrow it. QUIET_SAVE_LOOK=1 also tells what
// becomes of the note afterwards: after the next save of the statistics, another note, and a restart.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, describeApp, dismissNotices, launch, makePdf, openFile as clickFile, quit, sleep, stop, until } from './lib/desktop-flow.mjs'
import { convertFixtureVault } from './lib/fanote-fixture.mjs'

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd, stripFamdPayload } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok, failed, count } = createReporter()
const pick = (value, all) => (value ? all.filter((name) => value.split(',').includes(name)) : all)
const formats = pick(process.env.QUIET_SAVE, ['famd', 'fanote', 'md'])
const cases = pick(process.env.QUIET_SAVE_CASES, ['typed', 'insert', 'undo', 'redo'])
const ends = pick(process.env.QUIET_SAVE_ENDS ?? 'stay,close,quit', ['stay', 'close', 'switch', 'quit', 'kill'])
const look = process.env.QUIET_SAVE_LOOK === '1'
const AT = '2026-12-01T10:00:00.000Z'
const stroke = (y, color) => ({ color, baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_u, k) => ({ x: 0.1 + k * 0.01, y, t: k * 8, pressure: 0.5 })) })
const PUT = '#c0392b'
const famd = (text, strokes) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes } }, 'v1')

const run = async (format) => {
  const profile = createProfile(`quiet-save-${format}-`, { diagnosticsNoticeSeen: true, autosaveDelay: 100, experimentalFanoteFormat: format === 'fanote' })
  const at = (name) => path.join(profile.vault, name)
  const write = (name, text, strokes) => {
    if (format !== 'famd') fs.writeFileSync(at(`${name}.md`), text)
    fs.writeFileSync(at(`${name}.famd`), famd(text, strokes))
  }
  write('Quelle', '# Quelle\n\nEingesetzt steht hier.\n\n<!-- fanotes-ink:quelle-ink -->\n', [stroke(0.2, PUT)])
  // How a note ends does not depend on what was changed last: two changes are enough for that.
  const turns = ends.flatMap((end) => cases.filter((name) => end === 'stay' || process.env.QUIET_SAVE_CASES || (format !== 'md' && ['typed', 'undo'].includes(name))).map((name) => ({ name, end, note: `Ziel ${name} ${end}` })))
  for (const { name, end, note } of turns) write(note, `# Ziel\n\nEigener Text.\n\n<!-- fanotes-ink:ziel-${name}-${end} -->\n`, [stroke(0.3, '#111827')])
  write('Gelesen', '# Gelesen\n\nNur gelesen.\n\n<!-- fanotes-ink:gelesen -->\n', [stroke(0.3, '#111827')])
  write('Leerzeilen', '# Leerzeilen\n\nEigener Text.\n', [stroke(0.3, '#111827')])
  // A PDF note: its text (the text marks) is in the .famd beside it, which is where its statistics go.
  if (format === 'famd') {
    fs.writeFileSync(at('Blatt.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
    fs.writeFileSync(at('Blatt.famd'), serializeFamd('Text neben dem PDF.\r\n\r\n', { ...emptyFamdPayload(AT), pdfFrame: 2, ink: { schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [stroke(0.3, '#111827')] } }, 'v1'))
  }
  fs.writeFileSync(at('Start.md'), '# Start\n')
  if (format === 'fanote') await convertFixtureVault(profile.vault)
  /** What the note's file holds: its text and how many strokes of its own and of the insertion. */
  const inFile = async (note) => {
    const archive = format === 'fanote' ? (await store.readFanoteFile(at(`${note}.fanote`))).archive : null
    const ink = archive ? Buffer.from(await archive.read('note.famd').catch(() => '')).toString('utf8') : fs.readFileSync(at(`${note}.famd`), 'utf8')
    const text = format === 'famd' || note === 'Blatt' ? stripFamdPayload(ink) : archive ? await archive.readText('note.md').catch(() => stripFamdPayload(ink)) : fs.readFileSync(at(`${note}.md`), 'utf8')
    const strokes = parseFamd(ink).payload?.ink?.strokes ?? []
    return { text, dwell: parseFamd(ink).payload?.pageStats?.dwellMs ?? 0, ink: `${strokes.filter(({ color }) => color !== PUT).length}/${strokes.filter(({ color }) => color === PUT).length}` }
  }
  const order = path.join(profile.temporary, 'read-delay')
  process.env.FANOTES_TEST_READ_DELAY = order
  const reads = (what) => fs.writeFileSync(order, what)
  reads('0')
  let app = null
  let browser = null
  let page = null
  const start = async () => {
    app = launch(profile);
    ({ browser, page } = await connect(app))
    // The save every 90 s is a count of seconds: the page counts them at once when it is asked to (window.__quietSave).
    await page.addInitScript(() => {
      const every = window.setInterval.bind(window)
      const seconds = []
      window.setInterval = (work, ms, ...rest) => { if (ms === 1000 && typeof work === 'function') seconds.push(work); return every(work, ms, ...rest) }
      window.__quietSave = () => { for (const work of seconds) if (/document\.hidden/u.test(String(work))) for (let second = 0; second < 90; second += 1) work() }
    })
    await page.reload()
    await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
    await dismissNotices(page)
  }
  const shown = () => page.locator('.unified-paper .cm-content').first().innerText()
  const shows = (word, there = true) => until(async () => (await shown()).includes(word) === there, `${word} ${there ? 'comes' : 'goes'} on the screen`, 30_000, 30)
  const files = (note, word, there = true) => until(async () => (await inFile(note).catch(() => ({ text: '' }))).text.includes(word) === there, `${word} ${there ? 'comes' : 'goes'} in the file`, 40_000, 100)
  const openFile = async (name) => {
    await clickFile(page, name)
    await until(() => page.locator('.note-tab.active').evaluateAll((tabs, wanted) => tabs.some((tab) => (tab.getAttribute('title') ?? '').replace(/\.[a-z]+$/u, '') === wanted), name), `${name} is open`, 20_000)
    await sleep(1200)
  }
  const type = async (word) => { await page.locator('.cm-line', { hasText: 'Eigener Text.' }).first().click(); await page.keyboard.press('End'); await page.keyboard.type(word) }
  const askInsert = async () => {
    await page.locator('.menu-trigger[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('.editor-more-menu button', { hasText: 'Notiz einfügen' }).click({ timeout: 10_000 })
    await page.locator('.insert-note-dialog input[type="search"]').fill('quelle')
    return async () => {
      await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
      await until(() => page.locator('.insert-note-dialog').count().then((n) => n === 0), 'the dialog closes', 40_000, 20)
    }
  }
  const PUT_TEXT = 'Eingesetzt steht hier.'
  try {
    await start()
    ok(`${format}: the page has the save this check is about`, await page.evaluate(() => typeof window.__quietSave === 'function'))
    for (const { name, end, note } of turns) {
      const say = (what) => `${format}, ${name}${end === 'stay' ? '' : `, ${end}`}: ${what}`
      await openFile(note)
      const word = name === 'typed' ? ' Nachher' : PUT_TEXT
      const there = name !== 'undo'
      if (name === 'typed') { await type(' Vorher'); await files(note, 'Vorher') }
      if (name === 'undo' || name === 'redo') { await (await askInsert())(); await shows(PUT_TEXT); await files(note, PUT_TEXT); await sleep(1500) }
      if (name === 'redo') { await page.keyboard.press('Control+z'); await shows(PUT_TEXT, false); await files(note, PUT_TEXT, false); await sleep(1500) }
      const act = name === 'insert' ? await askInsert() : name === 'typed' ? () => type(word) : () => page.keyboard.press(name === 'undo' ? 'Control+z' : 'Control+Shift+Z')
      // One such save goes through, so that the change itself finds no statistics to write first and does not wait for the held look.
      await page.evaluate(() => window.__quietSave()); await sleep(700)
      reads('hold')
      await page.evaluate(() => window.__quietSave())
      await sleep(200)
      await act()
      await shows(word.trim(), there)
      await sleep(format === 'fanote' ? 1200 : 700)
      reads('0')
      await sleep(end === 'stay' ? (format === 'fanote' ? 7000 : 2000) : 600)
      const want = name === 'typed' ? '1/0' : there ? '1/1' : '1/0'
      const holds = async (what) => {
        const [file, screen] = [await inFile(note), await shown()]
        const text = file.text.includes(word.trim())
        ok(say(what), text === there && screen.includes(word.trim()) === there && file.ink === want, `screen ${screen.includes(word.trim())}, file ${text}, want ${there}; ink ${file.ink}, want ${want}`)
      }
      if (end !== 'stay') {
        if (end === 'close') await page.locator('.note-tab.active button').last().click({ timeout: 5000 })
        else if (end === 'switch') await openFile('Start')
        else {
          if (end === 'quit') await quit(app, page)
          else { app.ending = true; process.kill(-app.child.pid, 'SIGKILL') }
          await stop(app, browser); await start()
        }
        if (end === 'close') ok(say('its tab is gone'), await until(() => page.locator('.note-tab', { hasText: note }).count().then((n) => n === 0), 'the tab goes', 10_000).then(() => true, () => false))
        if (format === 'fanote') await sleep(6000)
        await openFile(note); await sleep(1000)
        await holds('opened again, the newer text is on the screen and in the file')
        continue
      }
      await holds('the newer text is on the screen and in the file')
      if (look) { await page.evaluate(() => window.__quietSave()); await sleep(6000); await holds('LOOK after the next save of the statistics') }
      if (name !== 'typed') {
        // The tab counted as unsaved after that: the next undo or redo was written, but its text never came on the screen.
        await page.locator('.unified-paper .cm-content').first().focus()
        await page.keyboard.press(name === 'undo' ? 'Control+Shift+Z' : 'Control+z')
        // As long as it takes: a key pressed while the step before it still runs waits for that step, and a busy machine is slow.
        await shows(PUT_TEXT, !there).catch(() => {})
        ok(say('the next key reaches the page'), (await shown()).includes(PUT_TEXT) === !there, `screen ${(await shown()).includes(PUT_TEXT)}`)
        await page.keyboard.press(name === 'undo' ? 'Control+z' : 'Control+Shift+Z')
        // It has to come, and then to stay.
        await shows(PUT_TEXT, there).catch(() => {})
        await until(async () => { const { text, ink } = await inFile(note); return text.includes(PUT_TEXT) === there && ink === want }, 'the step is in the file', 40_000, 100).catch(() => {})
        await sleep(3000)
        await holds('and there and back again it is the same')
      }
      await openFile('Start'); await openFile(note)
      await holds('left and opened again')
    }
    if (look) {
      await quit(app, page); await stop(app, browser); await start()
      for (const { name, note } of turns) { await openFile(note); const file = await inFile(note); console.log(`LOOK ${format}, ${name}, after a restart: screen ${JSON.stringify((await shown()).slice(0, 90))}; file ${JSON.stringify(file.text.slice(0, 90))} ink ${file.ink}`) }
    }
    if (ends.includes('quit') && format !== 'fanote') {
      // The other half of the rule: where nothing newer came, the statistics are still written, also by quitting.
      // (A .fanote is not packed again for its statistics alone: electron/fanote-sessions.cjs.)
      for (const [note, own] of [['Gelesen', 'Nur gelesen.'], ['Leerzeilen', 'Eigener Text. Ende'], ...(format === 'famd' ? [['Blatt', 'Text neben dem PDF.']] : [])]) {
        await openFile(note)
        // Spaces and empty lines at the end stay on the screen and are left out in the file: no other text for these saves.
        if (note === 'Leerzeilen') { await type(' Ende'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.keyboard.type('   '); await files(note, 'Ende'); await sleep(1500) }
        const times = [(await inFile(note)).dwell]
        for (let round = 0; round < 2; round += 1) { await sleep(1500); await page.evaluate(() => window.__quietSave()); await sleep(1500); times.push((await inFile(note)).dwell) }
        ok(`${format}, ${note}, only read: every save of the statistics is kept`, times[1] > times[0] && times[2] > times[1], times.join(' -> '))
        await sleep(5000)
        await quit(app, page)
        const { dwell, text, ink } = await inFile(note)
        ok(`${format}, ${note}, only read: the reading time is kept when FaNotes is quit`, dwell - times[2] >= 3000 && text.includes(own) && ink === '1/0', `${times[2]} -> ${dwell} ms, ink ${ink}, text ${text.includes(own)}`)
        await stop(app, browser); await start()
      }
    }
    const copies = fs.readdirSync(profile.vault).filter((entry) => /Konflikt|conflict/iu.test(entry))
    ok(`${format}: no conflict copy`, !copies.length, copies.join(', '))
  } catch (error) {
    console.log(`diagnostics: ${describeApp(app)}`)
    ok(`${format}: ran to its end`, false, error?.stack?.split('\n').slice(0, 4).join(' ') ?? error)
  } finally {
    reads('0')
    await stop(app, browser)
    profile.dispose()
  }
}

for (const format of formats) await run(format)
console.log(`quiet save: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
