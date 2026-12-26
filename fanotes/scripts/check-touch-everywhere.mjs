// Check: finger touch works everywhere in the desktop app (Electron on Windows
// and Linux, laptops with a touch screen).
// Part 1 (static): Electron does not switch touch off, and the touch layer is wired in.
// Part 2 (real Chromium, real touch input through CDP Input.dispatchTouchEvent,
// skipped with FANOTES_SKIP_BROWSER=1 or when no browser exists): taps, long
// presses, drags and finger text selection on the main surfaces. The pen must
// still draw and a resting palm must still be rejected.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer as createNetServer } from 'node:net'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(join(root, file), 'utf8')

// ---- Part 1: static ---------------------------------------------------------
const preflight = read('electron/startup-preflight.cjs')
const main = read('electron/main.cjs')
for (const text of [preflight, main]) {
  assert.ok(!/appendSwitch\(\s*['"]touch-events['"]\s*,\s*['"]disabled['"]/u.test(text), 'touch events must not be disabled')
  assert.ok(!/appendSwitch\(\s*['"]disable-touch/u.test(text), 'no disable-touch* switch')
  assert.ok(!/(?:disable|enable)-features[^\n]*(?:Touch|Pointer)/u.test(text.replace(/\/\/.*$/gmu, '')), 'no touch/pointer feature may be switched off')
}
assert.ok(/commandLine\.appendSwitch\('ozone-platform', 'x11'\)/u.test(preflight) || /--ozone-platform=x11/u.test(readFileSync(join(root, 'electron', 'display-mode.cjs'), 'utf8')), 'Linux starts on X11/XWayland unless Hyprland without a pen picks native Wayland; X11 is where XInput2 delivers touch')
const mainWindow = main.slice(main.indexOf('mainWindow = new BrowserWindow('), main.indexOf('mainWindow = new BrowserWindow(') + 1500)
assert.ok(!/transparent:\s*true/u.test(mainWindow), 'a transparent window would not receive touch on Windows')
assert.ok(!/-webkit-app-region/u.test(read('src/styles.css')), 'drag regions swallow touch')
const entry = read('src/main.tsx')
assert.ok(entry.includes("import './touch.css'") && entry.includes('installTouchInput()'), 'main.tsx installs the touch layer')
assert.ok(read('src/components/MarkdownEditor.tsx').includes('touchSelection,'), 'the editor has finger selection')
// The page has no clipboard permission, so the touch menu needs the main process for Cut, Copy and Paste.
assert.ok(read('electron/preload.cjs').includes('editCommand: (command) => invoke(CHANNELS.editCommand, command)'), 'preload exposes editCommand')
for (const command of ['cut', 'copy', 'paste']) assert.ok(main.includes(`event.sender.${command}()`), `main.cjs runs the native ${command} command`)

// ---- Part 2: browser --------------------------------------------------------
const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('static touch checks passed; browser part skipped (no chromium / playwright-core)')
  process.exit(77)
}
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)

const freePort = await new Promise((resolve) => {
  const probe = createNetServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
})
const server = await createServer({
  root,
  appType: 'spa',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: freePort, strictPort: true, fs: { strict: false } },
})
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`

const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
let failed = null
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
  const T = {
    async tap(x, y, hold = 40) { await touch('touchStart', x, y); await page.waitForTimeout(hold); await touch('touchEnd') },
    async press(x, y, ms = 750) { await T.tap(x, y, ms) },
    async drag(x1, y1, x2, y2, { hold = 0, steps = 12, meanwhile = null } = {}) {
      await touch('touchStart', x1, y1)
      if (hold) await page.waitForTimeout(hold)
      for (let i = 1; i <= steps; i += 1) { await touch('touchMove', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps); await meanwhile?.(i); await page.waitForTimeout(16) }
      await touch('touchEnd')
    },
    // One finger through several corners without lifting.
    async trace(corners, steps = 8) {
      await touch('touchStart', ...corners[0])
      for (let c = 1; c < corners.length; c += 1) {
        const [[x1, y1], [x2, y2]] = [corners[c - 1], corners[c]]
        for (let i = 1; i <= steps; i += 1) { await touch('touchMove', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps); await page.waitForTimeout(16) }
      }
      await touch('touchEnd')
    },
    async center(selector) {
      const locator = page.locator(selector).first()
      await locator.scrollIntoViewIfNeeded()
      const box = await locator.boundingBox()
      assert.ok(box, `${selector} is visible`)
      return { ...box, x: box.x + box.width / 2, y: box.y + box.height / 2 }
    },
    async tapOn(selector, hold) { const c = await T.center(selector); await T.tap(c.x, c.y, hold) },
  }
  const settle = (ms = 350) => page.waitForTimeout(ms)
  const inkPixels = () => page.evaluate(() => {
    let count = 0
    for (const canvas of document.querySelectorAll('canvas.lw-tablet-canvas')) {
      const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
      if (data) for (let i = 3; i < data.length; i += 4) if (data[i]) count += 1
    }
    return count
  })
  // The ink canvas repaints asynchronously after a stroke: wait until the lit-pixel count stops changing (three equal
  // reads in a row) instead of a fixed pause, and return that settled count.
  const settledInkPixels = async (tick) => {
    let last = -1
    let equal = 0
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      await tick?.()
      const now = await inkPixels()
      equal = now === last ? equal + 1 : 0
      if (equal >= 3) return now
      last = now
      await page.waitForTimeout(60)
    }
    throw new Error('the ink canvas never settled')
  }
  const treeNames = () => page.locator('.file-tree__entry-button').allInnerTexts()
  // The tree and the tabs fill in asynchronously after a tap or a load: read them once the list stops changing.
  const settledNames = async (read) => {
    let last = ''
    let equal = 0
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const now = JSON.stringify(await read())
      equal = now === last ? equal + 1 : 0
      if (equal >= 3) return JSON.parse(now)
      last = now
      await page.waitForTimeout(60)
    }
    throw new Error('the list never settled')
  }
  const tabNames = () => page.locator('.note-tab-main').allInnerTexts()
  const hitSize = (selector) => page.evaluate((target) => {
    const element = document.querySelector(target)
    const box = element.getBoundingClientRect()
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    const hits = (x, y) => { const found = document.elementFromPoint(x, y); return Boolean(found && (found === element || element.contains(found))) }
    let w = 0
    let h = 0
    for (let d = 0; d < 60 && hits(cx + d, cy); d += 1) w += 1
    for (let d = 1; d < 60 && hits(cx - d, cy); d += 1) w += 1
    for (let d = 0; d < 60 && hits(cx, cy + d); d += 1) h += 1
    for (let d = 1; d < 60 && hits(cx, cy - d); d += 1) h += 1
    return { w, h }
  }, selector)

  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.locator('.first-run-continue, .file-tree__entry-button').first().waitFor({ timeout: 120_000 })
  assert.equal(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches), true, 'the touch screen is a coarse pointer')
  if (await page.locator('.first-run-continue').count()) await T.tapOn('.first-run-continue')
  await page.locator('.file-tree__entry-button').first().waitFor({ timeout: 60_000 })

  // Navigation: tap expands folders, tap opens a note once (no touch + emulated mouse double fire).
  const expand = async (folder, child) => {
    if (await page.locator(`.file-tree__entry-button:has-text("${child}")`).count()) return
    await T.tapOn(`.file-tree__entry-button:has-text("${folder}")`); await settle()
    assert.ok(await page.locator(`.file-tree__entry-button:has-text("${child}")`).count(), `a tap expands ${folder}`)
  }
  await T.tapOn('.file-tree__entry-button:has-text("Welcome")')
  await page.locator('.note-tab-main:has-text("Welcome")').first().waitFor({ timeout: 15_000 })
  assert.deepEqual((await settledNames(tabNames)).filter((name) => name === 'Welcome'), ['Welcome'], 'one tap opens the note once')
  // A second tap at once (double tap) keeps the tab; a single one is a preview that the next note replaces.
  const keepOpen = async (name) => { await T.tapOn(`.file-tree__entry-button:has-text("${name}")`); await T.tapOn(`.file-tree__entry-button:has-text("${name}")`) }
  await keepOpen('Welcome'); await settle(500)
  await expand('Mathematics', 'Analysis'); await keepOpen('Analysis'); await settle(500)
  await expand('German', 'Literature'); await keepOpen('Literature'); await settle(500)
  assert.deepEqual((await tabNames()).sort(), ['Analysis', 'Literature', 'Welcome'])

  // Hit areas: the small controls are at least 32 px in the touch layout.
  for (const selector of ['.tab-close', '.tabs-menu', '.mode-switch button', '.icon-button', '.formatting-toolbar button']) {
    const pseudo = await page.evaluate((target) => {
      const element = document.querySelector(target)
      const after = getComputedStyle(element, '::after')
      return { content: after.content, position: after.position, w: element.offsetWidth, h: element.offsetHeight, aw: after.width, ah: after.height }
    }, selector)
    assert.ok(pseudo.content !== 'none' && pseudo.position === 'absolute', `${selector} has an invisible hit area`)
    assert.ok(Number.parseFloat(pseudo.aw) >= 40 && Number.parseFloat(pseudo.ah) >= 40, `${selector} hit area is ${pseudo.aw} x ${pseudo.ah}`)
  }

  // The hit areas must not disturb existing ::before/::after visuals (tab underline, summary chevrons, tooltips).
  const pseudoState = (withTouchClasses) => page.evaluate((on) => {
    const html = document.documentElement
    html.classList.toggle('has-touch-screen', on)
    html.classList.toggle('is-touch-input', false)
    const out = {}
    let index = 0
    for (const element of document.querySelectorAll('body *')) {
      element.__touchIndex ??= ++index
      for (const pseudo of ['::before', '::after']) {
        const style = getComputedStyle(element, pseudo)
        if (style.content === 'none') continue
        out[`${element.__touchIndex}${pseudo}`] = ['content', 'position', 'top', 'right', 'bottom', 'left', 'width', 'height', 'transform'].map((key) => style[key]).join('|')
      }
    }
    return out
  }, withTouchClasses)
  const pseudoOff = await pseudoState(false)
  const pseudoOn = await pseudoState(true)
  let preserved = 0
  for (const [key, value] of Object.entries(pseudoOff)) {
    preserved += 1
    assert.equal(pseudoOn[key], value, `existing pseudo-element ${key} must not change with has-touch-screen`)
  }
  assert.ok(preserved > 3, `found ${preserved} existing pseudo-elements to compare`)

  // Long press on a tree row opens its menu and does not open or toggle it.
  const tabsBefore = await tabNames()
  let row = await T.center('.file-tree__entry-button:has-text("Literature")')
  await T.press(row.x, row.y); await settle()
  assert.ok(await page.locator('.file-tree__context-menu').isVisible(), 'long press on a note opens its menu')
  assert.deepEqual(await tabNames(), tabsBefore, 'the release after a long press must not open the note')
  await page.keyboard.press('Escape'); await T.tap(900, 400); await settle()

  // Long press on a tab opens the tab menu.
  const tabBox = await T.center('.note-tab >> nth=0')
  await T.press(tabBox.x, tabBox.y); await settle()
  assert.ok(await page.locator('.tab-context-menu').isVisible(), 'long press on a tab opens the tab menu')
  await page.keyboard.press('Escape'); await T.tap(900, 400); await settle()

  // Drag: reorder tabs by holding a tab and moving it; move a note into a folder.
  const tabsNow = await tabNames()
  const first = await T.center('.note-tab >> nth=0')
  const last = await T.center('.note-tab >> nth=2')
  await T.drag(last.x, last.y, first.x - 80, first.y, { hold: 320 }); await settle(500)
  assert.equal((await tabNames())[0], tabsNow[2], 'a finger can drag a tab to the front')
  const source = await T.center('.file-tree__entry-button:has-text("Literature")')
  const target = await T.center('.file-tree__entry-button:has-text("Physics")')
  await T.drag(source.x, source.y, target.x, target.y, { hold: 320, steps: 15 }); await settle(800)
  if (!(await page.locator('.file-tree__entry-button[title^="Physics/Literature"]').count())) await T.tapOn('.file-tree__entry-button:has-text("Physics")')
  await settle()
  assert.ok(await page.locator('.file-tree__entry-button[title^="Physics/Literature"]').count(), 'a finger can drag a note into a folder')
  // A quick swipe over the list still scrolls instead of dragging.
  // After TOUCH_DRAG_ARM_MS (250) a moving finger drags. On a busy computer the first move of this swipe came that late once,
  // and a folder was moved, rightly: such a swipe was not quick and is made again.
  await page.evaluate(() => {
    const down = () => { window.__swipeGap = undefined; window.__swipeFrom = performance.now() }
    const moved = () => { window.__swipeGap ??= performance.now() - window.__swipeFrom }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointermove', moved, true)
  })
  for (let attempt = 1; ; attempt += 1) {
    const before = await settledNames(treeNames)
    await T.drag(source.x, source.y + 60, source.x, source.y, { steps: 8 })
    const swiped = await settledNames(treeNames)
    const gap = await page.evaluate(() => window.__swipeGap)
    if (!(gap < 240)) { assert.ok(attempt < 6, `no swipe was quick: first move after ${gap} ms`); continue }
    assert.deepEqual(swiped, before, 'a quick swipe does not move anything')
    break
  }

  // Markdown editor: tap places the caret; long press selects a word with handles and a menu.
  await T.tapOn('.file-tree__entry-button:has-text("Welcome")'); await settle(700)
  const line = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.cm-line')].find((l) => l.getBoundingClientRect().top > 160 && l.innerText.length > 40)
    const r = el.getBoundingClientRect()
    return { x: r.left + 150, y: r.top + 10 }
  })
  await T.tap(line.x, line.y); await settle()
  assert.equal(await page.locator('.cm-touch-menu').isVisible(), false, 'a tap only places the caret')
  await T.press(line.x, line.y); await settle()
  const word = await page.evaluate(() => String(getSelection()))
  assert.ok(/^\S+$/u.test(word) && word.length > 1, `long press selects one word (got "${word}")`)
  assert.ok(await page.locator('.cm-touch-menu').isVisible(), 'the selection menu shows')
  assert.equal(await page.locator('.cm-touch-handle:visible').count(), 2, 'two selection handles show')
  const handle = await T.center('.cm-touch-handle--end')
  await T.drag(handle.x, handle.y, handle.x + 130, handle.y, { steps: 8 }); await settle()
  const grown = await page.evaluate(() => String(getSelection()))
  assert.ok(grown.length > word.length, 'dragging the end handle extends the selection')
  await T.tapOn('.cm-touch-menu button[data-action="all"]'); await settle()
  assert.ok((await page.evaluate(() => String(getSelection()).length)) > 200, 'Select all from the touch menu')
  await T.tap(line.x, line.y + 60); await settle()
  await touch('touchStart', line.x, line.y); await page.waitForTimeout(650)
  for (let i = 1; i <= 8; i += 1) { await touch('touchMove', line.x + i * 15, line.y); await page.waitForTimeout(16) }
  await touch('touchEnd'); await settle()
  assert.ok((await page.evaluate(() => String(getSelection()))).length > word.length, 'long press then drag extends the selection')

  // Desktop app: Cut, Copy and Paste run the native edit commands (the preview has none, so one is stubbed here).
  await page.evaluate(() => { window.__edits = []; window.fanotes.editCommand = async (command) => { window.__edits.push(command) } })
  // The middle of the longest word that is on screen now (the live preview moves text around the caret).
  const wordPoint = () => page.evaluate(() => {
    for (const el of document.querySelectorAll('.cm-line')) {
      if (el.getBoundingClientRect().top <= 160) continue
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const match = /\p{L}{5,}/u.exec(node.data)
        if (!match) continue
        const range = document.createRange()
        range.setStart(node, match.index + 2); range.setEnd(node, match.index + 3)
        const r = range.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }
    }
    return null
  })
  // An empty line the finger can really reach: the menu of the last selection is still open and may lie over the first one.
  const blankPoint = () => page.evaluate(() => {
    for (const el of document.querySelectorAll('.cm-line')) {
      const r = el.getBoundingClientRect()
      if (r.top <= 160 || el.innerText.trim()) continue
      const point = { x: r.left + 20, y: r.top + r.height / 2 }
      if (el.contains(document.elementFromPoint(point.x, point.y))) return point
    }
    return null
  })
  // What the page saw and where the menu stands, printed when the menu is not in the expected state.
  await page.evaluate(() => {
    window.__menuLog = []
    const name = (t) => t instanceof Element ? t.dataset?.action ?? (String(t.className).slice(0, 40) || t.tagName) : 'document'
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'contextmenu', 'click']) {
      window.addEventListener(type, (e) => window.__menuLog.push(`${Math.round(e.timeStamp)} ${type}${e.isTrusted ? '' : ' (from the app)'} ${name(e.target)} ${Math.round(e.clientX)},${Math.round(e.clientY)}`), true)
    }
  })
  const menuState = () => page.evaluate(() => {
    const menu = document.querySelector('.cm-touch-menu')
    const r = menu.getBoundingClientRect()
    return { open: !menu.hidden, buttons: [...menu.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.dataset.action), place: [r.left, r.top, r.right, r.bottom].map(Math.round), selected: String(getSelection()).length }
  })
  // The menu can close and open again within a moment: read it until it has stayed the same for a while.
  const expectMenu = async (open, message) => {
    let last = ''
    let since = Date.now()
    const deadline = since + 10_000
    while (Date.now() < deadline) {
      const now = JSON.stringify(await menuState())
      if (now !== last) { last = now; since = Date.now() }
      if (Date.now() - since >= 400) break
      await page.waitForTimeout(50)
    }
    assert.equal(JSON.parse(last).open, open, `${message}: ${last}, events: ${(await page.evaluate(() => window.__menuLog.slice(-14))).join(' | ')}`)
  }
  const tapBlank = async (how) => {
    const point = await blankPoint()
    assert.ok(point, `an empty line is in reach of the finger: ${JSON.stringify(await menuState())}`)
    await how(point.x, point.y)
  }
  // Chromium raises its own contextmenu when a single tap lands on selected text. It must not bring the menu back.
  await tapBlank(T.tap); await expectMenu(false, 'a tap on an empty line closes the menu')
  const selectedText = () => page.evaluate(() => String(getSelection()))
  const marked = await wordPoint()
  assert.equal(await selectedText(), '', 'nothing is selected before the long press')
  await T.press(marked.x, marked.y); await expectMenu(true, 'a long press on a word that is not selected opens the menu')
  assert.match(await selectedText(), /^\p{L}{5,}$/u, 'the long press selects the word')
  const inSelection = await page.evaluate(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await page.waitForTimeout(600)
  await T.tap(inSelection.x, inSelection.y); await expectMenu(false, 'a single tap on the selected word closes the menu')
  assert.equal(await selectedText(), '', 'a single tap on the selected word leaves nothing selected that typing would replace')
  // A long press on a word that is already selected opens the menu too, and a pen tap there closes it like a finger tap.
  const again = await wordPoint()
  await T.press(again.x, again.y); await expectMenu(true, 'a long press opens the menu again')
  const selectedPoint = await page.evaluate(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await T.press(selectedPoint.x, selectedPoint.y); await expectMenu(true, 'a long press on the selected word opens the menu')
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, ...selectedPoint, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, pointerType: 'pen', pressure: 0.5, clickCount: 1 })
  await expectMenu(false, 'a pen tap on the selected word closes the menu')
  // A double tap still selects the word and opens the menu.
  // The caret goes there first: the live preview then shows "**" or "###" and the text no longer moves between the two taps.
  const near = await wordPoint()
  await T.tap(near.x, near.y); await page.waitForTimeout(600)
  const twice = await wordPoint()
  assert.equal(await selectedText(), '', 'nothing is selected before the double tap')
  await T.tap(twice.x, twice.y); await page.waitForTimeout(60); await T.tap(twice.x, twice.y)
  await expectMenu(true, 'a double tap opens the menu')
  assert.match(await selectedText(), /^\p{L}{5,}$/u, 'the double tap selects the word')

  for (const action of ['cut', 'copy', 'paste']) {
    await tapBlank(T.tap); await expectMenu(false, 'a tap elsewhere closes the menu')
    const at = await wordPoint()
    await T.press(at.x, at.y); await settle()
    // The first word is in a heading: selecting it shows "###" and moves the text under the finger.
    assert.match(await page.evaluate(() => String(getSelection())), /^\p{L}{5,}$/u, 'the word stays selected after the finger lifts')
    await T.tapOn(`.cm-touch-menu button[data-action="${action}"]`); await settle()
    assert.equal(await page.locator('.cm-touch-menu').isVisible(), false, `the menu closes after ${action}`)
  }
  assert.deepEqual(await page.evaluate(() => window.__edits), ['cut', 'copy', 'paste'], 'the touch menu uses the native edit commands')
  await tapBlank(T.press); await expectMenu(true, 'a long press on an empty line opens the menu')
  assert.deepEqual(await page.locator('.cm-touch-menu button:visible').evaluateAll((buttons) => buttons.map((b) => b.dataset.action)), ['paste', 'all'], 'without a selection only Paste and Select all show')
  await page.evaluate(() => { delete window.fanotes.editCommand })

  // Ink: a finger draws (draw mode), the pen draws, a resting palm is rejected.
  await T.tap(line.x, line.y + 100); await T.tapOn('button[aria-label="Pen"]'); await settle(800)
  const canvas = await T.center('canvas.lw-tablet-canvas-live')
  const base = await inkPixels()
  await T.drag(canvas.x - 120, canvas.y - 150, canvas.x + 80, canvas.y - 120, { steps: 16 })
  const afterFinger = await settledInkPixels()
  assert.ok(afterFinger > base + 500, 'a finger draws when finger drawing is on')
  const mouse = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, pointerType: 'pen', pressure: 0.5, clickCount: 1 })
  await mouse('mousePressed', canvas.x - 200, canvas.y - 60, 1)
  for (let i = 1; i <= 10; i += 1) await mouse('mouseMoved', canvas.x - 200 + i * 12, canvas.y - 60 + i * 2, 1)
  await mouse('mouseReleased', canvas.x - 80, canvas.y - 40, 0)
  const afterPen = await settledInkPixels()
  assert.ok(afterPen > afterFinger + 300, 'the pen still draws')
  await mouse('mousePressed', canvas.x, canvas.y + 100, 1)
  await mouse('mouseMoved', canvas.x + 6, canvas.y + 100, 1)
  // A resting pen keeps reporting samples (pressure noise, hover); the page treats a pen that stays silent for
  // INK_POINTER_IDLE_MS (1.6 s) as lifted and lets the next touch ink. Reading the canvas twice can take that long on
  // a loaded runner, so the pen repeats its last position while the check waits and while the palm moves (same point: no new ink).
  const penRests = () => mouse('mouseMoved', canvas.x + 6, canvas.y + 100, 1)
  const beforePalm = await settledInkPixels(penRests)
  await T.drag(canvas.x + 100, canvas.y + 200, canvas.x + 250, canvas.y + 230, { steps: 10, meanwhile: penRests })
  const withPalm = await settledInkPixels(penRests)
  await mouse('mouseReleased', canvas.x + 6, canvas.y + 100, 0)
  assert.ok(withPalm - beforePalm < 60, 'a palm while the pen is down is rejected')
  // The palm lands while the pen writes, and beside a pen that has rested without a word for a moment: the palm draws nothing,
  // and what the pen writes after that is there. The palm used to end the pen's stroke, and the rest of the word was lost.
  const inkIn = (x, y, width, height) => page.evaluate((box) => {
    let count = 0
    for (const canvas of document.querySelectorAll('canvas.lw-tablet-canvas')) {
      const at = canvas.getBoundingClientRect()
      const scale = canvas.width / at.width
      const { data } = canvas.getContext('2d').getImageData((box.x - at.left) * scale, (box.y - at.top) * scale, box.width * scale, box.height * scale)
      for (let i = 3; i < data.length; i += 4) if (data[i]) count += 1
    }
    return count
  }, { x, y, width, height })
  for (const [index, rest] of [0, 700].entries()) {
    // The row of the pen and, below it, the one of the palm: both empty so far.
    const penRow = canvas.y + 60 + index * 90
    const palmRow = penRow + 40
    const penLeft = canvas.x - 250
    const penTo = (x) => mouse('mouseMoved', x, penRow, 1)
    for (let attempt = 1; ; attempt += 1) {
      const palmBefore = await inkIn(penLeft + 20, palmRow - 12, 180, 30)
      const restBefore = await inkIn(penLeft + 70, penRow - 10, 90, 20)
      await mouse('mousePressed', penLeft, penRow, 1)
      for (let i = 1; i <= 6; i += 1) { await penTo(penLeft + i * 8); await page.waitForTimeout(16) }
      const silentFrom = Date.now()
      await page.waitForTimeout(rest)
      await touch('touchStart', penLeft + 40, palmRow)
      const silent = Date.now() - silentFrom
      for (let i = 1; i <= 10; i += 1) { await penTo(penLeft + 48 + i * 10); await touch('touchMove', penLeft + 40 + i * 12, palmRow + i); await page.waitForTimeout(16) }
      await touch('touchEnd'); await mouse('mouseReleased', penLeft + 148, penRow, 0)
      await settledInkPixels()
      const palmInk = await inkIn(penLeft + 20, palmRow - 12, 180, 30) - palmBefore
      const penInk = await inkIn(penLeft + 70, penRow - 10, 90, 20) - restBefore
      // Silent for 1.6 s the pen counts as lifted; a machine that slow proves nothing.
      if (silent > 1_400 && attempt < 4) { console.log(`again: the pen was silent for ${silent} ms`); await settle(1_000); continue }
      console.log(`palm beside a pen silent for ${silent} ms: palm ink ${palmInk}, pen ink after it ${penInk}`)
      assert.ok(palmInk < 60, `a palm beside a pen silent for ${silent} ms draws nothing (${palmInk} px)`)
      assert.ok(penInk > 200, `the pen writes on after the palm landed (${penInk} px)`)
      break
    }
    await settle(1_000)
  }
  // Long press on the page opens no context menu and does not draw a dot menu.
  await T.press(canvas.x + 200, canvas.y + 300, 700); await settle()
  assert.equal(await page.locator('.file-tree__context-menu').count(), 0, 'no menu from a long press on the page')

  // Ruler: one finger moves it, a second finger turns it without zooming the page or drawing.
  await T.tapOn('button[title^="Show the ruler"]'); await settle(600)
  const body = page.locator('.lw-drafting-tool.is-ruler .lw-drafting-body')
  const ruler = () => page.evaluate(() => {
    const tool = document.querySelector('.lw-drafting-tool.is-ruler')
    const [, x, y, degrees] = /translate\(([-\d.e]+) ([-\d.e]+)\) rotate\(([-\d.e]+)\)/u.exec(tool.getAttribute('transform'))
    const sheet = document.querySelector('.lw-drafting-layer').getBoundingClientRect()
    return { x: Number(x), y: Number(y), degrees: Number(degrees), sheetWidth: sheet.width }
  })
  assert.ok(await body.count(), 'the ruler is on the sheet')
  const fingers = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) })
  // `secondOffRuler`: the second finger lands on the paper below the ruler.
  for (const [label, dx, dy, turn] of [['on the ruler', 90, 0, 30], ['beside the ruler', 60, 110, -20]]) {
    const box = await body.boundingBox()
    const first = [box.x + box.width / 2 - 40, box.y + box.height / 2]
    // Stay on the body: after a turn the ruler no longer lies level.
    const level = (await ruler()).degrees * Math.PI / 180
    const grab = [box.x + box.width / 2 - 45 * Math.cos(level), box.y + box.height / 2 - 45 * Math.sin(level)]
    const second = dy ? [grab[0] + dx, grab[1] + dy] : [grab[0] + dx * Math.cos(level), grab[1] + dx * Math.sin(level)]
    const before = await ruler()
    const inkBefore = await inkPixels()
    await fingers('touchStart', [[...grab, 1]]); await page.waitForTimeout(30)
    await fingers('touchStart', [[...grab, 1], [...second, 2]]); await page.waitForTimeout(30)
    const angle = turn * Math.PI / 180
    let end = second
    for (let i = 1; i <= 12; i += 1) {
      const a = (angle * i) / 12
      const dxNow = second[0] - grab[0]
      const dyNow = second[1] - grab[1]
      end = [grab[0] + dxNow * Math.cos(a) - dyNow * Math.sin(a), grab[1] + dxNow * Math.sin(a) + dyNow * Math.cos(a)]
      await fingers('touchMove', [[...grab, 1], [...end, 2]]); await page.waitForTimeout(16)
    }
    await settle(200)
    const turned = await ruler()
    assert.ok(Math.abs(turned.degrees - before.degrees - turn) <= 1.5, `a second finger ${label} turns the ruler by ${turn}° (got ${(turned.degrees - before.degrees).toFixed(1)}°)`)
    assert.ok(Math.abs(turned.sheetWidth - before.sheetWidth) < 1, 'turning the ruler does not zoom the page')
    // The second finger lifts: the first one carries on moving the ruler.
    await fingers('touchEnd', [[...end, 2]]); await page.waitForTimeout(30)
    await fingers('touchMove', [[grab[0], grab[1] + 40, 1]]); await settle(200)
    const moved = await ruler()
    await fingers('touchEnd', []); await settle(300)
    assert.ok(moved.y > turned.y + 15 && Math.abs(moved.degrees - turned.degrees) < 0.01, 'the remaining finger moves the ruler without turning it')
    assert.ok(Math.abs((await inkPixels()) - inkBefore) < 60, 'turning the ruler draws no ink')
  }
  // A tap on a button right after the fingers lift counts, after turning with two fingers and after a hold and move with one.
  // For 0.4 s after a long press every click used to be swallowed, and the turn counted as one. No pause in between, so a slow
  // machine cannot hide it; how long the ruler takes to go does not matter.
  const rulerButton = await T.center('button[title^="Show the ruler"]')
  for (const [label, second] of [['turning it with two fingers', true], ['holding and moving it with one finger', false]]) {
    const box = await body.boundingBox()
    const level = (await ruler()).degrees * Math.PI / 180
    const grab = [box.x + box.width / 2 - 45 * Math.cos(level), box.y + box.height / 2 - 45 * Math.sin(level)]
    const other = [grab[0] + 90 * Math.cos(level), grab[1] + 90 * Math.sin(level)]
    await page.evaluate(() => {
      window.__tap = { lifted: 0, clicked: 0, menus: 0 }
      window.addEventListener('pointerup', (event) => { window.__tap.lifted ||= event.timeStamp }, true)
      window.addEventListener('click', (event) => { window.__tap.clicked ||= event.timeStamp }, true)
      window.addEventListener('contextmenu', () => { window.__tap.menus += 1 }, true)
    })
    await fingers('touchStart', [[...grab, 1]])
    if (second) { await page.waitForTimeout(30); await fingers('touchStart', [[...grab, 1], [...other, 2]]) }
    await page.waitForTimeout(700)
    for (let i = 1; i <= 6; i += 1) { await fingers('touchMove', second ? [[...grab, 1], [other[0], other[1] + i * 4, 2]] : [[grab[0], grab[1] + i * 4, 1]]); await page.waitForTimeout(16) }
    await page.waitForTimeout(150)
    await fingers('touchEnd', [])
    await T.tap(rulerButton.x, rulerButton.y)
    const hidden = await body.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false)
    const tapped = await page.evaluate(() => ({ ms: Math.round(window.__tap.clicked - window.__tap.lifted), menus: window.__tap.menus }))
    console.log(`tap ${tapped.ms} ms after ${label}, long presses: ${tapped.menus}`)
    assert.ok(hidden, `a tap ${tapped.ms} ms after ${label} hides the ruler`)
    if (second) {
      assert.equal(tapped.menus, 0, 'turning the ruler is no long press')
      await T.tap(rulerButton.x, rulerButton.y); await body.waitFor({ timeout: 5_000 }); await settle(600)
    }
  }

  // Ink selection: finger lasso, move, and the corner handles (the side grips and mirroring: check-lasso-electron).
  // What the page saw, printed when no selection appears.
  await page.evaluate(() => {
    window.__inkLog = []
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
      window.addEventListener(type, (e) => window.__inkLog.push(`${Math.round(e.timeStamp)} ${type} ${e.pointerType} ${e.pointerId} ${Math.round(e.clientX)},${Math.round(e.clientY)} ${String(e.target.getAttribute?.('title') ?? e.target.getAttribute?.('class')).slice(0, 40)}`), true)
    }
  })
  const inkState = () => page.evaluate(() => JSON.stringify({
    frameButtons: [...document.querySelectorAll('button[title^="Lasso (L)"]')].map((b) => `${b.getAttribute('aria-pressed')} disabled=${b.disabled}`),
    canvas: document.querySelector('canvas.lw-tablet-canvas-live')?.getAttribute('aria-label'),
    canvasBox: document.querySelector('canvas.lw-tablet-canvas-live')?.getBoundingClientRect(),
    loop: document.querySelector('.lw-selection-loop polygon')?.getAttribute('points')?.slice(0, 200) ?? null,
    notice: document.querySelector('.lw-draw-notice')?.textContent ?? null,
    events: window.__inkLog,
  }))
  await T.tapOn('button[title^="Lasso (L)"]'); await settle()
  const afterTap = await inkState()
  // A real loop around both strokes: a straight line only clipped one end of a stroke and missed it on slow runners.
  const [left, top, right, bottom] = [canvas.x - 260, canvas.y - 220, canvas.x + 160, canvas.y - 20]
  await T.trace([[left, top], [right, top], [right, bottom], [left, bottom], [left, top]]); await settle(600)
  const rect = () => page.locator('.lw-selection-rect').first().boundingBox()
  const framed = await page.locator('.lw-selection-rect').count()
  if (!framed) console.log('no selection', JSON.stringify(pageErrors), '\nbefore the loop', afterTap, '\nafter the loop', await inkState(), '\ncanvas at the start', JSON.stringify(canvas))
  const r0 = await rect()
  assert.ok(r0 && r0.width > 20, 'a finger can frame ink')
  await T.drag(r0.x + r0.width / 2, r0.y + r0.height / 2, r0.x + r0.width / 2 + 60, r0.y + r0.height / 2 + 40, { steps: 10 }); await settle(500)
  const r1 = await rect()
  assert.ok(r1.x > r0.x + 30, 'a finger moves the selected ink')
  // Every corner stretches the box on both axes while the opposite corner stays put.
  for (const [corner, sx, sy] of [['se', 1, 1], ['nw', -1, -1], ['ne', 1, -1], ['sw', -1, 1]]) {
    const handle = `.lw-selection-scale.is-${corner}`
    const touchArea = await hitSize(handle)
    assert.ok(touchArea.w >= 40 && touchArea.h >= 40, `the ${corner} handle has a ${touchArea.w}x${touchArea.h}px touch area`)
    const before = await rect()
    const grip = await T.center(handle)
    await T.drag(grip.x, grip.y, grip.x + sx * 40, grip.y + sy * 24, { steps: 10 }); await settle(500)
    const after = await rect()
    assert.ok(after.width > before.width + 20 && after.height > before.height + 10, `a finger stretches the selected ink from ${corner}: ${JSON.stringify({ before, after })}`)
    const fixedX = (box) => (sx > 0 ? box.x : box.x + box.width)
    const fixedY = (box) => (sy > 0 ? box.y : box.y + box.height)
    assert.ok(Math.abs(fixedX(after) - fixedX(before)) < 3 && Math.abs(fixedY(after) - fixedY(before)) < 3, `the corner opposite ${corner} stays put`)
  }

  // Settings: open by tap, toggle and slider by finger (track and padding).
  await T.tap(300, 700); await T.tapOn('button[aria-label="Open Settings"]'); await settle(800)
  const toggle = page.locator('.settings-modal button.toggle').first()
  const wasOn = await toggle.evaluate((node) => node.classList.contains('is-on'))
  await T.tapOn('.settings-modal button.toggle'); await settle()
  assert.notEqual(await toggle.evaluate((node) => node.classList.contains('is-on')), wasOn, 'a tap flips a settings toggle')
  // Interface text is not selectable: a long press on a settings label selects nothing.
  const copy = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector('.settings-modal'), NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const owner = node.parentElement
      if (!owner || owner.closest('button, input, select, label, textarea') || node.textContent.trim().length < 30) continue
      const range = document.createRange()
      range.setStart(node, 2)
      range.setEnd(node, 6)
      const box = range.getBoundingClientRect()
      if (box.width > 0 && box.top > 120 && box.bottom < 700) return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }
    return null
  })
  assert.ok(copy, 'settings has static text')
  await page.evaluate(() => getSelection().removeAllRanges())
  await T.press(copy.x, copy.y); await settle()
  assert.equal(await page.evaluate(() => String(getSelection()).trim()), '', 'a long press on interface text selects nothing')
  const section = await page.locator('.settings-modal button:has-text("Accessibility")').first().boundingBox()
  await T.tap(section.x + section.width / 2, section.y + section.height / 2); await settle(500)
  const slider = page.locator('.settings-modal input[type=range]').first()
  const sliderBox = await slider.boundingBox()
  const v0 = await slider.inputValue()
  await T.drag(sliderBox.x + 6, sliderBox.y + sliderBox.height / 2, sliderBox.x + sliderBox.width - 6, sliderBox.y + sliderBox.height / 2, { steps: 10 }); await settle()
  const v1 = await slider.inputValue()
  assert.notEqual(v1, v0, 'a finger drags a slider on its track')
  await T.drag(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2 + 13, sliderBox.x + 5, sliderBox.y + sliderBox.height / 2 + 13, { steps: 10 }); await settle()
  assert.notEqual(await slider.inputValue(), v1, 'a finger drags a slider from the padding around it')
  await T.tapOn('.settings-modal button:has-text("Done")'); await settle()
  assert.equal(await page.locator('.settings-modal').count(), 0, 'Done closes settings with a tap')

  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`)
  console.log('touch checks passed')
} catch (error) {
  failed = error
} finally {
  await browser.close()
  await server.close()
}
if (failed) { console.error(failed); process.exit(1) }
