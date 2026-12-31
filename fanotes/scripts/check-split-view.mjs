// Split view (Geteilte Ansicht): pure layout rules plus a real Chromium run
// through open, divider (mouse, keyboard, double click), orientation, swap,
// focus routing, drop-on-edge, the same note requested in both panes, the
// layout surviving a reload and a stroke in the second pane keeping the page. The browser part is skipped with
// FANOTES_SKIP_BROWSER=1 or when no Chromium / playwright-core exists.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { tempFolder } from './lib/temp-folder.cjs'
import { viteInThread } from './lib/vite-thread.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// For the rules of part 1 only.
const cache = tempFolder('fanotes-split-view-vite-')
const modules = await createServer({ root, cacheDir: join(cache, 'rules'), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
// The app comes from a thread of its own: compiling must not hold up the finger, which has to move 250 to 500 ms after it went down.
let server = null

try {
  // ---- Part 1: pure rules ------------------------------------------------
  const nav = await modules.ssrLoadModule('/src/lib/workspaceNav.ts')
  const box = { left: 100, top: 50, width: 1000, height: 800 }
  assert.equal(nav.splitDropZone(box, { x: 120, y: 450 }), 'left')
  assert.equal(nav.splitDropZone(box, { x: 1090, y: 450 }), 'right')
  assert.equal(nav.splitDropZone(box, { x: 600, y: 60 }), 'top')
  assert.equal(nav.splitDropZone(box, { x: 600, y: 840 }), 'bottom')
  assert.equal(nav.splitDropZone(box, { x: 600, y: 450 }), null, 'the middle is not a split drop')
  assert.equal(nav.splitDropZone(box, { x: 20, y: 450 }), null, 'outside the editor is not a split drop')
  assert.equal(nav.splitDropZone({ left: 0, top: 0, width: 0, height: 0 }, { x: 0, y: 0 }), null)
  assert.deepEqual(nav.splitPlacementForZone('left'), { orientation: 'columns', first: true })
  assert.deepEqual(nav.splitPlacementForZone('right'), { orientation: 'columns', first: false })
  assert.deepEqual(nav.splitPlacementForZone('top'), { orientation: 'rows', first: true })
  assert.deepEqual(nav.splitPlacementForZone('bottom'), { orientation: 'rows', first: false })
  assert.equal(nav.splitFitZoom(1000), 1, 'a wide pane never zooms in')
  assert.equal(nav.splitFitZoom(553), 0.65)
  assert.equal(nav.splitFitZoom(100), 0.4, 'a tiny pane keeps readable text')
  assert.equal(nav.splitFitZoom(Number.NaN), 1)
  assert.equal(nav.clampSplitRatio(0), nav.SPLIT_MIN_RATIO)
  assert.equal(nav.clampSplitRatio(1), nav.SPLIT_MAX_RATIO)
  assert.equal(nav.nudgeSplitRatio(0.5, 1), 0.55)

  // ---- Part 2: source guards --------------------------------------------
  const app = readFileSync(join(root, 'src/App.tsx'), 'utf8')
  const drag = app.slice(app.indexOf('const beginSplitDrag'), app.indexOf('const splitDividerKey'))
  assert.ok(drag.includes('requestAnimationFrame'), 'the divider drag is throttled to one update per frame')
  const move = drag.slice(drag.indexOf('const move ='), drag.indexOf('const finish'))
  assert.ok(!move.includes('setSplitLayout'), 'a divider move must not re-render the app; the ratio is committed on release')

  // ---- Part 3: browser --------------------------------------------------
  const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
  const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
  if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
    console.log('split-view ok (browser part skipped: no chromium / playwright-core)')
    process.exitCode = 77
  } else {
    const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
    const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
    server = await viteInThread({ root, cacheDir: join(cache, 'browser'), logLevel: 'error', server: { fs: { strict: false } } })
    const url = `${server.url}?web`
    // Through the first-run screen to an open note, and until the page stops loading. A cold dev server reloads the
    // page whenever it has to bundle another dependency ("optimized dependencies changed"), which can bring the
    // first-run screen back, so it is answered for as long as it keeps showing up.
    const startApp = async (target) => {
      let lastRequest = Date.now()
      const seen = () => { lastRequest = Date.now() }
      target.on('request', seen)
      await target.goto(url, { waitUntil: 'domcontentloaded' })
      const shown = (selector) => target.locator(selector).count().catch(() => 0)
      const deadline = Date.now() + 180_000
      while (Date.now() < deadline) {
        await target.waitForTimeout(800)
        if (await shown('.first-run-continue')) await target.locator('.first-run-continue').first().click({ timeout: 2_000 }).catch(() => {})
        else if (Date.now() - lastRequest > 5_000 && await shown('.note-tab.active') && await shown('.cm-content')) {
          target.off('request', seen)
          return
        }
      }
      assert.fail('the app did not get from its first start to an open note')
    }
    // A throwaway profile goes first and takes those reloads, so none of them lands in the middle of a checked step.
    const warmContext = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-CH' })
    await startApp(await warmContext.newPage())
    await warmContext.close()
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, hasTouch: true, locale: 'de-CH' })
    const page = await context.newPage()
    if (process.env.FANOTES_SPLIT_THROTTLE) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.FANOTES_SPLIT_THROTTLE) })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    const settle = (ms) => page.waitForTimeout(ms)
    try {
      await startApp(page)
      const makeNote = async (word) => {
        // Startup restores the first note after the shell paints; a click before that does nothing.
        await page.waitForSelector('.note-tab.active', { timeout: 90_000 })
        const activeBefore = await page.evaluate(() => document.querySelector('.note-tab.active')?.getAttribute('title') ?? '')
        await page.locator('button[aria-label="Neue Notiz"]').first().click()
        // The welcome note's editor is already on screen, so waiting for any .cm-content is not enough: on a slow runner the
        // typing would land in the old note. Wait until the new note is the active tab and its editor shows it.
        await page.waitForFunction((previous) => (document.querySelector('.note-tab.active')?.getAttribute('title') ?? '') !== previous
          && /^(?:#\s*)?Unbenannte Notiz/u.test(document.querySelector('.cm-content')?.textContent ?? ''), activeBefore, { timeout: 60_000 })
        await settle(500)
        await page.locator('.cm-content').first().click()
        await page.keyboard.press('Control+End')
        await page.keyboard.type(` ${word}`)
        await settle(700)
      }
      await makeNote('ALPHAWORD')
      await makeNote('BETAWORD')
      const texts = () => page.evaluate(() => [...document.querySelectorAll('.cm-content')].map((node) => node.textContent ?? ''))
      // Editors mount lazily; on a slow runner a fixed pause is not enough. Poll until the predicate holds and report what was last seen.
      const textsSatisfy = async (predicate, message) => {
        let last = []
        for (let attempt = 0; attempt < 60; attempt += 1) {
          last = await texts()
          if (last.length >= 2 && predicate(last)) return last
          await settle(250)
        }
        assert.fail(`${message} (panes: ${JSON.stringify(last.map((text) => text.slice(0, 80)))})`)
      }
      const state = () => page.evaluate(() => {
        const container = document.querySelector('.editor-split')
        const divider = document.querySelector('.split-divider')
        const pane = document.querySelector('.split-pane')
        const main = document.querySelector('.editor-split > .is-main-pane')
        return {
          split: Boolean(container?.classList.contains('is-split')),
          rows: Boolean(container?.classList.contains('is-rows')),
          focus: /focus-(main|split)/.exec(container?.className ?? '')?.[1] ?? '',
          ratio: Number(divider?.getAttribute('aria-valuenow')),
          mainW: Math.round(main?.getBoundingClientRect().width ?? 0),
          paneW: Math.round(pane?.getBoundingClientRect().width ?? 0),
          mainH: Math.round(main?.getBoundingClientRect().height ?? 0),
          paneH: Math.round(pane?.getBoundingClientRect().height ?? 0),
          paneTitle: pane?.querySelector('.split-pane-head strong')?.textContent ?? '',
        }
      })

      // Open: Ctrl+\ puts the most recent other note on the right.
      assert.equal((await state()).split, false)
      await page.keyboard.press('Control+\\')
      await page.waitForSelector('.editor-split.is-split .split-pane .cm-content', { timeout: 15_000 })
      await settle(800)
      let current = await state()
      assert.equal(current.split, true)
      let both = await textsSatisfy((panes) => panes[0].includes('BETAWORD') && panes[1].includes('ALPHAWORD'), 'main shows the active note, the pane the previous one')
      assert.ok(Math.abs(current.mainW - current.paneW) <= 2, `starts at 50/50 (${current.mainW}/${current.paneW})`)
      assert.equal(current.focus, 'main')

      // The second pane opens at a zoom that shows its whole sheet (no clipped text).
      const clipped = await page.waitForFunction(() => {
        const scroller = document.querySelector('.split-pane .unified-note-view')
        const cm = scroller?.querySelector('.cm-content')
        return Boolean(cm && scroller && cm.getBoundingClientRect().left >= scroller.getBoundingClientRect().left - 1)
      }, null, { timeout: 15_000 }).then(() => false, () => true)
      const clipInfo = clipped ? await page.evaluate(() => {
        const scroller = document.querySelector('.split-pane .unified-note-view')
        const rect = (node) => node ? [Math.round(node.getBoundingClientRect().left), Math.round(node.getBoundingClientRect().width)] : null
        return JSON.stringify({ scroller: rect(scroller), paper: rect(scroller?.querySelector('.unified-paper')), cm: rect(scroller?.querySelector('.cm-content')), scrollLeft: scroller?.scrollLeft, dpr: devicePixelRatio })
      }) : ''
      assert.equal(clipped, false, `the second pane does not start with its text cut off at the left edge ${clipInfo}`)

      // Divider drag: one storage write, live track, clamped.
      await page.evaluate(() => {
        window.__splitWrites = 0
        const original = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) { if (/split/i.test(key)) window.__splitWrites += 1; return original.call(this, key, value) }
      })
      const handle = await page.locator('.split-divider').boundingBox()
      const y = handle.y + 150
      await page.mouse.move(handle.x + 3, y)
      await page.mouse.down()
      for (let i = 1; i <= 30; i += 1) await page.mouse.move(handle.x + 3 + i * 5, y)
      const duringDrag = await page.evaluate(() => document.querySelector('.editor-split').classList.contains('is-resizing'))
      assert.equal(duringDrag, true, 'the container marks the drag so panes ignore the pointer')
      await page.mouse.up()
      await settle(300)
      current = await state()
      assert.ok(current.mainW > current.paneW + 100, `dragging right widens the first pane (${current.mainW}/${current.paneW})`)
      assert.equal(await page.evaluate(() => window.__splitWrites), 1, 'the layout is stored once per drag, not per pixel')
      await page.mouse.move(handle.x + 3 + 150, y)
      await page.mouse.down()
      await page.mouse.move(2, y, { steps: 6 })
      await page.mouse.up()
      await settle(300)
      current = await state()
      assert.equal(current.ratio, 20, 'the first pane stops at 20 %')
      assert.ok(current.mainW > 150, 'the collapsed pane keeps a usable width')

      // Double click resets; keyboard resizes.
      await page.locator('.split-divider').dblclick()
      await settle(200)
      assert.equal((await state()).ratio, 50)
      await page.locator('.split-divider').focus()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      assert.equal((await state()).ratio, 60)
      await page.keyboard.press('End')
      assert.equal((await state()).ratio, 80)
      await page.keyboard.press('Home')
      assert.equal((await state()).ratio, 20)
      await page.keyboard.press('Enter')
      assert.equal((await state()).ratio, 50)

      // Focus routing: typing and the toolbar act on the clicked pane.
      await page.locator('.split-pane .cm-content').click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(' RIGHTTYPED')
      await settle(300)
      current = await state()
      assert.equal(current.focus, 'split')
      both = await texts()
      assert.ok(both[1].includes('RIGHTTYPED') && !both[0].includes('RIGHTTYPED'), 'keystrokes land in the focused pane only')
      await page.keyboard.press('Control+Shift+\\')
      await settle(1200)
      both = await texts()
      assert.ok(both[0].includes('ALPHAWORD') && both[1].includes('BETAWORD'), `Ctrl+Shift+\\ swaps the panes: ${both.join(' | ')}`)
      assert.ok(both[0].includes('RIGHTTYPED'), 'the typed text moved with its note')
      await page.locator('.split-pane-head button[aria-label="Notizen tauschen"]').click()
      await settle(1200)
      both = await texts()
      assert.ok(both[0].includes('BETAWORD') && both[1].includes('ALPHAWORD'), 'the header button swaps back')

      // The same note cannot be shown twice: opening the pane's note from its tab swaps instead of duplicating,
      // so there is one buffer and no save conflict.
      const paneTitle = (await state()).paneTitle
      await page.locator('.note-tab').filter({ hasText: paneTitle }).first().click()
      await settle(1200)
      both = await texts()
      assert.equal(both.length, 2)
      assert.notEqual(both[0], both[1], 'one note never fills both panes')
      assert.ok(both[0].includes('ALPHAWORD') && both[1].includes('BETAWORD'), 'activating the other pane note swaps the panes')

      // Orientation toggle and persistence.
      await page.locator('.split-pane-head button[aria-label="Untereinander anordnen"]').click()
      await settle(500)
      current = await state()
      assert.equal(current.rows, true)
      assert.ok(Math.abs(current.mainH - current.paneH) <= 40, `rows are about equal (${current.mainH}/${current.paneH})`)
      await page.locator('.split-divider').focus()
      await page.keyboard.press('ArrowDown')
      assert.equal((await state()).ratio, 55, 'the vertical divider uses the up and down arrows')
      await settle(300)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.editor-split.is-split .split-pane .cm-content', { timeout: 60_000 })
      await settle(800)
      current = await state()
      assert.equal(current.split, true, 'the split survives a reload')
      assert.equal(current.rows, true, 'the orientation survives a reload')
      assert.equal(current.ratio, 55, 'the ratio survives a reload')
      both = await textsSatisfy((panes) => panes[0].includes('ALPHAWORD') && panes[1].includes('BETAWORD'), 'both notes survive a reload')

      // Close: the editor goes back to one pane and focus resets.
      await page.locator('.split-pane-head button[aria-label="Teilung schließen"]').click()
      await settle(500)
      current = await state()
      assert.equal(current.split, false)
      assert.equal(await page.locator('.split-pane').count(), 0)

      // Drop on an edge: a tab dragged to the right opens beside the note; to the left it takes the main pane.
      const dropOn = (type, value, fx, fy) => page.evaluate(async ({ type, value, fx, fy }) => {
        const target = document.querySelector('.editor-split')
        const rect = target.getBoundingClientRect()
        const transfer = new DataTransfer()
        transfer.setData(type, value)
        const point = { clientX: rect.left + rect.width * fx, clientY: rect.top + rect.height * fy, bubbles: true, cancelable: true, dataTransfer: transfer }
        target.dispatchEvent(new DragEvent('dragenter', point))
        target.dispatchEvent(new DragEvent('dragover', point))
        await new Promise((resolve) => setTimeout(resolve, 120))
        const overlay = document.querySelector('.split-drop-overlay')?.className ?? ''
        target.dispatchEvent(new DragEvent('drop', point))
        return overlay
      }, { type, value, fx, fy })
      const paths = await page.evaluate(() => [...document.querySelectorAll('.note-tab:not(.active)')].map((tab) => tab.getAttribute('title') ?? ''))
      const alphaPath = paths.find((path) => /Unbenannte Notiz[^/]*\.md$/.test(path))
      assert.ok(alphaPath, `tab paths: ${paths.join(' | ')}`)
      const otherWord = (await texts())[0].includes('ALPHAWORD') ? 'BETAWORD' : 'ALPHAWORD'
      const before = await texts()
      const overlay = await dropOn('application/x-fanotes-tab', alphaPath, 0.97, 0.5)
      assert.match(overlay, /is-right/, 'dragging over the right edge shows the drop preview')
      await page.waitForSelector('.editor-split.is-split .split-pane .cm-content', { timeout: 10_000 })
      await settle(800)
      both = await textsSatisfy((panes) => panes[0] === before[0] && panes[1].includes(otherWord), 'the main note stays on the left and the dropped note opens on the right')
      assert.equal((await state()).rows, false)
      await page.locator('.split-pane-head button[aria-label="Teilung schließen"]').click()
      await settle(400)
      const overlayTop = await dropOn('application/x-fanotes-tab', alphaPath, 0.5, 0.02)
      assert.match(overlayTop, /is-top/)
      await page.waitForSelector('.editor-split.is-split .split-pane .cm-content', { timeout: 10_000 })
      await settle(800)
      both = await textsSatisfy((panes) => panes[0].includes(otherWord) && panes[1] === before[0], 'a top drop puts the note first and the former main note below')
      assert.equal((await state()).rows, true)
      // A drop in the middle opens nothing.
      await page.locator('.split-pane-head button[aria-label="Teilung schließen"]').click()
      await settle(300)
      await dropOn('application/x-fanotes-tab', alphaPath, 0.5, 0.5)
      await settle(300)
      assert.equal((await state()).split, false, 'a drop in the middle does not split')

      // A finger: long press on a tab, then drag to the right edge (the touch layer replays it as a drag).
      // The app picks a tab up when the finger moves between 250 and 500 ms after it went down; before that it is scrolling,
      // after it the menu is open (touchInput.ts). A slow machine misses that time, so a gesture that missed it is made again.
      // One that was in time and moved nothing is a fault of the app and fails at once.
      const cdp = await context.newCDPSession(page)
      const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y, id: 1 }] })
      await page.evaluate(() => {
        // Before the app's own listeners, by the time of the event as the app does.
        window.addEventListener('pointerdown', (event) => { window.finger = { down: event.timeStamp } }, true)
        window.addEventListener('pointermove', (event) => { if (window.finger) window.finger.moved ??= event.timeStamp }, true)
        window.addEventListener('contextmenu', () => { if (window.finger) window.finger.menu = true }, true)
      })
      const pickUpTab = async () => {
        const tab = await page.locator('.note-tab:not(.active)[title$=".md"]').filter({ hasNotText: 'Willkommen' }).first().boundingBox()
        const editorBox = await page.locator('.editor-split').boundingBox()
        const from = { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 }
        const to = { x: editorBox.x + editorBox.width - 8, y: editorBox.y + editorBox.height / 2 }
        const move = (part) => touch('touchMove', from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part)
        await page.evaluate(() => { window.finger = null })
        await touch('touchStart', from.x, from.y)
        await page.waitForFunction(() => window.finger && performance.now() - window.finger.down >= 320, null, { polling: 10, timeout: 10_000 })
        await move(1 / 12)
        await page.waitForFunction(() => window.finger.moved, null, { timeout: 10_000 })
        const seen = await page.evaluate(() => ({ held: Math.round(window.finger.moved - window.finger.down), menu: Boolean(window.finger.menu), dragging: document.documentElement.classList.contains('is-touch-dragging') }))
        return { ...seen, move }
      }
      let picked = null
      for (let attempt = 1; !picked; attempt += 1) {
        const gesture = await pickUpTab()
        if (gesture.dragging) { picked = gesture; break }
        await touch('touchCancel')
        const seen = `finger moved after ${gesture.held} ms, ${gesture.menu ? 'the menu was open' : 'no menu'}`
        assert.ok(gesture.menu || gesture.held < 300 || gesture.held > 480, `a finger that moves in time picks the tab up (${seen})`)
        assert.ok(attempt < 6, `a finger drag of a tab starts within 6 tries (${seen})`)
        console.log(`split-view: finger drag missed its time, try ${attempt + 1}: ${seen}`)
        await page.keyboard.press('Escape')
        await settle(700)
      }
      for (let i = 2; i <= 12; i += 1) {
        await picked.move(i / 12)
        await page.waitForTimeout(30)
      }
      await page.waitForFunction(() => /is-right/.test(document.querySelector('.split-drop-overlay')?.className ?? ''), null, { timeout: 5_000 }).catch(() => {})
      const touchOverlay = await page.evaluate(() => document.querySelector('.split-drop-overlay')?.className ?? '')
      await touch('touchEnd')
      assert.match(touchOverlay, /is-right/, 'a finger drag of a tab to the edge shows the drop preview')
      await page.waitForSelector('.editor-split.is-split .split-pane .cm-content', { timeout: 10_000 })
      await settle(500)
      assert.notEqual((await texts())[0], (await texts())[1], 'a finger drag of a tab to the edge splits')

      // The page is loaded again while the pen is on the second pane, and right after it: the browser asks. Once the stroke is
      // stored it does not, and the stroke is there.
      const leaving = () => page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented })
      await page.locator('.split-pane .cm-content').first().click()
      await page.locator('button[aria-label="Stift"]').first().click()
      await page.locator('.split-pane .lw-drawing-board.is-input-active').first().waitFor({ timeout: 30_000 })
      await settle(1500)
      const unsaved = async (wanted) => { for (let tries = 0; tries < 100; tries += 1) { if (await leaving() === wanted) return true; await settle(100) } return false }
      assert.ok(await unsaved(false), 'with nothing unsaved the page can be left')
      const sheet = await page.locator('.split-pane').first().boundingBox()
      const pen = (type, dx) => cdp.send('Input.dispatchMouseEvent', { type, x: sheet.x + sheet.width / 3 + dx, y: sheet.y + 320, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
      await pen('mousePressed', 0)
      for (let step = 1; step <= 12; step += 1) await pen('mouseMoved', step * 6)
      assert.equal(await leaving(), true, 'a stroke under the pen in the second pane keeps the page')
      await pen('mouseReleased', 72)
      assert.ok(await unsaved(false), 'the stroke in the second pane is stored')

      assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('\n')}`)
      console.log('split-view ok')
    } finally {
      await browser.close()
    }
  }
} finally {
  await modules.close()
  await server?.close()
}
