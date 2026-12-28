// Real Electron check for notes and PDFs in windows of their own: every way to open one, the same note twice, marks made
// there and typing in the main window seen on the other side, rename, move, trash, a change from outside, bringing it
// back, a restart, closing the main window first, places off the screen, "on top", and memory after 20 windows.
// Needs `vite build` (dist/), xvfb-run, playwright-core, python3 with libXtst (the real drag out of the window).
// FANOTES_POPOUT_SHOTS=<dir> saves screenshots, FANOTES_POPOUT_ONLY=<text> runs only the checks whose title has it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { vaultFiles } from './lib/vault-files.mjs'

const appRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const skip = (why) => { console.log(`note-popout-electron: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, until: plainUntil, dismissNotices, openFile, waitPdfRendered, quit } = flow
const { charBox, findSpan, dragBetween, markedPieces, storedMarks } = await import('./lib/pdf-mark-drag.mjs')
const { plainPdf } = await import('./lib/pdf-mark-fixtures.mjs')
const shots = process.env.FANOTES_POPOUT_SHOTS || ''
/** The longest wait of a case, for its line in the log. */
let longest = { ms: 0, what: '' }
const until = async (test, what, ...rest) => {
  const from = Date.now()
  const say = () => (typeof what === 'function' ? what() : what)
  try { return await plainUntil(test, '', ...rest) } catch (error) {
    if (error.message === 'timed out: ') error.message = `timed out: ${say()}`
    throw error
  } finally { if (Date.now() - from > longest.ms) longest = { ms: Date.now() - from, what: say() } }
}
if (shots) fs.mkdirSync(shots, { recursive: true })

const AT = '2026-12-18T08:00:00.000Z'
const LESEN = `# Lesen\n\nEin erster Absatz mit Energie und Arbeit.\n\nMehr dazu in [[Zweite]] und auf [der Seite](https://example.org/).\n\n## Kapitel zwei\n\n${'Noch ein Satz zum Scrollen.\n\n'.repeat(60)}## Ende\n\nSchluss.\n`
const profile = createProfile('note-popout-')
const inVault = (name) => path.join(profile.vault, name)
const read = (name) => fs.readFileSync(inVault(name), 'utf8')
fs.writeFileSync(inVault('Lesen.md'), LESEN)
fs.writeFileSync(inVault('Zweite.md'), '# Zweite\n\nInhalt der zweiten Notiz.\n')
fs.writeFileSync(inVault('Dritte.md'), '# Dritte\n\nInhalt.\n')
fs.mkdirSync(inVault('Ordner'))
fs.writeFileSync(inVault('Skript.pdf'), await plainPdf())
for (let number = 1; number <= 20; number += 1) fs.writeFileSync(inVault(`Viele ${String(number).padStart(2, '0')}.md`), `# Viele ${number}\n\nText.\n`)

// The stub can hand over late what a note keeps beside its text (see electron-test-stub.cjs).
process.env.FANOTES_TEST_INK_WRITES = '1'
// And the text of a note.
const readDelay = path.join(profile.temporary, 'read-delay')
process.env.FANOTES_TEST_READ_DELAY = readDelay
let app
let browser
let page
const errors = []
const start = async () => {
  app = launch(profile)
  const connected = await connect(app)
  browser = connected.browser
  page = connected.page
  for (const context of browser.contexts()) {
    const watch = (candidate) => candidate.on('pageerror', (error) => errors.push(`${candidate.url().slice(-60)}: ${error}`))
    context.pages().forEach(watch)
    context.on('page', watch)
  }
  await sleep(600)
  await dismissNotices(page)
}
/** Every pop-out window that is showing a note now, by note path. */
const popouts = async () => {
  const pages = browser.contexts().flatMap((context) => context.pages()).filter((candidate) => !candidate.isClosed() && candidate.url().includes('#note-popout='))
  const found = new Map()
  for (const candidate of pages) {
    const name = await candidate.evaluate(() => document.querySelector('.note-popout')?.getAttribute('data-note-path') ?? null).catch(() => null)
    if (name) found.set(name, candidate)
  }
  return found
}
const popout = (name) => until(async () => (await popouts()).get(name), `the window of ${name}`)
const gone = (name) => until(async () => !(await popouts()).has(name), `the window of ${name} closes`)
let windowCount = 0
const command = (...words) => fs.appendFileSync(`${profile.dialogs}.commands`, `${words.join('\t')}\n`)
/** What Electron says about its windows. */
const windows = async () => {
  const number = ++windowCount
  command('windows', number)
  const file = `${profile.dialogs}.windows-${number}`
  await until(() => fs.existsSync(file) && fs.statSync(file).size > 0, 'the list of windows')
  return JSON.parse(fs.readFileSync(file, 'utf8')).filter((win) => /index\.html/u.test(win.url))
}
const windowOf = async (title) => (await windows()).find((win) => win.url.includes('#note-popout=') && win.title === title)
const tabs = () => page.evaluate(() => [...document.querySelectorAll('.note-tab-main > span:first-of-type')].map((node) => node.textContent))
const editorText = (where) => where.evaluate(() => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n'))
const keys = (where, combination) => where.keyboard.press(combination)
const shot = async (where, name) => { if (shots) await where.screenshot({ path: path.join(shots, `${name}.png`) }) }
const clickTool = (where, label) => where.locator(`.note-popout button[aria-label="${label}"]`).click()
const openTab = async (name) => {
  await openFile(page, name)
  await until(async () => (await tabs()).includes(name), `the tab ${name}`)
}
/** An entry of the sidebar's context menu. It stays open while a note that is just opening scrolls to its place. */
const fromSidebar = async (name, entry) => {
  await page.locator('.file-tree__row', { hasText: name }).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: entry }).first().click({ timeout: 4000 })
}
/** The top of the note, on screen to stay: the main window opens a long note at the end of its text. */
const toTop = (where, text) => until(async () => {
  await where.evaluate(() => document.querySelector('.unified-note-view').scrollTo(0, 0))
  await sleep(250)
  return where.evaluate((wanted) => document.querySelector('.unified-note-view').scrollTop === 0 && [...document.querySelectorAll('.cm-line')].some((line) => line.textContent.includes(wanted)), text)
}, `"${text}" at the top`)
/** Every window of its own closed, whatever a check left open. */
const closeAll = async () => {
  // Electron's own list: a window that is still being opened shows no note yet, and is closed as soon as it can be.
  await until(async () => {
    for (const candidate of browser.contexts().flatMap((context) => context.pages())) if (!candidate.isClosed() && candidate.url().includes('#note-popout=')) await candidate.evaluate(() => window.close()).catch(() => undefined)
    return !(await windows()).some((win) => win.url.includes('#note-popout='))
  }, 'no window of its own')
  await sleep(250)
}
const selectWord = async (where, word) => {
  const box = await where.evaluate((needle) => {
    const walker = document.createTreeWalker(document.querySelector('.cm-content'), NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(needle)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + needle.length)
      const rect = range.getBoundingClientRect()
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 }
    }
    return null
  }, word)
  assert.ok(box, `"${word}" is on screen`)
  await where.mouse.dblclick((box.left + box.right) / 2, box.y)
}
const highlighted = (where) => where.evaluate(() => [...document.querySelectorAll('.cm-content mark, .cm-content [class*="mark"], .cm-content [class*="highlight"]')].map((node) => node.textContent))
const noConflictCopies = () => {
  const extra = vaultFiles(profile.vault, { hidden: true, folders: true }).filter((name) => /konflikt|conflict|kopie/iu.test(name))
  assert.deepEqual(extra, [])
}

