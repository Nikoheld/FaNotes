// The pen's keys work again as soon as a text box is closed with Escape or Ctrl+Enter, and a split view has one pen bar:
// that of the pane in use, for the eye, for the keys and for a tap.
// Three times: light with the mouse, dark with the mouse, and in a 1024 px window with a finger.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
//   PEN_BAR_PARTS=box,split,pdf for some of them   PEN_BAR_LOOKS=light,dark,1024 the same   QOL_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFileTab, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`pen-one-bar-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, parseFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()
const at = '2026-11-01T00:00:00.000Z'
const chosen = (list, name) => !process.env[list] || process.env[list].split(',').includes(name)

const run = async ({ name, theme = 'light', width = 1440, finger = false }) => {
  if (!chosen('PEN_BAR_LOOKS', name)) return
  const ok = (label, ...rest) => report(`${name}: ${label}`, ...rest)
  const profile = createProfile('pen-one-bar-electron-', { theme })
  const blatt = path.join(profile.vault, 'Blatt.famd')
  fs.writeFileSync(blatt, serializeFamd('# Blatt\n\nZeile\n', {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: 'Blatt', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
    paperStyle: 'grid',
    textFields: [],
  }))
  fs.writeFileSync(path.join(profile.vault, 'Neben.md'), '# Neben\n\nDaneben\n')
  fs.writeFileSync(path.join(profile.vault, 'Heft.pdf'), makePdf())
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    const cdp = await page.context().newCDPSession(page)
    if (width !== 1440) await page.setViewportSize({ width, height: 900 })
    if (finger) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
    const shot = async (label) => { if (process.env.QOL_SHOTS) await page.screenshot({ path: path.join(process.env.QOL_SHOTS, `pen-bar-${name}-${label}.png`) }) }
    const tapAt = async (x, y) => {
      if (finger) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
        await sleep(60)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else await page.mouse.click(x, y)
      await sleep(400)
    }
    /** A tap on the middle of a button, only if the button is what lies there. */
    const tap = async (label, button) => {
      const place = await button.evaluate((node) => {
        const box = node.getBoundingClientRect()
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2]
        return { x, y, free: node.contains(document.elementFromPoint(x, y)) }
      })
      ok(`${label} can be reached`, place.free, JSON.stringify(place))
      await tapAt(place.x, place.y)
    }
    const penStroke = async (from, to) => {
      const base = { button: 'left', pointerType: 'pen', force: 0.5 }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...from, pointerType: 'pen' })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, buttons: 1, clickCount: 1, ...base })
      for (let k = 1; k <= 12; k += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * k / 12, y: from.y + (to.y - from.y) * k / 12, buttons: 1, ...base }); await sleep(12) }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, buttons: 0, clickCount: 1, ...base })
      await sleep(400)
    }
    /** Every pen bar of the page, seen or not, with the tool it marks. */
    const bars = () => page.evaluate(() => [...document.querySelectorAll('.lw-draw-toolbar')].map((bar) => bar.querySelector('button[data-ink-tool].is-active')?.dataset.inkTool ?? '-'))
    const barTool = (id) => page.locator(`.lw-draw-toolbar button[data-ink-tool="${id}"]`).last()
    const focus = () => page.evaluate(() => { const node = document.activeElement; return `${node.tagName}.${String(node.className).slice(0, 50)}` })
    const inBox = () => page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field')))
    const penIsOn = () => page.locator('.lw-drawing-board.is-input-active').first().waitFor({ timeout: 20_000 })
    const penOn = async () => { await tap('"Stift"', page.locator('button[data-pen-mode]')); await penIsOn(); await sleep(600) }
    const penOff = async () => { if (await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Tastatur"]').first().click(); await sleep(600) }
    /** E, L and P, without a tap on the sheet before. */
    const keysWork = async (label) => {
      const [where, before] = [await focus(), await bars()]
      const seen = []
      for (const key of ['e', 'l', 'p']) { await page.keyboard.press(key); await sleep(250); seen.push((await bars()).join('+')) }
      ok(`${label}: E, L and P change the tool`, seen.join() === 'eraser,lasso,write', `focus ${where}, ${before.join('+')} -> ${seen.join()}`)
    }
    const ready = async (title) => { await openFileTab(page, title); await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 60_000 }); await sleep(1500) }

    // ── A text box closed with the pen in hand ──
    if (chosen('PEN_BAR_PARTS', 'box')) {
      await ready('Blatt')
      await penOn()
      const boxTexts = () => page.evaluate(() => [...document.querySelectorAll('.note-text-field')].map((node) => (node.querySelector('[data-note-text-field]')?.value ?? node.innerText).trim()))
      const sheet = await page.locator('.unified-paper').first().boundingBox()
      let row = 0
      for (const [key, word] of [['Escape', 'elle'], ['Control+Enter', 'pelle']]) {
        await page.locator('.lw-draw-toolbar button[aria-label*="Textfeld"], .editor-toolbar button[aria-label*="Textfeld"]').first().click()
        await sleep(400)
        await tapAt(sheet.x + sheet.width * 0.3, Math.max(sheet.y, 0) + 300 + row * 110)
        row += 1
        await sleep(500)
        const opened = await inBox()
        await page.keyboard.type(word, { delay: 15 })
        await sleep(200)
        ok(`a new box takes the letters (${word})`, opened && (await boxTexts()).includes(word), `focus ${await focus()}, ${JSON.stringify(await boxTexts())}`)
        await page.keyboard.press(key)
        await sleep(500)
        ok(`${key} closes the box, the pen stays in hand`, !(await inBox()) && (await bars()).length === 1, `focus ${await focus()}`)
        await shot(`box-${key}`)
        await keysWork(`${key} in a text box`)
        ok(`${key}: the keys wrote nothing into a box`, (await boxTexts()).filter((entry) => entry === word).length === 1, JSON.stringify(await boxTexts()))
      }
      await page.keyboard.press('Escape'); await sleep(600)
      ok('one more Escape, with nothing open, puts the pen away', await page.locator('.lw-drawing-board.is-input-active').count() === 0)
      await penOff()
    }

    // ── Split view ──
    const paneTitles = () => page.evaluate(() => [...document.querySelectorAll('.unified-paper')].map((sheet) => sheet.getAttribute('aria-label')))
    /** The pane in use, as the app marks it (after a tap on the bar the button has the focus, not the sheet). */
    const penPane = () => page.evaluate(() => document.querySelector('.editor-split.is-split')?.classList.contains('focus-split') ? 2 : 1)
    const split = async (first, second) => {
      await ready(second); await ready(first)
      await page.keyboard.press('Control+Backslash')
      await until(async () => await page.locator('.unified-paper').count() === 2, 'two panes', 20_000)
      await sleep(1500)
      const titles = await paneTitles()
      ok(`the panes are ${first} and ${second}`, titles[0]?.startsWith(first) && titles[1]?.startsWith(second), JSON.stringify(titles))
    }
    const paneSpot = async (pane) => {
      const box = await page.locator('.unified-note-view').nth(pane - 1).boundingBox()
      return { x: box.x + box.width / 2, y: box.y + Math.min(box.height * 0.6, 450) }
    }
    if (chosen('PEN_BAR_PARTS', 'split')) {
      await split('Neben', 'Blatt')
      await penOn()
      ok('pen in pane 1: one bar', (await bars()).length === 1, (await bars()).join('+'))
      for (const pane of [2, 1, 2]) {
        const spot = await paneSpot(pane)
        await tapAt(spot.x, spot.y)
        await sleep(900)
        const there = await bars()
        await shot(`split-${pane}`)
        ok(`pen in pane ${pane}: one bar in the page, not only in the picture`, there.length === 1, there.join('+'))
        await keysWork(`pen in pane ${pane}`)
        for (const id of ['eraser', 'write']) {
          await tap(`pane ${pane}: "${id}" of the bar`, barTool(id))
          ok(`pane ${pane}: "${id}" is taken, one bar`, (await bars()).join('+') === id, (await bars()).join('+'))
        }
        await keysWork(`pane ${pane}, after a tap on the bar`)
        ok(`pane ${pane} is still the one in use`, await penPane() === pane, `pane ${await penPane()}, focus ${await focus()}`)
      }
      // The bar left belongs to pane 2: what is drawn there with its pen is on that note, once.
      // (The tap on pane 1 may have left a dot there: a click with the pen in hand writes.)
      const spot = await paneSpot(2)
      const strokesOf = (file) => fs.existsSync(file) ? parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.strokes?.length ?? 0 : 0
      const neben = path.join(profile.vault, 'Neben.famd')
      const before = strokesOf(neben)
      await penStroke({ x: spot.x - 60, y: spot.y }, { x: spot.x + 60, y: spot.y + 20 })
      const strokes = () => strokesOf(blatt)
      await until(async () => strokes() > 0, 'the stroke in the file', 20_000).catch(() => undefined)
      ok('a stroke in pane 2 is on its note, once', strokes() === 1, `${strokes()} strokes`)
      await sleep(2500)
      ok('and not on the other one', strokesOf(neben) === before, `${before} -> ${strokesOf(neben)} strokes`)
      // Pane 2 is closed with the pen in it: the first pane has its bar back.
      await page.locator('button[aria-label="Teilung schließen"]').click()
      await until(async () => await page.locator('.unified-paper').count() === 1, 'one pane', 20_000)
      await sleep(800)
      ok('pane 2 closed: the note left has the one bar', (await bars()).length === 1, (await bars()).join('+'))
      await penOff()
    }

    // ── A PDF in the second pane has no pen of its own: the bar of the first pane stays. ──
    if (chosen('PEN_BAR_PARTS', 'pdf')) {
      await split('Neben', 'Heft')
      await penOn()
      const spot = await paneSpot(2)
      await tapAt(spot.x, spot.y)
      await sleep(900)
      ok('the PDF is the pane in use', await penPane() === 2)
      await shot('pdf')
      ok('a PDF in pane 2 in use: one bar', (await bars()).length === 1, (await bars()).join('+'))
      await tap('its eraser', barTool('eraser'))
      ok('and it answers', (await bars()).join('+') === 'eraser', (await bars()).join('+'))
      await penOff()
    }
  } catch (error) {
    ok('the check ran to its end', false, error?.stack ?? error)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

await run({ name: 'light' })
await run({ name: 'dark', theme: 'dark' })
await run({ name: '1024', width: 1024, finger: true })
console.log(failed() ? `pen-one-bar-electron: ${failed()} failed` : 'pen-one-bar-electron: ok')
process.exit(failed() ? 1 : 0)
