// A note deleted outside FaNotes in the seconds after its own save (real Electron under Xvfb, synthetic vault). The app's
// refresh after the save became what the folder watcher compares with, so the watcher never reported the deletion; the tab
// went on as if its file were there, and the next stroke or key wrote the deleted note's files anew. Now the tab says so.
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
const file = (name) => path.join(profile.vault, name)
for (const { name } of rounds) fs.writeFileSync(file(`${name}.md`), `# ${name}\n\nText von ${name}.\n`)
const app = launch(profile)
let browser
try {
  let page
  ({ browser, page } = await connect(app))
  const banner = page.locator('.external-banner.is-deleted')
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