/** What is there when a case fails: the windows as Electron has them, what each one shows, the tabs. */
const present = async () => {
  const list = await windows().catch((error) => String(error))
  const pages = browser.contexts().flatMap((context) => context.pages()).filter((candidate) => !candidate.isClosed() && candidate.url().includes('#note-popout='))
  const shown = await Promise.all(pages.map((candidate) => candidate.evaluate(() => ({ title: document.title, note: document.querySelector('.note-popout')?.getAttribute('data-note-path') ?? null, state: document.readyState, age: Math.round(performance.now()) })).catch((error) => String(error).split('\n')[0])))
  return JSON.stringify({ windows: Array.isArray(list) ? list.map(({ title, url, focused, bounds }) => ({ title, own: url.includes('#note-popout='), focused, bounds })) : list, shown, tabs: await tabs().catch(() => null), errors: errors.slice(-3) })
}

const only = process.env.FANOTES_POPOUT_ONLY || ''
const check = async (title, body) => {
  if (only && !title.includes(only) && !title.startsWith('*')) return
  const before = errors.length
  const from = Date.now()
  longest = { ms: 0, what: '' }
  const numbers = () => `(${((Date.now() - from) / 1000).toFixed(1)} s, longest wait ${(longest.ms / 1000).toFixed(1)} s: ${longest.what}; load ${os.loadavg()[0].toFixed(1)} on ${os.cpus().length} cores)`
  try {
    await body()
    assert.deepEqual(errors.slice(before), [], 'errors in a window')
    console.log(`PASS ${title} ${numbers()}`)
  } catch (error) {
    console.log(`FAIL ${title} ${numbers()}\n${error.stack}\n  there: ${await present()}`)
    process.exitCode = 1
    if (shots) {
      await page.screenshot({ path: path.join(shots, `fail-${title.replace(/\W+/gu, '-').slice(0, 40)}.png`) }).catch(() => undefined)
      for (const [name, win] of await popouts().catch(() => [])) await win.screenshot({ path: path.join(shots, `fail-window-${name.replace(/\W+/gu, '-')}.png`) }).catch(() => undefined)
    }
  }
}

