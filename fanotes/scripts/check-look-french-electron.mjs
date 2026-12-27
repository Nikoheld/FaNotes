/**
 * The desktop app in French, where the words are longest: nothing cut off, and names of the user stay as they are.
 *  - the menu of a folder shows the folder's own name ("Mathe" is not turned into "Maths"),
 *  - no page name in the settings is cut off, a long hint beside a text field keeps a readable width,
 *  - the calendar bar never leaves one button alone in a row,
 *  - the kind of a task is "Type", not the species of an animal.
 * Needs a build (dist/), xvfb-run and playwright-core. FANOTES_LOOK_SHOTS=dir keeps the pictures.
 */
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, sleep, stop } from './lib/desktop-flow.mjs'

const shots = process.env.FANOTES_LOOK_SHOTS
const profile = createProfile('fanotes-french-', { uiLanguage: 'fr' })
fs.mkdirSync(path.join(profile.vault, 'Mathe'))
fs.writeFileSync(path.join(profile.vault, 'Mathe', 'Eins.md'), '# Eins\n\nText.\n')
const { ok: check, failed, count } = createReporter()
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  page.setDefaultTimeout(8000)
  await dismissNotices(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `fr-${name}.jpg`), quality: 80 }) } }
  const part = async (name, run) => {
    try { await run() } catch (error) { check(name, false, String(error.message).split('\n')[0]); await shot(`Fehler-${name}`) }
    for (let index = 0; index < 2; index += 1) await page.keyboard.press('Escape')
    await sleep(200)
  }

  await part('folder menu', async () => {
    await page.locator('.file-tree__row', { hasText: 'Mathe' }).first().click({ button: 'right' })
    const name = page.locator('.file-tree__menu-head strong')
    await name.waitFor()
    await sleep(400)
    check('the menu of a folder shows its own name', (await name.textContent()) === 'Mathe', await name.textContent())
    await shot('Ordner')
  })

  await part('tasks', async () => {
    await page.locator('.ribbon > button[aria-label^="Tâches"]').click()
    await page.locator('.homework-composer').waitFor()
    await sleep(400)
    const label = (await page.locator('.homework-composer-row').first().locator('.homework-field > span').nth(1).textContent()).trim()
    check('the kind of a task is called "Type"', label === 'Type', label)
    await shot('Aufgaben')
  })

  await part('calendar', async () => {
    await page.locator('.ribbon > button[title="Calendrier"]').click()
    await page.locator('.cal-toolbar').waitFor()
    for (const width of [1440, 1280, 1152]) {
      await page.setViewportSize({ width, height: 900 })
      await sleep(400)
      const rows = await page.evaluate(() => {
        const lines = []
        for (const node of document.querySelectorAll('.cal-toolbar button, .cal-toolbar h2, .cal-toolbar label')) {
          const box = node.getBoundingClientRect()
          if (!box.width) continue
          const middle = box.top + box.height / 2
          const line = lines.find((entry) => Math.abs(entry.middle - middle) < 12)
          if (line) line.count += 1
          else lines.push({ middle, count: 1 })
        }
        return lines.map((line) => line.count)
      })
      check(`calendar bar at ${width} px: no button alone in a row`, rows.every((row) => row > 1), rows.join())
      await shot(`Kalender-${width}`)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  await part('settings', async () => {
    await page.locator('.ribbon button[title^="Paramètres"]').click()
    await page.locator('.settings-nav nav b').first().waitFor()
    await sleep(400)
    const cut = await page.evaluate(() => [...document.querySelectorAll('.settings-nav nav b')].filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent))
    check('settings: every page name can be read in full', cut.length === 0, cut.join())
    await page.locator('.settings-nav nav button', { hasText: 'MCP' }).click()
    const row = page.locator('.setting-row:has(textarea)').first()
    await row.waitFor()
    await sleep(300)
    const share = await row.evaluate((node) => node.querySelector('.setting-copy').offsetWidth / node.offsetWidth)
    check('settings: the hint beside a text field keeps a third of the row', share > 0.3, share.toFixed(2))
    await shot('Einstellungen')
  })
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed()) { console.error(`${failed()} of ${count()} checks failed`); process.exit(1) }
console.log(`ok: ${count()} checks`)
