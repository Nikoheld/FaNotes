// The pen's letter keys work as soon as the pen is in hand (the button "Stift", Ctrl+D), without a stroke first, in the
// note and in the second pane of a split view. What is typed before that stays text, and a text box and a dialog
// keep the focus: letters typed there never change the tool.
// With the pen in the second pane there are two boards, one in each pane, as long as it is there: a press on the first pane
// then writes at once. Never two in one pane, and a stroke goes into the note under it, once, and into no other.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
//   PEN_KEYS_PARTS=note,box,dialog,split for some of them   QOL_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`pen-keys-at-once-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, parseFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const at = '2026-11-01T00:00:00.000Z'
const profile = createProfile('pen-keys-electron-')
fs.writeFileSync(path.join(profile.vault, 'Blatt.famd'), serializeFamd('# Blatt\n\nZeile\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Blatt', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
  paperStyle: 'grid',
  textFields: [{ id: 'kasten', x: 0.2, y: 0.4, w: 0.3, h: 0.08, text: 'Kasten', updatedAt: 1 }],
}))
fs.writeFileSync(path.join(profile.vault, 'Leer.md'), '# Leer\n\nOhne Tinte\n')
fs.writeFileSync(path.join(profile.vault, 'Neben.md'), '# Neben\n\nDaneben\n')
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const shot = async (name) => { if (process.env.QOL_SHOTS) await page.screenshot({ path: path.join(process.env.QOL_SHOTS, `pen-keys-${name}.png`) }) }
  /** The tool in hand; a split view has the bar of the pane in use only (check-pen-one-bar-electron.mjs). */
  const tool = async (pane = 0) => { const tools = await page.evaluate(() => [...document.querySelectorAll('.lw-draw-toolbar button[data-ink-tool]')].filter((node) => node.classList.contains('is-active') && node.checkVisibility() && node.getBoundingClientRect().width > 0).map((node) => node.dataset.inkTool)); return tools.length > pane ? tools[pane] : tools.at(-1) ?? '' }
  const focus = () => page.evaluate(() => { const node = document.activeElement; return `${node.tagName}.${String(node.className).slice(0, 60)}` })
  const text = (pane = 0) => page.evaluate((index) => [...document.querySelectorAll('.cm-content')][index]?.innerText ?? '', pane)
  /** How many boards take the pen, for each pane. */
  const boards = () => page.evaluate(() => [...document.querySelectorAll('.unified-paper')].map((sheet) => sheet.querySelectorAll('.lw-drawing-board.is-input-active').length))
  /** The pen is in hand in this pane: exactly one board takes it there, and no pane has two. */
  const penIsOn = async (pane = 0) => {
    let now = []
    await until(async () => { now = await boards(); return now[pane] > 0 }, `the pen in pane ${pane + 1}`, 20_000, 20)
    if (now.some((count) => count > 1) || await page.locator('.lw-drawing-board.is-input-active').count() > now.length) throw new Error(`boards that take the pen in each pane: ${now.join('/')}`)
  }
  const penOff = async () => { if (await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Tastatur"]').first().click(); await sleep(600) }
  const ready = async (name) => { await openFile(page, name); await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 60_000 }); await sleep(1500) }
  /** E, L and P right after the pen came into hand. */
  const keysWork = async (label, pane = 0) => {
    const [where, before] = [await focus(), await tool(pane)]
    const seen = []
    for (const key of ['e', 'l', 'p']) { await page.keyboard.press(key); await sleep(250); seen.push(await tool(pane)) }
    ok(`${label}: E, L and P change the tool`, seen.join() === 'eraser,lasso,write', `focus ${where}, ${before} -> ${seen.join()}`)
  }

  const part = (name) => !process.env.PEN_KEYS_PARTS || process.env.PEN_KEYS_PARTS.split(',').includes(name)

  if (part('note')) for (const name of ['Blatt', 'Leer']) {
    await ready(name)
    await page.locator('button[aria-label="Stift"]').first().click()
    await penIsOn(); await sleep(600)
    await keysWork(`${name}, the button "Stift"`)
    await penOff()

    // Typed in the note, and the pen right after it.
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('elle', { delay: 15 })
    await page.keyboard.press('Control+d')
    await penIsOn(); await sleep(600)
    const typed = await text()
    ok(`${name}, Ctrl+D after typing: the text is whole, the tool as before`, typed.includes('elle') && await tool() === 'write', `${JSON.stringify(typed.slice(-20))}, ${await tool()}`)
    await shot(`${name}-ctrl-d`)
    await keysWork(`${name}, Ctrl+D from the text`)
    ok(`${name}: the keys wrote nothing into the note`, await text() === typed)
    await penOff()
  }

  // ── A text box ──
  if (part('box')) {
    await ready('Blatt')
    // The box has another element while it is written in: known by its place.
    const place = await page.locator('[data-note-text-field="kasten"]').first().boundingBox()
    const clickBox = async () => { await page.mouse.click(place.x + 20, place.y + place.height / 2); await sleep(400) }
    const boxText = () => page.evaluate(() => { const node = document.querySelector('.note-text-field .cm-content, [data-note-text-field="kasten"]'); return node?.value ?? node?.innerText ?? '' })
    const inBox = () => page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field')))
    await clickBox()
    await page.keyboard.press('End')
    await page.keyboard.type(' eins')
    const stood = await inBox()
    await page.keyboard.press('Control+d')
    await penIsOn(); await sleep(1000)
    await shot('box')
    ok('Ctrl+D while a text box is written in: the box keeps the focus', stood && await inBox(), `focus ${await focus()}`)
    await page.keyboard.type('el'); await sleep(250)
    ok('letters go on into the box', /Kasten einsel$/u.test((await boxText()).trim()), await boxText())
    await page.keyboard.press('Escape'); await sleep(500)
    if (await inBox()) { await page.keyboard.press('Escape'); await sleep(500) }
    ok('they changed no tool', await tool() === 'write', `${await tool()}, focus ${await focus()}`)
    // A box opened with the text tool while the pen is in hand.
    await page.locator('.lw-draw-toolbar button[data-ink-tool="text"], .lw-draw-toolbar button[aria-label*="Textfeld"], .editor-toolbar button[aria-label*="Textfeld"]').first().click()
    await sleep(400)
    await page.mouse.click(place.x + 40, place.y + 180)
    await sleep(800)
    const opened = await inBox()
    await page.keyboard.type('elle'); await sleep(300)
    const texts = await page.evaluate(() => [...document.querySelectorAll('.note-text-field .cm-content, [data-note-text-field]')].map((node) => node.value ?? node.innerText))
    await shot('box-new')
    ok('a new box opened with the pen in hand takes the letters', opened && texts.some((entry) => entry.trim() === 'elle'), `focus ${await focus()}, ${JSON.stringify(texts)}`)
  }

  // ── A dialog ──
  if (part('dialog')) {
    await ready('Blatt')
    await page.keyboard.press('Control+/')
    const field = page.locator('.modal-backdrop input, [role="dialog"][aria-modal="true"] input').first()
    await field.waitFor({ timeout: 10_000 })
    await sleep(300)
    await page.keyboard.press('Control+d')
    await sleep(1500)
    await page.keyboard.type('el')
    await sleep(250)
    ok('a dialog is open when the pen is turned on: it keeps the focus and the letters', (await field.inputValue()).endsWith('el'), `${await field.inputValue()}, focus ${await focus()}`)
    await page.keyboard.press('Escape'); await sleep(300)
    await penOff()
  }

  // ── Split view ──
  if (part('split')) {
    await ready('Neben')
    await page.keyboard.press('Control+Backslash')
    await until(async () => await page.locator('.cm-content').count() === 2, 'two panes', 20_000)
    await sleep(800)
    // Without the marks of a heading, which show only beside the cursor.
    const panes = async () => [await text(0), await text(1)].map((entry) => entry.replace(/[#\s]+/gu, ' ').trim())
    console.log(`  panes ${JSON.stringify((await panes()).map((entry) => entry.slice(0, 20)))}`)
    /** The pane whose board has the keyboard: 0 or 1, -1 for none. */
    const penPane = () => page.evaluate(() => {
      const board = document.activeElement?.closest('.lw-drawing-board')
      return board ? [...document.querySelectorAll('.unified-paper')].findIndex((sheet) => sheet.contains(board)) : -1
    })
    for (const pane of [0, 1]) {
      await page.locator('.cm-content').nth(pane).click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type('elle', { delay: 15 })
      await page.keyboard.press('Control+d')
      await penIsOn(pane); await sleep(1000)
      const before = await panes()
      ok(`split view, pane ${pane + 1}: the text typed before Ctrl+D is whole`, before[pane].includes('elle') && await tool() === 'write', JSON.stringify(before.map((entry) => entry.slice(-12))))
      await shot(`split-${pane}`)
      ok(`split view, pane ${pane + 1}: the pen is in this pane`, await penPane() === pane, `pane ${await penPane() + 1}`)
      await keysWork(`split view, pane ${pane + 1}, Ctrl+D`, pane)
      ok(`split view, pane ${pane + 1}: and stays there`, await penPane() === pane, `pane ${await penPane() + 1}`)
      ok(`split view, pane ${pane + 1}: neither text got the letters`, (await panes()).join('|') === before.join('|'), `${before.join('|')} -> ${(await panes()).join('|')}`)
      // A press on the other pane takes the pen along: its keys go on working there, and write into neither text.
      const other = await page.locator('.cm-content').nth(1 - pane).boundingBox()
      await page.mouse.click(other.x + other.width / 2, other.y + Math.min(other.height, 500) - 10)
      await sleep(1200)
      await keysWork(`split view, from pane ${pane + 1} on to pane ${2 - pane}`, 1 - pane)
      ok(`split view, from pane ${pane + 1} on to pane ${2 - pane}: the pen is there`, await penPane() === 1 - pane, `pane ${await penPane() + 1}`)
      ok(`split view, on to pane ${2 - pane}: neither text got the letters`, (await panes()).join('|') === before.join('|'), `${before.join('|')} -> ${(await panes()).join('|')}`)
      ok(`split view, on to pane ${2 - pane}: no pane has two boards`, (await boards()).every((count) => count <= 1), (await boards()).join('/'))
      await penOff()
    }

    // ── A stroke while both panes have a board ──
    const strokes = () => ['Neben', 'Blatt'].map((name) => { const file = path.join(profile.vault, `${name}.famd`); return fs.existsSync(file) ? parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.strokes.length ?? 0 : 0 })
    let row = 0
    const draw = async (pane) => {
      const box = await page.locator('.unified-note-view').nth(pane).boundingBox()
      const [x, y] = [box.x + box.width / 2 - 60, box.y + box.height * 0.4 + (row += 1) * 22]
      await page.mouse.move(x, y); await page.mouse.down()
      for (let k = 1; k <= 8; k += 1) await page.mouse.move(x + k * 9, y + k)
      await page.mouse.up()
    }
    /** One stroke more in the note of `pane`, none in the other, also after every late save. */
    const lands = async (label, pane, had, seen) => {
      const want = had.map((count, index) => count + Number(index === pane)).join('/')
      await until(() => strokes().join('/') === want, 'the stroke in the file', 15_000).catch(() => {})
      await sleep(2500)
      ok(label, strokes().join('/') === want, `boards ${seen.join('/')}; strokes ${had.join('/')} -> ${strokes().join('/')}, want ${want}`)
    }
    await sleep(2500)
    for (const pane of [1, 0]) {
      await page.locator('.cm-content').nth(pane).click()
      await page.keyboard.press('Control+d')
      await penIsOn(pane)
      const [had, seen] = [strokes(), await boards()]
      await draw(pane)
      await lands(`split view: a stroke in pane ${pane + 1} as soon as its board is there is in its note, once, and in no other`, pane, had, seen)
      if (pane === 1) {
        // The eraser is taken in pane 2 only: the press on pane 1 writes, though the board of pane 2 is still there.
        await page.keyboard.press('e'); await sleep(250)
        const [before, both, taken] = [strokes(), await boards(), await tool()]
        await draw(0)
        await lands('split view: the eraser taken in pane 2 is not that of pane 1, where a stroke is written at once', 0, before, both)
        ok('split view: both panes had their board then', both.join('/') === '1/1' && taken === 'eraser', `${both.join('/')}, ${taken}`)
      }
      await penOff()
    }
  }
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `pen-keys-at-once-electron: ${failed()} failed` : 'pen-keys-at-once-electron: ok')
process.exit(failed() ? 1 : 0)
