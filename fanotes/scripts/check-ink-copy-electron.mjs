// Ctrl+C, Ctrl+X and Ctrl+V on lassoed ink, on the same page, in another note with another page and on a PDF; and the ink stays
// selected after an undo or redo of an edit of it. The strokes are counted and measured in the files on disk.
// Real Electron under Xvfb, temp profile, a real pen and real keys. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
//   INK_COPY_LOOKS=light,1024 for one of them   QOL_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFileTab, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink-copy-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, parseFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()
const at = '2026-11-01T00:00:00.000Z'
const line = (color, x, y) => ({ color, baseWidth: 8, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_, k) => ({ x: x + k * 0.004, y, t: k * 8, pressure: 0.5 })) })
const LOOP = [[0.08, 0.05], [0.3, 0.05], [0.3, 0.13], [0.08, 0.13], [0.08, 0.05]]

const run = async ({ name, theme, width }) => {
  if (process.env.INK_COPY_LOOKS && !process.env.INK_COPY_LOOKS.split(',').includes(name)) return
  const ok = (label, ...rest) => report(`${name}: ${label}`, ...rest)
  const profile = createProfile('ink-copy-electron-', { theme })
  const note = (title, w, h, strokes) => fs.writeFileSync(path.join(profile.vault, `${title}.famd`), serializeFamd(`# ${title}\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title, paperStyle: 'grid', sourceWidth: w, sourceHeight: h, createdAt: at, updatedAt: at, strokes },
    paperStyle: 'grid',
    textFields: [],
  }))
  note('Blatt', 900, 1273, [line('#ff00ff', 0.12, 0.08), line('#ff00ff', 0.12, 0.1), line('#00ffff', 0.6, 0.08)])
  note('Breit', 1500, 2122, [line('#00ff00', 0.6, 0.08)])
  fs.writeFileSync(path.join(profile.vault, 'Heft.pdf'), makePdf())
  /** The strokes of a note as they are on disk, in pixels of the page. */
  const stored = (title) => {
    const ink = parseFamd(fs.readFileSync(path.join(profile.vault, `${title}.famd`), 'utf8')).payload.ink
    return ink.strokes.map(({ color, baseWidth, points }) => {
      const [xs, ys] = [points.map((p) => p.x * ink.sourceWidth), points.map((p) => p.y * ink.sourceHeight)]
      return { color, baseWidth, x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs) }
    })
  }
  const of = (strokes, color) => strokes.filter((stroke) => stroke.color === color)
  const onDisk = async (title, count) => {
    await until(async () => stored(title).length === count, `${count} strokes`, 12_000).catch(() => undefined)
    return stored(title)
  }
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    const cdp = await page.context().newCDPSession(page)
    if (width !== 1440) await page.setViewportSize({ width, height: 900 })
    const shot = async (label) => { if (process.env.QOL_SHOTS) await page.screenshot({ path: path.join(process.env.QOL_SHOTS, `ink-copy-${name}-${label}.png`) }) }
    const pen = async (points) => {
      const sheet = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
      const on = points.map(([x, y]) => ({ x: sheet.x + x * sheet.w, y: sheet.y + y * sheet.h }))
      const base = { button: 'left', pointerType: 'pen', force: 0.5 }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...on[0], pointerType: 'pen' })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...on[0], buttons: 1, clickCount: 1, ...base })
      for (const [i, to] of on.slice(1).entries()) for (let k = 1; k <= 6; k += 1) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: on[i].x + (to.x - on[i].x) * k / 6, y: on[i].y + (to.y - on[i].y) * k / 6, buttons: 1, ...base })
        await sleep(10)
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...on.at(-1), buttons: 0, clickCount: 1, ...base })
      await sleep(400)
    }
    const press = async (key) => { await page.keyboard.press(key); await sleep(350) }
    const selected = async () => await page.locator('.lw-selection-actions').count() === 1
    const penIsOn = () => page.locator('.lw-drawing-board.is-input-active').waitFor({ timeout: 20_000 })
    const open = async (title) => {
      await openFileTab(page, title)
      await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
      await sleep(1500)
      if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
      await penIsOn(); await sleep(600)
      await page.evaluate(() => { const view = document.querySelector('.paper-view .lw-tablet-canvas-committed').closest('.paper-view'); view.scrollTop = 0; const top = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect().top; view.scrollTop += top - 140 })
      await sleep(400)
    }
    // Taken from the bar: after a click on a note that was open already the file list still has the keys.
    const lasso = async () => {
      for (const tool of ['write', 'lasso']) { await page.locator(`.lw-draw-toolbar button[data-ink-tool="${tool}"]`).click(); await sleep(300) }
      await pen(LOOP)
    }

    // ── The same page ──
    await open('Blatt')
    await lasso()
    ok('the lasso holds the ink', await selected())
    await press('Control+c')
    ok('Ctrl+C leaves the page and the selection as they are', await selected() && stored('Blatt').length === 3)
    await press('Control+v')
    await shot('pasted')
    let now = await onDisk('Blatt', 5)
    const copies = now.slice(3)
    ok('Ctrl+V adds the two strokes once, in their colour and size', now.length === 5 && copies.length === 2 && copies.every((stroke) => stroke.color === '#ff00ff' && Math.abs(stroke.w - now[0].w) < 0.5 && stroke.baseWidth === 8), JSON.stringify(copies))
    ok('the first ones are where they were', Math.abs(now[0].x - 108) < 0.5 && Math.abs(now[0].y - 101.84) < 0.5, JSON.stringify(now[0]))
    ok('the copy is selected', await selected())
    await press('ArrowRight')
    await sleep(1800)
    now = await onDisk('Blatt', 5)
    ok('the arrow key moves the copy alone', now[3]?.x - copies[0]?.x > 2 && now[4]?.x - copies[1]?.x > 2 && Math.abs(now[0].x - 108) < 0.5, JSON.stringify(now.map((stroke) => Math.round(stroke.x))))
    await press('Control+z')
    ok('undo of the move: the copy stays selected', await selected())
    await press('Control+z')
    now = await onDisk('Blatt', 3)
    ok('one more undo takes the pasted ink away, all of it', now.length === 3 && of(now, '#ff00ff').length === 2, `${now.length}`)

    // ── Undo and redo of a move with the pen ──
    await lasso()
    await pen([[0.15, 0.09], [0.35, 0.2]])
    ok('the pen moves the selection', await selected())
    await sleep(1800)
    const moved = stored('Blatt')
    await press('Control+z')
    ok('undo of a move leaves the ink selected', await selected())
    await sleep(1800)
    const back = stored('Blatt')
    ok('and puts it back', moved[0].x - back[0].x > 100 && Math.abs(back[0].x - 108) < 0.5, `${moved[0].x} -> ${back[0].x}`)
    await press('Control+y')
    ok('redo leaves it selected', await selected())
    await sleep(1800)
    ok('and moves it again', Math.abs(stored('Blatt')[0].x - moved[0].x) < 0.5, `${stored('Blatt')[0].x}`)
    await press('Control+z')
    await press('ArrowDown')
    await sleep(1800)
    now = stored('Blatt')
    ok('the next key works on it without a new lasso, and on nothing else', now[0].y - back[0].y > 2 && now[1].y - back[1].y > 2 && Math.abs(now[2].y - back[2].y) < 0.01 && now.length === 3, JSON.stringify(now.map((stroke) => Math.round(stroke.y))))
    await press('Control+z')

    // ── Another note, with a wider page ──
    await press('Control+c')
    await open('Breit')
    await press('Control+v')
    ok('pasted in another note: selected there', await selected())
    await shot('other-note')
    now = await onDisk('Breit', 3)
    ok('the two strokes are in it once, in their size', now.length === 3 && of(now, '#ff00ff').length === 2 && of(now, '#ff00ff').every((stroke) => Math.abs(stroke.w - back[0].w) < 0.5 && stroke.baseWidth === 8), JSON.stringify(now))
    ok('its own stroke is untouched', of(now, '#00ff00').length === 1 && Math.abs(of(now, '#00ff00')[0].x - 900) < 0.5)
    ok('the note they came from keeps them', stored('Blatt').length === 3)
    await press('Control+v')
    now = await onDisk('Breit', 5)
    const pink = of(now, '#ff00ff')
    ok('a second Ctrl+V does not cover the first', pink.length === 4 && Math.abs(pink[2].x - pink[0].x) > 10 && Math.abs(pink[2].y - pink[0].y) > 10, JSON.stringify(pink.map((stroke) => [Math.round(stroke.x), Math.round(stroke.y)])))

    // ── Cut ──
    await open('Blatt')
    await lasso()
    await press('Control+x')
    now = await onDisk('Blatt', 1)
    ok('Ctrl+X takes the selected ink away, nothing else', now.length === 1 && now[0].color === '#00ffff', JSON.stringify(now))
    await press('Control+z')
    now = await onDisk('Blatt', 3)
    ok('one undo brings it back', now.length === 3)
    await press('Control+y')
    await onDisk('Blatt', 1)
    await press('Control+v')
    now = await onDisk('Blatt', 3)
    ok('and Ctrl+V puts it down again', now.length === 3 && of(now, '#ff00ff').length === 2)

    // ── On a PDF ──
    await open('Heft')
    await press('Control+v')
    ok('on a PDF: pasted and selected', await selected())
    ok('no message about a missing picture', !(await page.evaluate(() => document.body.innerText)).includes('ist kein Bild'))
    await shot('pdf')
    await sleep(2500)
    const beside = fs.readdirSync(profile.vault).filter((file) => file.startsWith('Heft') && file.endsWith('.famd'))
    ok('its two strokes are saved beside the PDF', beside.length === 1 && stored(beside[0].replace(/\.famd$/u, '')).length === 2, beside.join())

    // ── The clipboard belongs to whatever was copied last ──
    await open('Breit')
    const inBreit = stored('Breit').length
    await page.locator('button[aria-label="Tastatur"]').first().click()
    await sleep(700)
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    const text = () => page.evaluate(() => document.querySelector('.cm-content').innerText)
    const before = await text()
    await press('Control+v')
    ok('copied ink writes nothing into the text', await text() === before, JSON.stringify(await text()))
    await page.keyboard.type('wort')
    await page.keyboard.press('Shift+Home')
    await press('Control+c')
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Control+d')
    await penIsOn(); await sleep(900)
    await press('Control+v')
    await sleep(2000)
    ok('text copied after the ink: Ctrl+V with the pen adds no ink', !await selected() && stored('Breit').length === inBreit, `${inBreit} -> ${stored('Breit').length}`)
  } catch (error) {
    ok('the check ran to its end', false, error?.stack ?? error)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}
await run({ name: 'light', theme: 'light', width: 1440 })
await run({ name: '1024', theme: 'dark', width: 1024 })
console.log(failed() ? `ink-copy-electron: ${failed()} failed` : 'ink-copy-electron: ok')
process.exit(failed() ? 1 : 0)
