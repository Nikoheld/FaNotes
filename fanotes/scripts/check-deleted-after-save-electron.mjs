// A note edited or deleted outside FaNotes in the seconds after its own save (real Electron under Xvfb, synthetic vault). On
// Linux the folder watch lost every file that was replaced, and each save replaces one: nothing that happened to the note
// afterwards was reported (electron/folder-watch.cjs). The tab went on as if its file were there, and the next stroke or key
// wrote the deleted note's files anew. The app's own saves, which are reported now too, must not pass for someone else's.
// DELETED_DELAYS=1500,1800 sets the times between save and deletion. Needs `vite build`, xvfb-run and playwright-core
// (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, describeApp, launch, openFile, sleep, stop, until } from './lib/desktop-flow.mjs'

const delays = (process.env.DELETED_DELAYS || '300,1200,1500,1800,2200,3000').split(',').map(Number)
const { ok, failed, count } = createReporter()
const profile = createProfile('deleted-')
// Every round takes its note away, so the last one leaves an empty folder.
const rounds = ['text', 'pen'].flatMap((how) => delays.map((delay) => ({ delay, how }))).map((round, index) => ({ ...round, name: `Notiz ${String.fromCharCode(65 + index)}` }))
const EDITED = 'Bearbeitet'
const file = (name) => path.join(profile.vault, name)
for (const { name } of rounds) fs.writeFileSync(file(`${name}.md`), `# ${name}\n\nText von ${name}.\n`)
fs.writeFileSync(file(`${EDITED}.md`), `# ${EDITED}\n\nText von ${EDITED}.\n`)
const app = launch(profile)
let browser
try {
  let page
  ({ browser, page } = await connect(app))
  const banner = page.locator('.external-banner.is-deleted')
  const notice = page.locator('.external-banner')
  const shown = () => page.locator('.cm-content').first().innerText()

  // Own saves only: every one is on disk before the next, and long enough apart for the watcher to look at each.
  await openFile(page, EDITED)
  await page.locator('.cm-content', { hasText: `Text von ${EDITED}.` }).first().waitFor({ timeout: 20_000 })
  await page.evaluate(() => {
    window.said = []
    new MutationObserver((records) => { for (const { addedNodes } of records) for (const node of addedNodes) if (node.nodeType === 1 && (node.matches('.toast, .external-banner') || node.querySelector('.toast, .external-banner'))) window.said.push(node.textContent) }).observe(document.body, { childList: true, subtree: true })
  })
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  for (let turn = 1; turn <= 4; turn += 1) {
    await page.keyboard.type(` Satz ${turn}.`)
    await until(() => fs.readFileSync(file(`${EDITED}.md`), 'utf8').includes(`Satz ${turn}.`), 'the text is saved', 20_000)
    await sleep(turn % 2 ? 1500 : 300)
  }
  await sleep(2500)
  const said = await page.evaluate(() => window.said)
  ok('own saves are not taken for outside changes', said.length === 0 && await notice.count() === 0, said.join(' | '))
  ok('the typed text is whole and has no copy beside it', (await shown()).includes('Satz 1. Satz 2. Satz 3. Satz 4.') && fs.readdirSync(profile.vault).filter((entry) => entry.startsWith(EDITED)).every((entry) => /^Bearbeitet\.(?:md|famd)$/u.test(entry)), fs.readdirSync(profile.vault).join(', '))

  // Another program writes the note shortly after the app's save, in place or by putting a new file there.
  for (const [index, delay] of [100, 1500, 3000].entries()) {
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(` Hier ${index}.`)
    await until(() => fs.readFileSync(file(`${EDITED}.md`), 'utf8').includes(`Hier ${index}.`), 'the text is saved', 20_000)
    await sleep(delay)
    const outside = `${fs.readFileSync(file(`${EDITED}.md`), 'utf8').trimEnd()} Von aussen ${index}.\n`
    if (index % 2) { fs.writeFileSync(file('.neu.tmp'), outside); fs.renameSync(file('.neu.tmp'), file(`${EDITED}.md`)) } else fs.writeFileSync(file(`${EDITED}.md`), outside)
    ok(`an outside edit ${delay} ms after the save appears in the tab`, await until(async () => (await shown()).includes(`Hier ${index}. Von aussen ${index}.`), 'the edit', 12_000).then(() => true, () => false))
    // The next save must keep it whether or not the tab showed it.
    if (await notice.count()) break
  }

  for (const { name, delay, how } of rounds) {
    const label = `${how}, deleted ${delay} ms after the save`
    await openFile(page, name)
    await page.locator('.cm-content', { hasText: `Text von ${name}.` }).first().waitFor({ timeout: 20_000 })
    if (how === 'pen') {
      if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
      await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
      await sleep(800)
      const box = await page.locator('.unified-paper').first().boundingBox()
      const x = Math.max(box.x, 300) + 150
      const y = Math.max(box.y, 120) + 230
      await page.mouse.move(x, y)
      await page.mouse.down()
      for (let step = 1; step <= 14; step += 1) await page.mouse.move(x + step * 14, y + (step % 3))
      await page.mouse.up()
      await until(() => fs.existsSync(file(`${name}.famd`)), 'the stroke is saved', 20_000)
    } else {
      await page.locator('.cm-content').first().click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(' Mehr.')
      await until(() => fs.readFileSync(file(`${name}.md`), 'utf8').includes('Mehr.'), 'the text is saved', 20_000)
    }
    await sleep(delay)
    const parts = [`${name}.md`, `${name}.famd`].filter((part) => fs.existsSync(file(part)))
    for (const part of parts) fs.renameSync(file(part), path.join(profile.home, part))
    // Without another cue the next look at the folder is two minutes away.
    ok(`${label}: the tab says so`, await banner.first().waitFor({ timeout: 12_000 }).then(() => true, () => false))
    const back = parts.filter((part) => fs.existsSync(file(part)))
    ok(`${label}: its files stay deleted`, back.length === 0, back.join(', '))
  }
} catch (error) {
  ok('the check ran to its end', false, String(error))
  console.log(`diagnostics: ${describeApp(app)}`)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`deleted-after-save: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
