// Escape in pen mode closes one thing at a time and never leaves pen mode while a panel or a drafting tool is open (FN-49).
//   1. Figures, function graph, ruler with its panel: first Escape closes it, pen mode stays; the next one leaves pen mode.
//      Once with the focus on the sheet and once with the focus on nothing.
//   2. Figures over the ruler: Figures goes first, then the ruler. Their panels never lie on each other.
//   3. Exactly one tool that draws is marked at a time, and choosing the pen or the eraser leaves Figures.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`pen-escape-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { ok, failed } = createReporter()
const profile = createProfile('pen-escape-', {})
fs.writeFileSync(path.join(profile.vault, 'Skizze.md'), '# Skizze\n\nEine Zeile.\n')
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await openFile(page, 'Skizze')
  const penMode = () => page.locator('.lw-drawing-board.is-input-active').count().then(Boolean)
  const enter = async () => {
    if (!await penMode()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('.lw-drawing-board.is-input-active').waitFor({ timeout: 20_000 })
    await sleep(500)
  }
  const button = (label) => page.locator(`.lw-draw-toolbar button[aria-label="${label}"]`).first()
  /** The tool from the bar, or from the "…" menu. */
  const choose = async (label) => {
    if (!await button(label).count()) await page.locator('button[aria-label="Mehr Werkzeuge"]').first().click()
    await page.locator(`button[aria-label="${label}"], [role="menuitem"]:has-text("${label}"), [role="menuitemcheckbox"]:has-text("${label}")`).first().click()
    await sleep(500)
  }
  const shown = { Figuren: '.lw-figure-library:not(.lw-graph-panel)', Lineal: '.lw-drafting-tool.is-ruler', Funktionsgraph: '.lw-graph-panel' }
  const open = (name) => page.locator(shown[name]).count().then(Boolean)
  const escape = async (blur) => {
    if (blur) await page.evaluate(() => document.activeElement?.blur?.())
    await page.keyboard.press('Escape')
    await sleep(500)
  }
  const drawing = () => page.evaluate(() => ['write', 'draw', 'fill', 'eraser', 'lasso', 'figures', 'laser'].filter((id) => document.querySelector(`button[data-ink-tool="${id}"][aria-pressed="true"]`)))

  for (const blur of [false, true]) {
    const where = blur ? 'focus on nothing' : 'focus on the sheet'
    for (const [name, label] of [['Figuren', 'Figuren'], ['Lineal', 'Lineal'], ['Funktionsgraph', 'Funktionsgraph einfügen']]) {
      await enter()
      await choose(label)
      ok(`${name}, ${where}: it opens`, await open(name))
      await escape(blur)
      ok(`${name}, ${where}: Escape closes it`, !await open(name))
      ok(`${name}, ${where}: pen mode stays`, await penMode())
      await enter()
      if (await open(name)) await choose(label)
      await escape(blur)
      ok(`${name}, ${where}: the next Escape leaves pen mode`, !await penMode())
    }
  }

  await enter()
  await choose('Lineal')
  await choose('Figuren')
  ok('Figures over the ruler: only one panel is shown', await open('Figuren') && await page.locator('.lw-drafting-panel').count() === 0)
  await escape(false)
  ok('Figures over the ruler: Figures goes first, the ruler is still there', !await open('Figuren') && await open('Lineal') && await penMode())
  await escape(false)
  ok('Figures over the ruler: then the ruler goes, pen mode stays', !await open('Lineal') && await penMode())
  await enter()

  await choose('Figuren')
  ok('Figures is the only tool that is marked', String(await drawing()) === 'figures', String(await drawing()))
  await page.locator('button[data-ink-tool="write"]').first().click()
  await sleep(400)
  ok('the pen leaves Figures', !await open('Figuren') && String(await drawing()) === 'write', String(await drawing()))
  await choose('Figuren')
  await page.locator('button[data-ink-tool="eraser"]').first().click()
  await sleep(400)
  ok('the eraser leaves Figures', !await open('Figuren') && String(await drawing()) === 'eraser', String(await drawing()))

  // The eraser button is a switch like the lasso and fill buttons: the second press puts back what was in hand before.
  const tool = (id) => page.locator(`button[data-ink-tool="${id}"]`).first()
  for (const id of ['write', 'draw']) {
    await tool(id).click()
    await tool('eraser').click()
    await sleep(300)
    ok(`eraser button from ${id}: the eraser is in hand`, String(await drawing()) === 'eraser', String(await drawing()))
    await tool('eraser').click()
    await sleep(300)
    ok(`eraser button again: back to ${id}`, String(await drawing()) === id, String(await drawing()))
  }
  await quit(app, page)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `pen-escape-electron: ${failed()} failed` : 'pen-escape-electron: ok')
process.exit(failed() ? 1 : 0)
