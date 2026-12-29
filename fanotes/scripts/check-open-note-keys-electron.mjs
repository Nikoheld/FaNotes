// A click on the note that is open already (its row in the list, under "Zuletzt geöffnet", its tab), then keys. With the pen in hand
// letters are the pen's at once; F2, Delete and the arrows stay the list's and never touch lassoed ink, and after one of them
// letters search the list again. While typing the click goes back into the text: nothing typed there renames, moves or
// deletes a note, and nothing pressed on a row of the list gets into the text.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
//   OPEN_NOTE_LOOKS=light,1024 for one of them   QOL_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFileTab, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`open-note-keys-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, parseFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()
const at = '2026-11-01T00:00:00.000Z'
const line = (x, y) => ({ color: '#ff00ff', baseWidth: 8, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_, k) => ({ x: x + k * 0.004, y, t: k * 8, pressure: 0.5 })) })
const NAMES = ['Blatt', 'Eins', 'Linie']

const run = async ({ name, theme, width }) => {
  if (process.env.OPEN_NOTE_LOOKS && !process.env.OPEN_NOTE_LOOKS.split(',').includes(name)) return
  const ok = (label, ...rest) => report(`${name}: ${label}`, ...rest)
  const profile = createProfile('open-note-keys-', { theme })
  const file = (title) => path.join(profile.vault, `${title}.famd`)
  for (const title of NAMES) fs.writeFileSync(file(title), serializeFamd(`# ${title}\n\nZeile\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title, paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [line(0.12, 0.2), line(0.12, 0.23)] },
    paperStyle: 'grid',
    textFields: [],
  }))
  const ink = () => parseFamd(fs.readFileSync(file('Blatt'), 'utf8')).payload.ink.strokes.map((stroke) => `${Math.round(stroke.points[0].x * 900)},${Math.round(stroke.points[0].y * 1273)}`).join(' ')
  const files = () => fs.readdirSync(profile.vault).filter((entry) => entry.endsWith('.famd')).sort().join()
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    if (width !== 1440) await page.setViewportSize({ width, height: 900 })
    const shot = async (label) => { if (process.env.QOL_SHOTS) await page.screenshot({ path: path.join(process.env.QOL_SHOTS, `open-note-${name}-${label}.png`) }) }
    const tool = () => page.evaluate(() => [...document.querySelectorAll('.lw-draw-toolbar button[data-ink-tool].is-active')].find((node) => node.checkVisibility())?.dataset.inkTool ?? '')
    /** What has the keyboard: the page, the text, a row of the list or a field. */
    const focus = () => page.evaluate(() => {
      const node = document.activeElement
      if (node?.closest('.lw-drawing-board')) return 'pen'
      if (node?.closest('.cm-content')) return 'text'
      return node?.dataset.path ? `row ${node.dataset.path.replace('.famd', '')}` : `${node?.tagName}.${String(node?.className).slice(0, 40)}`
    })
    const text = () => page.evaluate(() => document.querySelector('.cm-content')?.innerText ?? '')
    const press = async (key) => { await page.keyboard.press(key); await sleep(300) }
    const row = (title) => page.locator(`.file-tree__entry-button[data-path="${title}.famd"]`).first()
    const dialog = page.locator('[aria-modal="true"]')
    const renaming = page.locator('.file-tree input')
    const penOn = async () => {
      if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
      await page.locator('.lw-drawing-board.is-input-active').waitFor({ timeout: 20_000 })
      await sleep(600)
    }

    await openFileTab(page, 'Blatt')
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(1500)

    // ── The pen in hand ──
    await penOn()
    const before = await text()
    const ways = [['its row in the list', row('Blatt')], ['its row under "Zuletzt geöffnet"', page.locator('.quick-access__note[title="Blatt.famd"]').first()], ['its tab', page.locator('.note-tab.active .note-tab-main').first()]]
    for (const [label, control] of ways) {
      const seen = []
      for (const key of ['e', 'l', 'p']) {
        await control.click(); await sleep(400)
        await press(key)
        seen.push(await tool())
      }
      ok(`pen, a click on ${label}: E, L and P change the tool`, seen.join() === 'eraser,lasso,write', `${seen.join()}, focus ${await focus()}`)
      await press('e')
      ok(`pen, a click on ${label}: the keys after that as well`, await tool() === 'eraser' && await focus() === 'pen', `${await tool()}, focus ${await focus()}`)
      // A second E would go back to the pen.
      await press('p')
    }

    // Lassoed ink, and the list's own keys after the click.
    await page.locator('.lw-draw-toolbar button[data-ink-tool="lasso"]').click(); await sleep(300)
    const sheet = await page.evaluate(() => { const box = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: box.left, y: box.top, w: box.width, h: box.height } })
    const loop = [[0.08, 0.17], [0.3, 0.17], [0.3, 0.26], [0.08, 0.26], [0.08, 0.17]].map(([x, y]) => [sheet.x + x * sheet.w, sheet.y + y * sheet.h])
    await page.mouse.move(...loop[0]); await page.mouse.down()
    for (const point of loop.slice(1)) await page.mouse.move(...point, { steps: 6 })
    await page.mouse.up(); await sleep(500)
    const held = async () => await page.locator('.lw-selection-actions').count() === 1
    const [stood, notes] = [ink(), files()]
    ok('the lasso holds the ink', await held())
    await row('Blatt').click(); await sleep(400)
    await press('ArrowDown')
    ok('pen, the click, arrow down: the next row, the ink stays selected', await focus() === 'row Eins' && await held(), `focus ${await focus()}`)
    await press('l')
    ok('then a letter searches the list and leaves the tool', await focus() === 'row Linie' && await tool() === 'lasso', `focus ${await focus()}, ${await tool()}`)
    await row('Blatt').click(); await sleep(400)
    await press('F2')
    const field = await renaming.count()
    await page.keyboard.type('ep'); await sleep(200)
    ok('pen, the click, F2: the name is written, no tool changes', field === 1 && /ep/u.test(await renaming.inputValue().catch(() => '')) && await tool() === 'lasso', `${field} field, ${await tool()}`)
    await shot('f2')
    await press('Escape')
    await row('Blatt').click(); await sleep(400)
    await press('Delete')
    ok('pen, the click, Delete: the list asks about the note, the ink is not deleted', await dialog.count() === 1 && await held(), `${await dialog.count()} dialog`)
    await shot('delete')
    await press('Escape'); await sleep(2500)
    ok('the ink lies where it was, no note is gone or renamed', ink() === stood && files() === notes && await text() === before, `${ink()}, ${files()}`)

    // ── Typing ──
    if (await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Tastatur"]').first().click()
    await sleep(800)
    await page.locator('.cm-content').first().click()
    await press('Control+End')
    await page.keyboard.type('Wort')
    await row('Blatt').click(); await sleep(400)
    await page.keyboard.type('elf')
    ok('typing, a click on the open note: the letters go on in the text', /Wortelf\s*$/u.test(await text()) && await focus() === 'text', `${JSON.stringify((await text()).slice(-12))}, focus ${await focus()}`)
    await row('Blatt').click(); await sleep(400)
    for (const key of ['ArrowLeft', 'Delete', 'F2']) await press(key)
    ok('then arrow left and Delete edit the text; no note is asked about or renamed', /Wortel\s*$/u.test(await text()) && await dialog.count() === 0 && await renaming.count() === 0, `${JSON.stringify((await text()).slice(-12))}, ${await dialog.count()} dialog, ${await renaming.count()} field`)
    // A row that has the keyboard (Ctrl+click only selects): its keys stay out of the text.
    const typed = await text()
    await row('Blatt').click({ modifiers: ['Control'] }); await sleep(300)
    await press('ArrowDown')
    const next = await focus()
    await press('l')
    const found = await focus()
    await press('Delete')
    ok('keys on a row of the list stay in the list while typing', next === 'row Eins' && found === 'row Linie' && await dialog.count() === 1 && await text() === typed, `${next}, ${found}, ${await dialog.count()} dialog`)
    await press('Escape'); await sleep(2500)
    ok('all notes are there, the ink as before', files() === notes && ink() === stood, `${files()}, ${ink()}`)
  } catch (error) {
    ok('the check ran to its end', false, error?.stack ?? error)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

await run({ name: 'light', theme: 'light', width: 1440 })
await run({ name: '1024', theme: 'dark', width: 1024 })
console.log(failed() ? `open-note-keys-electron: ${failed()} failed` : 'open-note-keys-electron: ok')
process.exit(failed() ? 1 : 0)
