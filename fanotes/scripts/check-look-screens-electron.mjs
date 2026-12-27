/**
 * Screens that looked right in the code and were wrong in the app, tried in the real desktop app with real keys and clicks:
 *  - the study time page shows all its cards, none lies over another or over the ✕, and the ✕ closes it,
 *  - "Gliederung anzeigen" in the note menu opens the outline, also with the old switch showOutline off,
 *    and with that switch off it stays closed until it is asked for.
 *  - on a phone-wide screen the headings of the settings are not cut off ("Ko…" at the sign-in box).
 * Needs a build (dist/), xvfb-run and playwright-core. FANOTES_LOOK_SHOTS=dir keeps the pictures.
 */
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, NO_REAL_SYNC_HOST, sleep, stop, until } from './lib/desktop-flow.mjs'

const shots = process.env.FANOTES_LOOK_SHOTS
const profile = createProfile('fanotes-look-', { showOutline: false })
fs.writeFileSync(path.join(profile.vault, 'Fuchs.md'), '# Fuchs\n\nEin Satz.\n\n## Zweiter Teil\n')
fs.mkdirSync(path.join(profile.vault, 'Deutsch'), { recursive: true })
const { ok: check, failed, count } = createReporter()
const app = launch(profile, [NO_REAL_SYNC_HOST])
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  page.setDefaultTimeout(8000)
  await dismissNotices(page)
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }
  await page.locator('.file-tree__row', { hasText: 'Fuchs' }).first().dblclick()
  await page.locator('.cm-content').waitFor()

  await sleep(500)
  check('with the old switch off the outline does not open by itself', await page.locator('.right-inspector').count() === 0)

  await page.keyboard.press('Control+p')
  await page.locator('.command-palette input').first().waitFor()
  await page.keyboard.type('Lernzeit')
  await page.locator('.palette-results button.selected', { hasText: 'Lernzeit' }).waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.study-overview').waitFor({ timeout: 20_000 }).catch(async (error) => { await shot('Lernzeit-fehlt'); throw error })
  await sleep(500)
  const study = await page.evaluate(() => {
    const view = document.querySelector('.study-overview').getBoundingClientRect()
    const boxes = [...document.querySelectorAll('.study-overview :is(.study-card, .study-panel)')].map((node) => node.getBoundingClientRect())
    const over = []
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b, k) => {
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) over.push([i, i + 1 + k])
    }))
    const close = document.querySelector('.study-overview button[aria-label="Lernzeit schließen"]').getBoundingClientRect()
    const hit = document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2)
    return { cards: boxes.length, over, outside: boxes.filter((box) => box.right > view.right + 1 || box.left < view.left - 1 || box.width < 40).length, closeFree: Boolean(hit?.closest('button[aria-label="Lernzeit schließen"]')) }
  })
  await shot('Lernzeit')
  check('study time: at least two cards, none over another or outside the page', study.cards >= 2 && study.over.length === 0 && study.outside === 0, JSON.stringify(study))
  check('study time: nothing covers the ✕', study.closeFree, JSON.stringify(study))
  await page.locator('.study-overview button[aria-label="Lernzeit schließen"]').click()
  check('study time: the ✕ closes the page', await until(() => page.locator('.study-overview').count().then((n) => n === 0), 'page closed', 4000).then(() => true, () => false))

  await page.locator('button[aria-label="Weitere Notizaktionen"]').click()
  await page.locator('.editor-more-menu button', { hasText: 'Gliederung anzeigen' }).click()
  check('the outline opens from the note menu', await page.locator('.right-inspector', { hasText: 'Zweiter Teil' }).waitFor({ timeout: 4000 }).then(() => true, () => false))
  await shot('Gliederung')

  await page.keyboard.press('Control+,')
  await page.locator('.settings-nav nav button[aria-label^="Konto & Sync"]').first().click()
  await page.locator('.sync-mode-switch').waitFor()
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await sleep(500)
    const cut = await page.evaluate(() => {
      const card = document.querySelector('.sync-account-card').getBoundingClientRect()
      const titles = [...document.querySelectorAll('.setting-card-title')].filter((node) => node.getClientRects().length)
      return {
        titles: titles.length,
        cut: titles.flatMap((node) => [...node.children]).filter((node) => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline').map((node) => node.textContent.trim()),
        outside: [...document.querySelectorAll('.sync-account-card .setting-card-title *')].filter((node) => node.getBoundingClientRect().right > card.right + 1).length,
      }
    })
    check(`settings at ${width} px: the heading of the sign-in box is there in full, with its switch inside the box`, cut.titles > 0 && cut.cut.length === 0 && cut.outside === 0, JSON.stringify(cut))
    await shot(`Konto-${width}`)
  }
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed()) { console.error(`${failed()} of ${count()} checks failed`); process.exit(1) }
console.log(`ok: ${count()} checks`)
