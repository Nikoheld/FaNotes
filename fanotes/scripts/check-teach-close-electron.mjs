// GlyphenWerk in the real app: "Gemerkt" stands there only for the line that is stored, and a line survives leaving the
// screen or closing the app right after "Beibringen". The app must close also when the reader never answers or fails.
// Needs `npm run build:web` and the stand-alone recognizer. Ink: glyphs of the openly licensed UJI set (recognition bench).
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { BENCH_WRITERS, Page } from './lib/recognition-bench-pages.mjs'

const writer = JSON.parse(readFileSync(path.join(root, 'scripts/fixtures/recognition-bench-ink.json'), 'utf8')).writers[BENCH_WRITERS.tune[0]]
const profile = createProfile('teach-close-', { recognitionLanguage: 'de', autosaveDelay: 3000 })
const report = createReporter()
let app = null
let browser = null
let page = null

const teachScreen = async () => {
  await page.keyboard.press('Control+Shift+G')
  await page.locator('.hand-teach-state strong').first().waitFor({ timeout: 60_000 })
  await sleep(600)
}
const start = async () => {
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
}
const reader = async (mode) => { appendFileSync(`${profile.dialogs}.commands`, `ink-reader\t${mode}\n`); await sleep(300) }
const lines = () => page.evaluate(() => new Promise((resolve, reject) => {
  const request = indexedDB.open('fanotes-ink-personal')
  request.onerror = () => reject(request.error)
  request.onsuccess = () => {
    const count = request.result.transaction('lines').objectStore('lines').count()
    count.onsuccess = () => { request.result.close(); resolve(count.result) }
  }
}))
const outcome = () => page.locator('.hand-teach-outcome').innerText()
/** Writes the shown line, or its first `words` words, with the mouse. */
const write = async (words = 99) => {
  const text = (await page.locator('.hand-teach-text').innerText()).split(' ').slice(0, words).join(' ')
  const sheet = new Page(1)
  sheet.write(writer, text, { x: 0, y: 0, size: 20 })
  const points = sheet.strokes.flatMap((stroke) => stroke.points)
  const [left, top] = [Math.min(...points.map((point) => point.x)), Math.min(...points.map((point) => point.y))]
  const box = await page.locator('.hand-teach-sheet canvas').boundingBox()
  const scale = Math.min(box.width * 0.92 / (Math.max(...points.map((point) => point.x)) - left), box.height * 0.62 / (Math.max(...points.map((point) => point.y)) - top))
  const at = (point) => [box.x + box.width * 0.04 + (point.x - left) * scale, box.y + box.height * 0.2 + (point.y - top) * scale]
  for (const stroke of sheet.strokes) {
    await page.mouse.move(...at(stroke.points[0]))
    await page.mouse.down()
    for (const point of stroke.points.slice(1)) await page.mouse.move(...at(point))
    await page.mouse.up()
  }
}
/** Presses "Beibringen" and records what the screen says until it is done: [ms, reading or done, text]. */
const press = () => page.evaluate(() => new Promise((resolve) => {
  const [log, begin] = [[], performance.now()]
  const reading = () => document.querySelector('.hand-teach-sheet').getAttribute('aria-busy') === 'true'
  document.querySelector('.hand-teach-actions .primary-button').click()
  const look = () => {
    const entry = [Math.round(performance.now() - begin), reading() ? 'reading' : 'done', document.querySelector('.hand-teach-outcome').innerText.split('\n')[0]]
    const last = log.at(-1)
    if (!last || last[1] !== entry[1] || last[2] !== entry[2]) log.push(entry)
    if (log.some((item) => item[1] === 'reading') && entry[1] === 'done') resolve(log)
    else setTimeout(look, 15)
  }
  setTimeout(look, 15)
}))
const kept = /gemerkt/iu
/** Presses "Beibringen" (unless `idle`) and closes at once; answers how long the app was still there. */
const close = async ({ idle = false, again = 0, meanwhile } = {}) => {
  const begin = Date.now()
  app.ending = true
  await page.evaluate((nothing) => {
    if (!nothing) document.querySelector('.hand-teach-actions .primary-button').click()
    window.fanotes.requestClose()
  }, idle).catch(() => {})
  if (again) { await sleep(again); await page.evaluate(() => window.fanotes.requestClose()).catch(() => {}) }
  if (meanwhile) await meanwhile(begin)
  while (!app.exit && Date.now() - begin < 40_000) await sleep(25)
  const ms = Date.now() - begin
  const code = app.exit?.code
  await stop(app, browser)
  return { ms, clean: code === 0, text: `${ms} ms, exit ${code}` }
}
const noteHas = (text) => readdirSync(profile.vault, { recursive: true, withFileTypes: true })
  .some((entry) => entry.isFile() && entry.name.endsWith('.md') && readFileSync(path.join(entry.parentPath, entry.name), 'utf8').includes(text))

