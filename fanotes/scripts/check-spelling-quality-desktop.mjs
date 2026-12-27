// Real desktop app (Electron under Xvfb): a Swiss student types a note with typos. Swiss spelling
// (no ß), subject terms and names stay unmarked, typos are underlined or corrected, an umlaut
// digraph and a lowercase noun after its article are fixed, and Backspace right after an
// autocorrect restores what was typed and keeps the word from being corrected again.
//
//   PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs xvfb-run -a node scripts/check-spelling-quality-desktop.mjs
//
// Needs a built renderer (`vite build`, dist/), xvfb-run and playwright-core.
import fs from 'node:fs'
import path from 'node:path'
import { createProfile, createReporter, connect, launch, openFile, quit, root, sleep, stop, until, dismissNotices } from './lib/desktop-flow.mjs'

if (process.env.FANOTES_SKIP_BROWSER === '1') {
  console.log('spelling quality (desktop): skipped (FANOTES_SKIP_BROWSER=1)')
  process.exit(77)
}
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  console.log('spelling quality (desktop): skipped (no dist/, run vite build)')
  process.exit(77)
}

const profile = createProfile('fanotes-spell-quality-', { spellcheck: true, autocorrect: true })
fs.writeFileSync(path.join(profile.vault, 'Schweiz.md'), '')
const app = launch(profile)
const { ok, failed } = createReporter()
let browser = null
let page = null
const watchdog = setTimeout(() => {
  console.error('watchdog: check did not finish in time')
  void stop(app, browser).finally(() => process.exit(1))
}, 4 * 60_000)

const lines = () => page.evaluate(() => [...document.querySelectorAll('.markdown-editor .cm-line')].map((line) => line.textContent))
const underlined = () => page.evaluate(() => [...document.querySelectorAll('.markdown-editor .cm-spelling-error')].map((mark) => mark.textContent))
const typeLine = async (text, { enter = true } = {}) => {
  // About 65 ms per key: autocorrect answers asynchronously and drops a fix once the user has typed on.
  await page.keyboard.type(text, { delay: 65 })
  if (enter) await page.keyboard.press('Enter')
}

try {
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
  await page.locator('[data-testid="whats-new-close"]').click({ timeout: 4000 }).catch(() => {})
  await openFile(page, 'Schweiz')
  await page.waitForSelector('.markdown-editor .cm-content', { timeout: 30_000 })
  await page.locator('.markdown-editor .cm-content').click()
  // The dictionaries load a few seconds after the note opens; autocorrect waits for them.
  await sleep(9000)
  // Warm-up: the first typo is only corrected once the engine is ready (the machine may be busy).
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await page.keyboard.type('Der Wret ', { delay: 65 })
    await sleep(2500)
    if (/Wert /u.test((await lines()).at(-1) ?? '')) break
  }
  await page.keyboard.press('Enter')

  await typeLine('Die Strasse nach Winterthur ist gross und die Maturarbeit handelt vom Velo.')
  await typeLine('In der Biologie lernen wir, dass die Mitochondrien die Energie liefern, und HCl ist eine Säure.')
  await typeLine('Der Lehrer hat uns den Bidlschirm gezeigt und alle Schüler haben zugeschaut.')
  await typeLine('Das Geschenk ist fuer mich und wir gehen in die schule am Montag.')
  await typeLine('Die Tastatur und der Bildschirm sind neu, aber der Bidlschirm', { enter: false })
  await page.keyboard.type(' ', { delay: 65 })
  await until(async () => /Bildschirm /u.test((await lines()).at(-1) ?? ''), 'the typo before the space is corrected', 15_000)
  // Backspace right after the autocorrect restores the typed word.
  await page.keyboard.press('Backspace')
  await sleep(600)
  const afterBackspace = (await lines()).at(-1) ?? ''
  ok('Backspace after an autocorrect restores the typed word', afterBackspace.endsWith('der Bidlschirm'), afterBackspace.slice(-30))
  await page.keyboard.type(' ist', { delay: 65 })
  await sleep(1500)
  const afterRetype = (await lines()).at(-1) ?? ''
  ok('the restored word is not corrected again', afterRetype.endsWith('der Bidlschirm ist'), afterRetype.slice(-30))
  const marks = await underlined()
  ok('the restored word is underlined as a typo', marks.includes('Bidlschirm'), marks.join(','))

  const text = await lines()
  console.log(JSON.stringify({ underlined: marks, lines: text }, null, 1))
  ok('Swiss spelling without ß is left alone', text[1] === 'Die Strasse nach Winterthur ist gross und die Maturarbeit handelt vom Velo.', text[1])
  ok('subject terms and names are neither underlined nor changed', text[2] === 'In der Biologie lernen wir, dass die Mitochondrien die Energie liefern, und HCl ist eine Säure.', text[2])
  ok('no ß appears anywhere', !text.some((line) => line.includes('ß')), text.join(' | '))
  ok('a typo in a noun is corrected while typing', /den Bildschirm gezeigt/u.test(text[3]), text[3])
  ok('an umlaut digraph becomes the umlaut', /ist für mich/u.test(text[4]), text[4])
  ok('a lowercase noun after its article gets its capital', /in die Schule am Montag/u.test(text[4]), text[4])
  ok('correct words are not underlined', !marks.some((mark) => ['Strasse', 'gross', 'Maturarbeit', 'Velo', 'Mitochondrien', 'HCl', 'Winterthur', 'Säure'].includes(mark)), marks.join(','))
} catch (error) {
  console.error(error)
  ok('the check ran to the end', false, String(error).slice(0, 200))
} finally {
  clearTimeout(watchdog)
  await quit(app, page)
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() === 0 ? 'spelling-quality (desktop) ok' : `spelling-quality (desktop): ${failed()} failed`)
process.exit(failed() === 0 ? 0 : 1)