try {
  await start()

  await check('from the tab menu: the note moves into its own window', async () => {
    await openTab('Zweite')
    await openTab('Lesen')
    await page.locator('.note-tab', { hasText: 'Lesen' }).click({ button: 'right' })
    await page.locator('.tab-context-menu button', { hasText: 'In eigenem Fenster öffnen' }).click()
    const win = await popout('Lesen.md')
    await win.waitForSelector('.cm-line')
    await until(async () => !(await tabs()).includes('Lesen'), 'the tab leaves the tab bar')
    assert.match(await editorText(win), /Energie und Arbeit/u)
    assert.equal(await win.locator('.file-tree, .note-tab, .sidebar').count(), 0)
    assert.equal(await win.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    await shot(win, 'note-light')
    await shot(page, 'main-without-the-tab')
  })

  await check('the same note twice: its window comes to the front, no second one', async () => {
    const win = await popout('Lesen.md')
    await win.waitForSelector('.cm-line')
    await fromSidebar('Lesen', 'In eigenem Fenster öffnen')
    await until(async () => (await windowOf('Lesen'))?.focused, 'the window is in front')
    assert.equal((await windows()).filter((entry) => entry.url.includes('#note-popout=')).length, 1)
  })

  await check('opened in the main window too: typing shows in the other window, and nothing is lost', async () => {
    const win = await popout('Lesen.md')
    await openTab('Lesen')
    await toTop(page, 'Ein erster Absatz')
    await page.locator('.cm-line', { hasText: 'Ein erster Absatz' }).click()
    await keys(page, 'End')
    await page.keyboard.type(' Getippt im Hauptfenster.')
    await until(async () => /Getippt im Hauptfenster\./u.test(await editorText(win)), 'the typed words arrive', 4000)
    await until(() => /Getippt im Hauptfenster\./u.test(read('Lesen.md')), 'autosave')
    noConflictCopies()
  })

  await check('a word marked in the window is marked in the main window and in the file', async () => {
    const win = await popout('Lesen.md')
    await toTop(win, 'Ein erster Absatz')
    await selectWord(win, 'Energie')
    await clickTool(win, 'Auswahl markieren')
    await until(() => /==Energie==/u.test(read('Lesen.md')) || /<mark[^>]*>Energie<\/mark>/u.test(read('Lesen.md')), 'the mark is saved')
    for (const where of [win, page]) await until(async () => (await highlighted(where)).includes('Energie'), 'the mark shows')
    await shot(win, 'note-marked')
    // Again takes it off, with the keyboard.
    await selectWord(win, 'Energie')
    await keys(win, 'Control+Shift+H')
    await until(() => !/==Energie==|<mark/u.test(read('Lesen.md')), 'the mark is off')
    assert.match(read('Lesen.md'), /Getippt im Hauptfenster\./u)
    noConflictCopies()
  })

  await check('typing while the window marks: both edits stay', async () => {
    const win = await popout('Lesen.md')
    await page.locator('.cm-line', { hasText: 'Getippt im Hauptfenster' }).click()
    await keys(page, 'End')
    const typing = page.keyboard.type(' Und noch viel mehr Text, der gleichzeitig entsteht.', { delay: 25 })
    for (let round = 0; round < 6; round += 1) {
      await selectWord(win, 'Arbeit').catch(() => undefined)
      await keys(win, 'Control+Shift+H')
      await sleep(150)
    }
    await typing
    await until(() => /Und noch viel mehr Text, der gleichzeitig entsteht\./u.test(read('Lesen.md')), 'every typed word is saved')
    // Each window draws only the lines it shows: the edited line is compared.
    const edited = async (where) => (await editorText(where)).split('\n').find((line) => line.includes('Ein erster Absatz'))
    const onDisk = () => read('Lesen.md').split('\n').find((line) => line.includes('Ein erster Absatz')).replace(/==|<\/?mark[^>]*>/gu, '')
    await until(async () => { const line = (await edited(win))?.replace(/==/gu, ''); return line && line === (await edited(page))?.replace(/==/gu, '') && line === onDisk() }, 'both windows and the file have the same line')
    noConflictCopies()
  })

  await check('nothing can be typed, pasted or deleted in the window', async () => {
    const win = await popout('Lesen.md')
    const before = read('Lesen.md')
    await win.locator('.cm-line', { hasText: 'Ein erster Absatz' }).click()
    await win.keyboard.type('xyz')
    for (const combination of ['Backspace', 'Enter', 'Control+V', 'Control+X', 'Control+Z', 'Control+B', 'Tab']) await keys(win, combination)
    await sleep(900)
    assert.equal(read('Lesen.md'), before)
    assert.ok(!/xyz/u.test(await editorText(win)))
  })

  await check('search, zoom and links in the window', async () => {
    const win = await popout('Lesen.md')
    await keys(win, 'Control+F')
    await win.locator('.fanotes-find input').first().fill('Schluss')
    await until(async () => /1/u.test(await win.locator('.fanotes-find').innerText()), 'the hit is counted')
    await shot(win, 'note-search')
    await keys(win, 'Escape')
    const zoom = () => win.locator('.note-popout-zoom').innerText()
    const before = await zoom()
    await clickTool(win, 'Vergrößern')
    await until(async () => (await zoom()) !== before, 'the zoom changes')
    await win.locator('.note-popout-zoom').click()
    await until(async () => (await zoom()) === '100 %', 'back to 100 %')
    await toTop(win, 'Ein erster Absatz')
    await win.locator('.cm-content a, .cm-content [class*="link"]', { hasText: 'der Seite' }).first().click({ modifiers: ['Control'] })
    await until(() => fs.existsSync(profile.external) && /example\.org/u.test(fs.readFileSync(profile.external, 'utf8')), 'the web address opens outside')
    await win.locator('.cm-content a, .cm-content [class*="link"]', { hasText: 'Zweite' }).first().click({ modifiers: ['Control'] })
    await until(() => page.evaluate(() => document.querySelector('.note-tab.active')?.textContent.includes('Zweite')), 'the linked note opens in the main window')
  })

  await check('closed in the main window the note goes on in its own, and the button brings it back', async () => {
    const win = await popout('Lesen.md')
    await openTab('Lesen')
    // Its tab was there before: closed while the note is still being opened, it would come back with the note.
    await until(() => page.evaluate(() => { const tab = document.querySelector('.note-tab.active'); return tab?.textContent.includes('Lesen') && !tab.classList.contains('is-preview') }), 'Lesen is on the screen')
    await page.locator('.note-tab', { hasText: 'Lesen' }).locator('.tab-close').click()
    await until(async () => !(await tabs()).includes('Lesen'), 'the tab is closed')
    assert.ok((await popouts()).has('Lesen.md'))
    await clickTool(win, 'Zurück ins Hauptfenster')
    await gone('Lesen.md')
    await until(() => page.evaluate(() => document.querySelector('.note-tab.active')?.textContent.includes('Lesen')), 'the note is open in the main window')
  })

  await check('by keyboard and from the "..." menu', async () => {
    await openTab('Lesen')
    await page.locator('.cm-content').first().click()
    await keys(page, 'Control+Shift+O')
    const win = await popout('Lesen.md')
    // The window is gone before the keys are up again.
    await keys(win, 'Control+Shift+O').catch((error) => { if (!/closed/u.test(error.message)) throw error })
    await gone('Lesen.md')
    await until(async () => (await tabs()).includes('Lesen'), 'the tab is back')
    await page.locator('button[aria-label="Weitere Notizaktionen"]').click()
    await page.locator('.editor-more-menu button', { hasText: 'In eigenem Fenster öffnen' }).first().click()
    await popout('Lesen.md')
    await closeAll()
    assert.ok(!(await tabs()).includes('Lesen'), 'a closed window closes the note')
    await keys(page, 'Control+Shift+T')
    await until(async () => (await tabs()).includes('Lesen'), 'the closed note can be opened again')
  })

  await check('a tab dragged out of the window (the real mouse)', async () => {
    await openTab('Dritte')
    // A window is placed by its title, and that of the main window changes to the new note some 0.2 to 0.6 s after its tab is there.
    // Asked for with the old one the window stays where it is and the mouse misses the tab: so until it stands in the corner.
    const placed = await until(async () => {
      const { title, bounds } = (await windows()).find((win) => !win.url.includes('#'))
      if (bounds.x === 0 && bounds.y === 0 && bounds.height === 900) return bounds
      command('bounds', title, 0, 0, 900, 900)
      await sleep(200)
      return null
    }, 'the main window is in the corner')
    await until(() => page.evaluate(({ width, height }) => innerWidth === width && innerHeight === height, placed), 'the page has the size of its window')
    await sleep(300)
    const box = await page.locator('.note-tab', { hasText: 'Dritte' }).boundingBox()
    // The app's X display: xvfb-run picks a free one.
    command('display')
    const displayFile = `${profile.dialogs}.display`
    await until(() => fs.existsSync(displayFile) && fs.statSync(displayFile).size > 0, 'the X display')
    const env = JSON.parse(fs.readFileSync(displayFile, 'utf8'))
    // What the page saw of the drag tells a mouse that did not arrive from a drop that was not taken.
    await page.evaluate(() => {
      window.dragSeen = []
      for (const type of ['mousedown', 'dragstart', 'dragend']) window.addEventListener(type, (event) => window.dragSeen.push(`${type} ${event.screenX},${event.screenY} ${event.dataTransfer?.dropEffect ?? ''}`), true)
    })
    const drag = (to) => {
      const [x, y] = [Math.round(box.x + 40), Math.round(box.y + box.height / 2)]
      const steps = Array.from({ length: 12 }, (_, index) => `move ${Math.round(x + (to[0] - x) * (index + 1) / 12)} ${Math.round(y + (to[1] - y) * (index + 1) / 12)}\nsleep 60`)
      const done = spawnSync('python3', [path.join(appRoot, 'scripts', 'lib', 'x-mouse.py')], { env: { ...process.env, ...env }, input: [`move ${x} ${y}`, 'sleep 100', 'down', 'sleep 150', `move ${x + 6} ${y}`, 'sleep 60', ...steps, 'sleep 600', 'up', ''].join('\n'), encoding: 'utf8' })
      assert.equal(done.status, 0, done.stderr)
    }
    // Let go inside the window nothing happens.
    drag([450, 600])
    await sleep(900)
    assert.equal((await popouts()).size, 0)
    const inside = await page.evaluate(() => window.dragSeen.splice(0))
    assert.ok(inside.some((entry) => entry.startsWith('dragstart')), `the tab was dragged at all (seen: ${JSON.stringify(inside)})`)
    drag([1200, 500])
    await popout('Dritte.md').catch(async (error) => {
      throw new Error(`${error.message}; seen: ${JSON.stringify(await page.evaluate(() => window.dragSeen))}; drop point ${JSON.stringify(await page.evaluate(() => window.fanotes.notePopout.dropPoint()))}; windows ${JSON.stringify(await windows())}`)
    })
    const { bounds } = await windowOf('Dritte')
    assert.ok(bounds.x < 1200 && bounds.x + bounds.width > 1200, `it opens where the tab was dropped (${JSON.stringify(bounds)})`)
    await closeAll()
  })

  await check('a PDF: mark in its window, handwriting drawn elsewhere shows there', async () => {
    await openTab('Skript')
    await waitPdfRendered(page)
    await page.locator('.note-tab', { hasText: 'Skript' }).click({ button: 'right' })
    await page.locator('.tab-context-menu button', { hasText: 'In eigenem Fenster öffnen' }).click()
    const win = await popout('Skript.pdf')
    await waitPdfRendered(win)
    const word = await until(() => findSpan(win, 1, 'Energie').catch(() => null), 'the text layer')
    await sleep(900)
    await dragBetween(win, await charBox(win, 1, word.index, word.at, word.at + 1), await charBox(win, 1, word.index, word.at + 6, word.at + 7))
    await win.locator('button[aria-label="Auswahl markieren"]').first().click()
    await until(() => fs.existsSync(inVault('Skript.famd')) && storedMarks(fs, inVault('Skript.famd')).length === 1, 'the mark is in the file')
    await until(async () => (await markedPieces(win, 1)).join('') === 'Energie', 'the mark shows in the window')
    await shot(win, 'pdf-light')
    const stroke = { id: 'popout-stroke', color: '#d03030', baseWidth: 5, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 40 }, (_, step) => ({ x: 0.15 + step * 0.015, y: 0.2, t: step * 8, pressure: 0.5 })) }
    const draw = (strokes) => page.evaluate((payload) => window.fanotes.saveDrawing(payload), { id: 'popout-ink', title: 'Handschrift', noteRelativePath: 'Skript.pdf', drawingJson: JSON.stringify({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 820, sourceHeight: 1160, createdAt: AT, updatedAt: AT, strokes }) })
    const red = () => win.evaluate(() => {
      let count = 0
      for (const canvas of document.querySelectorAll('.lw-drawing-board canvas')) {
        if (!canvas.width || !canvas.height) continue
        const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
        for (let at = 0; at < data.length; at += 4) if (data[at + 3] > 120 && data[at] > 170 && data[at + 1] < 90 && data[at + 2] < 90) count += 1
      }
      return count
    }).catch(() => 0)
    await draw([stroke])
    const first = await until(red, 'the first stroke shows', 20_000)
    await draw([stroke, { ...stroke, id: 'popout-stroke-2', points: stroke.points.map((point) => ({ ...point, y: 0.3 })) }])
    await until(async () => (await red()) > first * 1.5, 'the second stroke shows without a reload')
    await shot(win, 'pdf-ink')
    // The window only shows the ink: what is in the file stays exactly that.
    await sleep(1500)
    assert.equal((read('Skript.famd').match(/popout-stroke/gu) ?? []).length, 2)
    assert.equal(storedMarks(fs, inVault('Skript.famd')).length, 1)
  })

  await check('narrow: 360 px wide, every control reachable', async () => {
    const win = await popout('Skript.pdf')
    const before = (await windowOf('Skript')).bounds
    command('bounds', 'Skript', before.x, before.y, 200, 640)
    await until(async () => (await windowOf('Skript')).bounds.width === 360, 'it stops at 360 px')
    await sleep(900)
    for (const label of ['Im Hauptfenster bearbeiten', 'Im Vordergrund halten', 'Zurück ins Hauptfenster']) {
      const box = await win.locator(`button[aria-label="${label}"]`).boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= 360, label)
    }
    assert.equal(await win.evaluate(() => document.documentElement.scrollWidth), 360)
    // Nothing in the row covers something else or is cut off.
    const row = await win.evaluate(() => {
      const all = [...document.querySelectorAll('.note-popout-bar :is(button, input, .pdf-note-pager > span)')].map((node) => [node.getAttribute('aria-label') ?? node.textContent, node.getBoundingClientRect()]).filter(([, box]) => box.width > 0)
      return all.map(([name, box]) => ({ name, left: Math.round(box.left), right: Math.round(box.right) })).sort((a, b) => a.left - b.left)
    })
    for (const [index, item] of row.entries()) assert.ok(item.left >= (row[index - 1]?.right ?? 0) - 1 && item.right <= 360, `${item.name} has its own place: ${JSON.stringify(row)}`)
    await shot(win, 'pdf-narrow')
  })

  await check('"on top" and the place are remembered; a place off the screen comes back onto it', async () => {
    const win = await popout('Skript.pdf')
    await clickTool(win, 'Im Vordergrund halten')
    await until(async () => (await windowOf('Skript')).onTop, 'on top')
    command('bounds', 'Skript', 500, 120, 480, 600)
    await sleep(900)
    await closeAll()
    await fromSidebar('Skript', 'In eigenem Fenster öffnen')
    await popout('Skript.pdf')
    const again = await windowOf('Skript')
    assert.deepEqual(again.bounds, { x: 500, y: 120, width: 480, height: 600 })
    assert.equal(again.onTop, true)
    await closeAll()
    const file = path.join(profile.userData, 'note-windows.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.ok(!JSON.stringify(stored).includes('Skript'))
  })

  await check('rename and move while it is open: the window follows, later marks land in the new file', async () => {
    await openTab('Lesen')
    await keys(page, 'Control+Shift+O')
    const win = await popout('Lesen.md')
    await win.waitForSelector('.cm-line')
    await fromSidebar('Lesen', 'Umbenennen')
    await page.keyboard.press('Control+A')
    await page.keyboard.type('Gelesen')
    await page.keyboard.press('Enter')
    await popout('Gelesen.md')
    assert.equal((await windowOf('Gelesen'))?.title, 'Gelesen')
    assert.ok(!fs.existsSync(inVault('Lesen.md')))
    await fromSidebar('Gelesen', 'Verschieben nach')
    await page.locator('.move-to-dialog__list [role="option"]', { hasText: 'Ordner' }).first().click()
    await popout('Ordner/Gelesen.md')
    await toTop(win, 'Ein erster Absatz')
    await selectWord(win, 'Energie')
    await keys(win, 'Control+Shift+H')
    await until(() => /==Energie==|<mark/u.test(read('Ordner/Gelesen.md')), 'the mark is in the moved file')
    assert.ok(!fs.existsSync(inVault('Lesen.md')) && !fs.existsSync(inVault('Gelesen.md')))
    noConflictCopies()
    // Another program renames it: the window follows, as the tab does.
    await sleep(1500)
    fs.renameSync(inVault('Ordner/Gelesen.md'), inVault('Ordner/Anders.md'))
    await popout('Ordner/Anders.md')
    await sleep(1500)
    fs.renameSync(inVault('Ordner/Anders.md'), inVault('Ordner/Gelesen.md'))
    await popout('Ordner/Gelesen.md')
    // Moved outside in the moment the app refreshes its own list: the watcher then never reports the move.
    await sleep(1500)
    await page.locator('.file-tree__row', { hasText: 'Dritte' }).first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('Vierte')
    fs.renameSync(inVault('Ordner/Gelesen.md'), inVault('Ordner/Unbemerkt.md'))
    const movedAt = Date.now()
    await page.keyboard.press('Enter')
    await popout('Ordner/Unbemerkt.md')
    console.log(`  a move during the app's own refresh is followed after ${Date.now() - movedAt} ms`)
    await sleep(1500)
    fs.renameSync(inVault('Ordner/Unbemerkt.md'), inVault('Ordner/Gelesen.md'))
    await popout('Ordner/Gelesen.md')
    noConflictCopies()
  })

  await check('a newer file from outside (as the sync writes it) shows in the window', async () => {
    const win = await popout('Ordner/Gelesen.md')
    fs.writeFileSync(inVault('Ordner/Gelesen.md'), read('Ordner/Gelesen.md').replace('Ein erster Absatz', 'Vom anderen Gerät: ein Absatz'))
    await until(async () => /Vom anderen Gerät/u.test(await editorText(win)), 'the new text shows', 20_000)
    await sleep(1200)
    assert.match(read('Ordner/Gelesen.md'), /Vom anderen Gerät/u)
    noConflictCopies()
  })

  await check('in the trash: its window closes, and undo brings the note back', async () => {
    await openFile(page, 'Gelesen', 'Ordner').catch(() => undefined)
    await fromSidebar('Gelesen', /Papierkorb|Löschen/u)
    await page.locator('.confirm-dialog button.danger-button, [role="alertdialog"] button, [role="dialog"] button', { hasText: /Papierkorb|Löschen|Verschieben/u }).first().click({ timeout: 2000 }).catch(() => undefined)
    await gone('Ordner/Gelesen.md')
    assert.ok(!fs.existsSync(inVault('Ordner/Gelesen.md')))
    await page.locator('.toast button', { hasText: /Rückgängig/u }).first().click()
    await until(() => fs.existsSync(inVault('Ordner/Gelesen.md')), 'undo')
    assert.match(read('Ordner/Gelesen.md'), /Vom anderen Gerät/u)
  })

  await check('a note opened while a tab is closing stays on the screen, and what is typed goes into it', async () => {
    const active = () => page.evaluate(() => document.querySelector('.note-tab.active')?.textContent ?? '')
    const slow = path.join(profile.configHome, 'ink-writes.json')
    for (const [round, combination] of ['Control+W', 'Control+Shift+O'].entries()) {
      let met = false
      for (let attempt = 0; attempt < 6 && !met; attempt += 1) {
        await closeAll()
        for (let left = 0; left < 12 && (await tabs()).length; left += 1) { await keys(page, 'Control+W'); await sleep(300) }
        // The third tab closes, the second one would take over, and the first one is what the user clicks.
        for (const name of ['Zweite', 'Viele 01', 'Skript']) await openTab(name)
        await until(async () => (await active()).includes('Skript'), 'Skript is active')
        await sleep(400)
        const third = read('Viele 01.md')
        const word = `Runde${round}${attempt}abcdefghijklmnopqrstuvwxyz`
        // The neighbour is slow to get ready, as on a busy computer: the app waits for it before the closed tab goes.
        fs.writeFileSync(slow, JSON.stringify({ companion: 3000, of: 'Viele 01' }))
        await keys(page, combination)
        met = await page.evaluate((wait) => new Promise((done) => {
          const names = () => [...document.querySelectorAll('.note-tab')].map((tab) => tab.textContent)
          setTimeout(() => {
            ;[...document.querySelectorAll('.note-tab-main')].find((tab) => tab.textContent.includes('Zweite')).click()
            const end = performance.now() + 1500
            const look = setInterval(() => {
              const there = document.querySelector('.note-tab.active')?.textContent.includes('Zweite')
              // Zweite is on the screen, and the tab being closed is still there: the moment this check is about.
              if (there || performance.now() > end) { clearInterval(look); done(Boolean(there) && names().some((name) => name.includes('Skript'))) }
            }, 5)
          }, wait)
        }), 40 + attempt * 50)
        const line = page.locator('.cm-line', { hasText: 'Inhalt der zweiten Notiz' })
        await line.click({ timeout: 5000 })
        await keys(page, 'End')
        await page.keyboard.type(word, { delay: 25 })
        await until(async () => !(await tabs()).includes('Skript'), 'the closed tab goes')
        assert.match(await active(), /Zweite/u, `${combination}: the opened note is still on the screen`)
        await until(() => read('Zweite.md').includes(word), `${combination}: all that was typed is in the opened note`)
        assert.equal(read('Viele 01.md'), third, `${combination}: nothing of it is in the other note`)
        fs.rmSync(slow)
      }
      assert.ok(met, `${combination}: the note was opened while the tab was closing`)
    }
    // The neighbour itself is closed while the app waits for it: the next one takes over, with its text.
    for (let left = 0; left < 12 && (await tabs()).length; left += 1) { await keys(page, 'Control+W'); await sleep(300) }
    for (const name of ['Zweite', 'Viele 01', 'Skript']) await openTab(name)
    await until(async () => (await active()).includes('Skript'), 'Skript is active')
    await sleep(400)
    fs.writeFileSync(slow, JSON.stringify({ companion: 3000, of: 'Viele 01' }))
    await keys(page, 'Control+W')
    await page.evaluate(() => [...document.querySelectorAll('.note-tab')].find((tab) => tab.textContent.includes('Viele 01')).querySelector('.tab-close').click())
    await until(async () => (await tabs()).join() === 'Zweite', 'both tabs are closed')
    await until(async () => /Zweite/u.test(await active()) && /Inhalt der zweiten Notiz/u.test(await editorText(page)), 'the note that is left is on the screen', 5000)
    fs.rmSync(slow)
    await closeAll()
    noConflictCopies()
  })

  await check('* after a restart the windows are back; closing the main window first loses nothing', async () => {
    await closeAll()
    await openTab('Skript')
    await keys(page, 'Control+Shift+O')
    await popout('Skript.pdf')
    await openTab('Zweite')
    await keys(page, 'Control+Shift+O')
    const second = await popout('Zweite.md')
    await second.waitForSelector('.cm-line')
    await openTab('Zweite')
    await page.locator('.cm-line', { hasText: 'Inhalt der zweiten Notiz' }).click()
    await keys(page, 'End')
    await page.keyboard.type(' Zuletzt getippt.')
    // The X of the main window right after the last key, with both other windows open.
    app.ending = true
    command('close')
    await until(() => app.child.exitCode !== null, 'the app ends', 20_000)
    await stop(app, browser)
    assert.match(read('Zweite.md'), /Zuletzt getippt\./u)
    noConflictCopies()
    // The screen the windows were on is gone.
    const file = path.join(profile.userData, 'note-windows.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const place of Object.values(stored.items)) Object.assign(place, { x: 4000, y: 3000 })
    fs.writeFileSync(file, JSON.stringify(stored))
    await start()
    await popout('Skript.pdf')
    const back = await popout('Zweite.md')
    await until(async () => /Zuletzt getippt\./u.test(await editorText(back)), 'the text is there')
    for (const title of ['Skript', 'Zweite']) {
      const { bounds } = await windowOf(title)
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1440 && bounds.y + bounds.height <= 1000, `${title} is on the screen: ${JSON.stringify(bounds)}`)
    }
    assert.ok((await tabs()).includes('Zweite') && !(await tabs()).includes('Skript'), 'in the tab bar as before')
    await quit(app, page)
    await stop(app, browser)
    await start()
    for (const name of ['Skript.pdf', 'Zweite.md']) assert.ok(await popout(name), 'and after a second start')
    // Closed again while the windows are still coming back: the one that was not there yet is not forgotten.
    await quit(app, page)
    await stop(app, browser)
    fs.writeFileSync(readDelay, 'hold Skript')
    await start()
    await popout('Zweite.md')
    // The list of windows is written 250 ms after a change.
    await sleep(900)
    assert.ok(!(await popouts()).has('Skript.pdf'), 'Skript.pdf is still being read')
    await quit(app, page)
    await stop(app, browser)
    fs.rmSync(readDelay)
    await start()
    for (const name of ['Zweite.md', 'Skript.pdf']) assert.ok(await popout(name), 'after a start that was cut short')
    await closeAll()
  })

  await check('dark theme, live from the settings', async () => {
    await openTab('Skript')
    await keys(page, 'Control+Shift+O')
    const pdf = await popout('Skript.pdf')
    await waitPdfRendered(pdf)
    await openTab('Gelesen').catch(() => openFile(page, 'Gelesen', 'Ordner'))
    await keys(page, 'Control+Shift+O')
    const note = await popout('Ordner/Gelesen.md')
    await note.waitForSelector('.cm-line')
    const dark = () => pdf.evaluate(() => document.documentElement.dataset.theme)
    for (const [label, theme] of [['Dunkel', 'dark'], ['Hell', 'light'], ['Dunkel', 'dark']]) {
      await keys(page, 'Control+,')
      await page.locator('.theme-choice', { hasText: label }).first().click()
      await until(async () => (await dark()) === theme, `theme ${theme} reaches the open windows`)
      await keys(page, 'Escape')
      await page.locator('.theme-choice').first().waitFor({ state: 'hidden' })
    }
    await shot(pdf, 'pdf-dark')
    await shot(note, 'note-dark')
    await closeAll()
  })

  await check('memory: 20 windows opened and closed', async () => {
    const processes = () => {
      const all = new Map(fs.readdirSync('/proc').filter((name) => /^\d+$/u.test(name)).flatMap((pid) => {
        try {
          const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
          const parent = /^PPid:\s+(\d+)/mu.exec(status)[1]
          // Pss counts shared pages once.
          const pss = Number(/^Pss:\s+(\d+)/mu.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0)
          return [[pid, { parent, pss, renderer: /--type=renderer/u.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')), reader: /fanotes-ocr$/u.test(fs.readlinkSync(`/proc/${pid}/exe`)) }]]
        } catch { return [] }
      }))
      const mine = new Set([String(app.child.pid)])
      for (let grew = true; grew;) { grew = false; for (const [pid, { parent }] of all) if (mine.has(parent) && !mine.has(pid)) { mine.add(pid); grew = true } }
      // The program that reads handwriting is not part of a window, and ends by itself some time after its last page.
      const counted = [...mine].map((pid) => all.get(pid)).filter((entry) => entry && !entry.reader)
      return { count: counted.length, renderers: counted.filter((entry) => entry.renderer).length, megabytes: Math.round(counted.reduce((sum, entry) => sum + entry.pss, 0) / 1024) }
    }
    // Closed windows' processes are gone, and what the main window no longer needs is collected: that alone is waited for, not a time.
    const collect = async () => { const session = await page.context().newCDPSession(page); await session.send('HeapProfiler.collectGarbage'); await session.detach() }
    const settle = async () => {
      await until(() => processes().renderers <= alone, `no renderer besides the ${alone} of before is left`)
      const last = []
      return until(async () => {
        await collect()
        last.push(processes())
        const megabytes = last.slice(-4).map((entry) => entry.megabytes)
        return megabytes.length === 4 && Math.max(...megabytes) - Math.min(...megabytes) <= 5 ? last.at(-1) : null
      }, () => `the memory stands still: ${last.map((entry) => entry.megabytes).join(', ')} MB`, 30_000, 500)
    }
    // The app reads handwriting for the search once, after some seconds without a key or click; that loads its models (150 MB
    // and more) into the main window and a program of its own. Here it is the stroke in Skript.pdf: read before the first
    // measurement, or it would count for the windows.
    if (fs.existsSync(inVault('Skript.famd')) && /popout-stroke/u.test(read('Skript.famd'))) {
      const readings = path.join(profile.userData, 'ink-readings')
      await until(() => fs.existsSync(readings) && fs.readdirSync(readings).some((name) => name.endsWith('.txt')), 'the handwriting is read for the search', 90_000, 500)
    }
    const alone = processes().renderers
    const openAll = async () => {
      for (let number = 1; number <= 20; number += 1) {
        const name = `Viele ${String(number).padStart(2, '0')}`
        await fromSidebar(name, 'In eigenem Fenster öffnen')
        await (await popout(`${name}.md`)).waitForSelector('.cm-line')
      }
    }
    // The first round loads what stays loaded (the editor's files, the GPU process).
    await openAll(); await closeAll()
    const before = await settle()
    await openAll()
    const open = processes()
    assert.equal((await popouts()).size, 20)
    await closeAll()
    const after = await settle()
    console.log(`  memory: ${before.megabytes} MB, with 20 windows ${open.megabytes} MB, after closing them ${after.megabytes} MB (processes ${before.count} / ${open.count} / ${after.count})`)
    assert.ok(after.count <= before.count + 1, 'no renderer is left over')
    assert.ok(after.megabytes <= before.megabytes + 80, 'the memory is given back')
  })
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(process.exitCode ? 'note-popout-electron: FAILED' : 'note-popout-electron: ok')