try {
  await start()
  const unused = await close({ idle: true })
  report.ok('closing without GlyphenWerk', unused.clean && unused.ms < 6_000, unused.text)

  await start()
  await teachScreen()
  await write()
  const first = await press()
  report.ok('the first line is kept', kept.test(first.at(-1)[2]) && await lines() === 1, JSON.stringify(first))
  await write()
  report.ok('the old message goes when the next line begins', !kept.test(await outcome()), await outcome())
  const second = await press()
  report.ok('while a line is read nothing is called kept', second.filter((entry) => entry[1] === 'reading').every((entry) => !kept.test(entry[2])), JSON.stringify(second))
  report.ok('and then it is stored', kept.test(second.at(-1)[2]) && await lines() === 2)

  // Leaving the screen while the line is read.
  await reader('slow')
  await write()
  await page.evaluate(() => document.querySelector('.hand-teach-actions .primary-button').click())
  await page.keyboard.press('Escape')
  await page.locator('.hand-teach').waitFor({ state: 'detached' })
  await until(async () => await lines() === 3, 'the line is stored after leaving').catch(() => undefined)
  report.ok('a line is kept after leaving the screen', await lines() === 3, await lines())
  await teachScreen()
  await write(3)
  await page.evaluate(() => document.querySelector('.hand-teach-actions .primary-button').click())
  await page.keyboard.press('Escape')
  const told = await page.locator('.toast', { hasText: 'nicht gemerkt' }).waitFor({ timeout: 15_000 }).then(() => true, () => false)
  report.ok('a line that needed an answer is said to be not kept', told && await lines() === 3)

  // Closing the app while the line is read.
  await teachScreen()
  await write()
  const slow = await close()
  await start()
  await teachScreen()
  report.ok('a line survives closing the app right after pressing', slow.clean && await lines() === 4, `${await lines()} of 4 lines, ${slow.text}`)
  const before = await lines()
  await reader('slow')
  await write(3)
  const question = await close()
  report.ok('a question does not hold the app', question.clean && question.ms < 9_000, question.text)

  await start()
  await teachScreen()
  report.ok('and that line is not kept', await lines() === before)
  await reader('fail')
  await write()
  const failed = await close()
  report.ok('a reader that fails does not hold the app', failed.clean && failed.ms < 6_000, failed.text)

  // A reader that never answers; text typed just before closing is saved first, and a second click changes nothing.
  await start()
  await teachScreen()
  await reader('hang')
  await write()
  await page.evaluate(() => document.querySelector('.hand-teach-actions .primary-button').click())
  await page.keyboard.press('Escape')
  await page.locator('.hand-teach').waitFor({ state: 'detached' })
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('Letzter Satz vor dem Beenden')
  const begin = Date.now()
  let saved = null
  const watch = setInterval(() => { if (saved === null && noteHas('Letzter Satz vor dem Beenden')) saved = Date.now() - begin }, 50)
  // Typed while the app waits, so shortly before it goes that the autosave (3 s here) has not run yet.
  const hung = await close({ idle: true, again: 4_000, meanwhile: async (since) => {
    await sleep(6_500 - (Date.now() - since))
    await page.keyboard.type(' und noch ein Wort')
  } })
  clearInterval(watch)
  report.ok('a reader that never answers holds the app for at most 8 s, also with a second click', hung.clean && hung.ms > 7_000 && hung.ms < 11_500, hung.text)
  report.ok('the note is saved before that wait', saved !== null && saved < 2_500, `${saved} ms`)
  report.ok('what is typed during that wait is saved too', noteHas('Letzter Satz vor dem Beenden und noch ein Wort'))
  await start()
  await teachScreen()
  report.ok('all lines are there after the restart', await lines() === before, await lines())
} catch (error) {
  report.ok('the check ran to its end', false, error instanceof Error ? error.message : String(error))
} finally {
  if (app) await stop(app, browser)
  profile.dispose()
}
console.log(`${report.count() - report.failed()}/${report.count()} passed`)
process.exit(report.failed() ? 1 : 0)
