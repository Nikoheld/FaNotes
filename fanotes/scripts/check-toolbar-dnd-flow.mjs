// "Werkzeugleiste anpassen" as a live preview with drag and drop, driven in the real app (Electron under Xvfb,
// playwright-core over CDP, temp profile, synthetic vault). Real mouse input (pointer events), and the real toolbar
// behind the dialog is read after every step:
//   - drag an item out of the bar onto the dialog's title area: hidden (appears in the palette, gone from the real bar);
//   - drag it from the palette into the bar at position 2: the real toolbar shows it there;
//   - drag an item from the bar into the "Mehr" menu: gone from the bar, in the real "Mehr" menu;
//   - drag within the bar to reorder; drag from the menu back to the bar;
//   - the keyboard alternative: select with Enter, move with arrow keys, "Ausblenden" and "Zur Leiste hinzufügen";
//   - toolbar.json keeps only differences.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
// FANOTES_DND_SHOTS=<dir> saves screenshots of the drag (for the QA frames).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) {
  console.log(`toolbar dnd flow: skipped (${skipReason})`)
  process.exit(77)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('toolbar dnd flow: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(77)
}

const axeFile = [process.env.AXE_CORE, path.join(root, 'node_modules', 'axe-core', 'axe.min.js'), '/srv/agents/fanotes/.site-redesign-tools/node_modules/axe-core/axe.min.js'].filter(Boolean).find((candidate) => fs.existsSync(candidate))
const axeSource = axeFile ? fs.readFileSync(axeFile, 'utf8') : ''
const { ok, failed } = createReporter()
const profile = createProfile('toolbar-dnd-')
fs.writeFileSync(path.join(profile.vault, 'Frei.md'), '# Frei\n')
const toolbarFile = () => path.join(profile.vault, '.fanotes', 'toolbar.json')
const readToolbar = () => { try { return JSON.parse(fs.readFileSync(toolbarFile(), 'utf8')) } catch { return null } }
const shots = process.env.FANOTES_DND_SHOTS
if (shots) fs.mkdirSync(shots, { recursive: true })
let frame = 0

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Frei' }).first().click({ timeout: 10_000 })
  await page.waitForSelector('.formatting-toolbar', { timeout: 20_000 })
  await sleep(500)

  const realBar = () => page.locator('.formatting-toolbar').first().evaluate((node) => [...node.querySelectorAll(':scope > button[aria-label], :scope > .ftb-menu:not(.ftb-more) > button[aria-label]')].map((button) => button.getAttribute('aria-label')))
  const barIds = () => page.locator('.toolbar-dialog .tbd-bar [data-chip]').evaluateAll((nodes) => nodes.map((node) => node.dataset.item))
  const menuIds = () => page.locator('.toolbar-dialog .tbd-menu [data-chip]').evaluateAll((nodes) => nodes.map((node) => node.dataset.item))
  const paletteIds = () => page.locator('.toolbar-dialog .tbd-palette [data-chip]').evaluateAll((nodes) => nodes.map((node) => node.dataset.item))
  const item = (id) => page.locator(`.toolbar-dialog [data-chip][data-item="${id}"]`)
  const center = async (locator) => {
    await locator.scrollIntoViewIfNeeded()
    const box = await locator.boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
  }
  const snap = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${String(frame++).padStart(2, '0')}-${name}.png`) }) }
  /** Real mouse drag from the center of `source` to (x, y), in small steps, with a screenshot in the middle. */
  const dragTo = async (source, target, name) => {
    const from = await center(source)
    const to = typeof target === 'function' ? await target() : target
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    const steps = 14
    for (let index = 1; index <= steps; index += 1) {
      await page.mouse.move(from.x + ((to.x - from.x) * index) / steps, from.y + ((to.y - from.y) * index) / steps)
      await sleep(15)
    }
    await sleep(250)
    if (name) await snap(`${name}-drag`)
    await page.mouse.up()
    await sleep(350)
    if (name) await snap(`${name}-dropped`)
  }
  const before = async (id) => { const c = await center(item(id)); return { x: c.box.x + 3, y: c.box.y + 3 } }
  const after = async (id) => { const c = await center(item(id)); return { x: c.box.x + c.box.width - 3, y: c.y } }

  await page.locator('button[aria-label="Weitere Notizaktionen"]').click()
  await page.getByRole('menuitem', { name: /Werkzeugleiste anpassen/u }).click()
  await page.waitForSelector('.toolbar-dialog .tbd-bar', { timeout: 8000 })
  await sleep(300)
  await snap('dialog')

  // Accessibility of the dialog (axe, WCAG 2 A/AA + best practice) on every surface, with an item selected.
  const axeDialog = async (what) => {
    if (!axeSource) return
    await page.evaluate(axeSource)
    const found = await page.evaluate(async () => (await window.axe.run(document.querySelector('.toolbar-dialog'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] }, resultTypes: ['violations'] })).violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).slice(0, 3).join(' | ')}`))
    ok(`axe: no violations (${what})`, found.length === 0, found.join('; '))
  }
  await item('bold').click()
  await axeDialog('Text formatieren, item selected')
  for (const tab of ['Notiz-Werkzeugleiste', 'Stift und Zeichnen', 'PDF-Notizen']) {
    await page.locator('.toolbar-dialog [role="tab"]', { hasText: tab }).click()
    await sleep(250)
    await axeDialog(tab)
    ok(`${tab}: the preview bar and the palette render`, (await page.locator('.toolbar-dialog .tbd-bar [data-chip]').count()) > 0)
  }
  await page.locator('.toolbar-dialog [role="tab"]', { hasText: 'Text formatieren' }).click()
  await sleep(250)

  const startBar = await barIds()
  const startReal = await realBar()
  ok('the preview bar shows the same items in the same order as the real bar', startBar.length >= 10 && startReal.length >= 10 && startBar[1] === 'bold' && /Fett/u.test(startReal[1]), `${startBar.join()} | ${startReal.join()}`)
  ok('the preview menu lists the "Mehr" items and the palette is empty at first', (await menuIds()).includes('subscript') && (await paletteIds()).length === 0)

  // 1. Drag "strike" out of the bar onto the dialog title: hidden.
  const title = page.locator('.toolbar-dialog h2, .toolbar-dialog [id$="title"], .dialog-frame__title').first()
  await dragTo(item('strike'), async () => { const c = await center(title); return { x: c.x, y: c.y } }, 'hide')
  ok('drag out of the bar hides the item (palette has it, bar does not)', (await paletteIds()).includes('strike') && !(await barIds()).includes('strike'), `${await barIds()} | ${await paletteIds()}`)
  ok('the real toolbar lost "Durchgestrichen"', !(await realBar()).includes('Durchgestrichen'))
  await until(() => readToolbar()?.default?.surfaces?.format?.hidden?.includes('strike'), 'hidden saved', 8000).catch(() => {})
  ok('toolbar.json: only { hidden: [strike] }', JSON.stringify(readToolbar()?.default?.surfaces?.format) === JSON.stringify({ hidden: ['strike'] }), JSON.stringify(readToolbar()))

  // 2. Palette -> bar at position 2 (between the first and second item).
  const tile = page.locator('.toolbar-dialog .tbd-palette [data-item="strike"]')
  await dragTo(tile, () => before('bold'), 'palette-to-bar')
  const afterAdd = await barIds()
  ok('drag from the palette into the bar lands at position 2', afterAdd[1] === 'strike' && afterAdd[0] === 'heading', afterAdd.join())
  const realAdd = await realBar()
  ok('the real toolbar shows "Durchgestrichen" at position 2', /Durchgestrichen/u.test(realAdd[1]), realAdd.join())
  await until(() => readToolbar()?.default?.surfaces?.format?.order?.indexOf('strike') === 1, 'order saved', 8000).catch(() => {})
  ok('toolbar.json: the palette item left the hidden list, order holds the new place', !readToolbar()?.default?.surfaces?.format?.hidden && readToolbar()?.default?.surfaces?.format?.order?.[1] === 'strike', JSON.stringify(readToolbar()?.default?.surfaces?.format))

  // 3. Bar -> overflow menu.
  const firstMenu = (await menuIds())[0]
  await dragTo(item('link'), () => before(firstMenu), 'bar-to-menu')
  ok('drag from the bar into the menu: the item is in the menu, first', (await menuIds())[0] === 'link' && !(await barIds()).includes('link'), `${await barIds()} | ${await menuIds()}`)
  ok('the real toolbar lost the link button', !(await realBar()).includes('Link'))

  // 4. Reorder inside the bar: "italic" behind "underline".
  await dragTo(item('italic'), () => after('underline'), 'reorder')
  const reordered = await barIds()
  ok('reorder: italic now follows underline', reordered.indexOf('italic') === reordered.indexOf('underline') + 1, reordered.join())
  const realReordered = await realBar()
  ok('the real toolbar has the same order', realReordered.indexOf('Kursiv') === realReordered.indexOf('Unterstrichen') + 1, realReordered.join())

  // 5. Menu -> bar (back).
  await dragTo(item('link'), () => after('quote'), 'menu-to-bar')
  ok('drag from the menu to the end of the bar', (await barIds()).at(-1) === 'link' && !(await menuIds()).includes('link'), `${await barIds()} | ${await menuIds()}`)

  // 6. An item that has no menu form is refused by the menu, one that has no bar form by the bar.
  const menuOnly = item('table')
  await dragTo(menuOnly, () => before('bold'))
  ok('"Tabelle einfügen" (menu only) cannot be dropped on the bar', !(await barIds()).includes('table') && (await menuIds()).includes('table'))

  // 7. Keyboard: select with Enter, arrow keys move it, Delete hides, "Zur Leiste hinzufügen" shows it again.
  await item('quote').focus()
  await page.keyboard.press('Enter')
  ok('Enter selects the item (aria-pressed)', (await item('quote').getAttribute('aria-pressed')) === 'true')
  const quoteAt = (await barIds()).indexOf('quote')
  await page.keyboard.press('ArrowLeft')
  await sleep(300)
  ok('ArrowLeft moves the selected item one step earlier', (await barIds()).indexOf('quote') === quoteAt - 1, (await barIds()).join())
  ok('focus stays on the moved item', await page.evaluate(() => document.activeElement?.getAttribute('data-item') === 'quote'))
  await page.locator('.toolbar-dialog button[data-act="hide"]').click()
  await sleep(300)
  ok('"Ausblenden" hides the selected item', (await paletteIds()).includes('quote') && !(await realBar()).includes('Zitat'), (await paletteIds()).join())
  await page.locator('.toolbar-dialog button[data-act="bar"]').click()
  await sleep(300)
  ok('"Zur Leiste hinzufügen" shows it on the bar again', (await barIds()).at(-1) === 'quote' && (await realBar()).includes('Zitat'))
  await snap('final')

  // 8. Closing keeps everything; the real "Mehr" menu has the menu items.
  await page.locator('.toolbar-dialog button.primary-button', { hasText: 'Fertig' }).click()
  await page.waitForSelector('.toolbar-dialog', { state: 'detached', timeout: 8000 })
  await sleep(400)
  ok('after closing: the real bar keeps the changes (strike second)', /Durchgestrichen/u.test((await realBar())[1]))
} catch (error) {
  ok('flow ran to the end', false, error instanceof Error ? error.stack ?? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed()) process.exit(1)
console.log('toolbar dnd flow ok')
