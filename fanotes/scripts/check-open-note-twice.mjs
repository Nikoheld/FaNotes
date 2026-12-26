// A note asked for again while it is still being read opens (real Electron under Xvfb, synthetic vault). The second click used
// to cancel the first and open nothing itself: a click on the note the start was opening, or a double click on a slow note,
// left the page empty or the earlier note on screen. The text of every note is handed over late here, so that the second click
// always comes in between. Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, describeApp, launch, openFile, sleep, stop } from './lib/desktop-flow.mjs'

const LATE = 1500
const { ok, failed, count } = createReporter()
const profile = createProfile('twice-')
for (const name of ['Anfang', 'Biologie', 'Chemie', 'Deutsch', 'Englisch', 'Franz']) fs.writeFileSync(path.join(profile.vault, `${name}.md`), `# ${name}\n\nText von ${name}.\n`)
process.env.FANOTES_TEST_READ_DELAY = path.join(profile.temporary, 'read-delay')
const hold = (ms) => fs.writeFileSync(process.env.FANOTES_TEST_READ_DELAY, String(ms))
hold('hold') // until the click below is made, however slow the computer is
const app = launch(profile)
let browser
try {
  let page
  ({ browser, page } = await connect(app))
  // 18 s after its own opening is through, the start reads the folder again and opens a note if none is there: ask before that.
  const shows = (name, timeout = 8000) => page.locator('.cm-content', { hasText: `Text von ${name}.` }).first().waitFor({ timeout }).then(() => true, () => false)

  ok('the start is still opening its note', await page.locator('.cm-content').count() === 0)
  await openFile(page, 'Anfang')
  await sleep(150)
  hold(0)
  ok('a click on the note the start is opening: it opens', await shows('Anfang', 20_000))

  hold(LATE)
  await openFile(page, 'Biologie')
  await sleep(150)
  await openFile(page, 'Biologie')
  ok('two clicks on a slow note: it opens', await shows('Biologie'))
  ok('it has one tab', await page.locator('.note-tab-main', { hasText: 'Biologie' }).count() === 1)

  // Another note in between: the last click decides, whichever is read first.
  await openFile(page, 'Chemie')
  await sleep(100)
  await openFile(page, 'Biologie')
  await sleep(LATE + 1500)
  ok('back to the open note while another is read: it stays', await shows('Biologie', 1000))
  await openFile(page, 'Chemie')
  await sleep(100)
  await openFile(page, 'Biologie')
  await sleep(100)
  await openFile(page, 'Chemie')
  ok('and to the other one again: that one opens', await shows('Chemie'))

  // A, B, A with both still being read: A was asked for last, and B's read, which ends after it, must not replace it.
  await openFile(page, 'Deutsch')
  await sleep(100)
  await openFile(page, 'Englisch')
  await sleep(100)
  await openFile(page, 'Deutsch')
  ok('A, B, A while both are read: A opens', await shows('Deutsch'))
  await sleep(LATE + 500)
  ok('and A stays', await shows('Deutsch', 500))

  // A read that fails: both clicks end with its error on screen, and the next click reads again.
  if (process.getuid?.() === 0) console.log('NOT RUN: the unreadable note (root ignores file modes)')
  else {
    const file = path.join(profile.vault, 'Franz.md')
    fs.chmodSync(file, 0o000)
    await openFile(page, 'Franz')
    await sleep(150)
    await openFile(page, 'Franz')
    ok('a joined read that fails shows its error', await page.locator('.toast.error').first().waitFor({ timeout: 8000 }).then(() => true, () => false))
    ok('the note before it stays on screen', await shows('Deutsch', 500))
    fs.chmodSync(file, 0o644)
    await openFile(page, 'Franz')
    ok('the next click reads it again: it opens', await shows('Franz'))
  }
} catch (error) {
  console.log(`diagnostics: ${describeApp(app)}`)
  ok('the check ran to its end', false, error?.message ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`open-note-twice: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
