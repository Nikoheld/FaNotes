// New profile, then an older profile with an existing story and no story setting.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, dismissNotices, launch, quit, stop, until, sleep } from './lib/desktop-flow.mjs'

const profile = createProfile('story-setting-', { diagnosticsEnabled: false, theme: 'light' })
const file = path.join(profile.userData, 'config.json')
const fresh = JSON.parse(fs.readFileSync(file, 'utf8'))
fresh.onboarding.completed = false
fs.writeFileSync(file, JSON.stringify(fresh))
const folder = path.join(profile.vault, 'Deutsch')
fs.mkdirSync(folder)
fs.writeFileSync(path.join(folder, 'Start.md'), '# Start\n')
const scenes = path.join(folder, 'Neue Geschichte.story', 'scenes')
const saved = (text) => fs.existsSync(scenes) && fs.readdirSync(scenes).some((file) => fs.readFileSync(path.join(scenes, file), 'utf8').includes(text))

async function run(legacy) {
  const app = launch(profile)
  let browser
  try {
    const opened = await connect(app, legacy ? '.file-tree__row' : '.first-run-continue')
    browser = opened.browser
    const { page } = opened
    page.setDefaultTimeout(12_000)
    if (!legacy) {
      await page.locator('.first-run-continue').click()
      await page.locator('.file-tree__row').first().waitFor()
    }
    await dismissNotices(page)
    if (legacy) await page.setViewportSize({ width: 940, height: 800 })
    const shot = async (name) => {
      if (process.env.WRITING_SHOTS) await page.screenshot({ path: path.join(process.env.WRITING_SHOTS, name + '.png') })
    }
    const menu = async () => {
      const row = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Deutsch' }).first()
      await row.hover()
      await row.locator('button[aria-haspopup="menu"]').click({ force: true })
      await page.locator('.file-tree__context-menu').waitFor()
      return page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' })
    }
    const palette = async (enabled) => {
      await page.keyboard.press('Control+Shift+p')
      await page.locator('.command-palette input').fill('geschichte')
      const actions = page.locator('.palette-results button:not(.palette-note) strong', { hasText: /Neue Geschichte|Geschichte importieren/u })
      assert.equal(await actions.count(), enabled ? 2 : 0)
      await page.keyboard.press('Escape')
    }
    const toggle = async (enabled) => {
      await page.keyboard.press('Control+,')
      await page.locator('.settings-search input').fill('Geschichten')
      await page.locator('.settings-search-results button', { hasText: 'Geschichten' }).click()
      const control = page.getByRole('switch', { name: 'Geschichten', exact: true })
      assert.equal(await control.getAttribute('aria-checked'), String(!enabled))
      await control.click()
      await page.locator('[role="switch"][aria-label="Geschichten"][aria-checked="' + enabled + '"]').waitFor()
      await shot(enabled ? 'enabled' : 'disabled-while-writing')
      await page.locator('.settings-search input').fill('Statistik')
      await page.locator('.settings-search-results button', { hasText: 'Statistik' }).first().click()
      await page.locator('.stat-kind-list').waitFor()
      assert.equal(await page.getByText('Geschichten', { exact: true }).count(), enabled ? 1 : 0)
      assert.equal(await page.getByText('Wörter in Geschichten', { exact: true }).count(), enabled ? 1 : 0)
      assert.equal((await page.locator('.stat-kinds').getAttribute('aria-label')).includes('Geschichten'), enabled)
      await page.locator('.settings-content footer .primary-button').click()
    }
    await menu()
    const more = page.locator('.file-tree__disclosure', { hasText: 'Mehr' })
    if (await more.count()) await more.click()
    await shot(legacy ? 'legacy' : 'fresh')
    assert.doesNotMatch(await page.locator('.file-tree__context-menu').innerText(), /Geschichte/u)
    await page.keyboard.press('Escape')
    await palette(false)
    // A mouse at rest where the list opens chooses nothing: Enter runs the first command. A mouse that moves does choose.
    const chosen = page.locator('.palette-results button.selected strong').first()
    await page.keyboard.press('Control+p')
    const first = await chosen.innerText()
    const other = page.locator('.palette-results button').nth(5)
    const name = await other.locator('strong').first().innerText()
    const box = await other.boundingBox()
    await page.keyboard.press('Escape')
    await page.locator('.command-palette').waitFor({ state: 'detached' })
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.keyboard.press('Control+p')
    await chosen.waitFor()
    await sleep(500)
    assert.equal(await chosen.innerText(), first)
    await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2 + 2)
    await until(async () => await chosen.innerText() === name, 'a moving mouse chooses its row')
    await page.keyboard.press('Escape')
    console.log('PASS no story actions', legacy ? 'legacy' : 'fresh')
    const paper = page.locator('.wm-page').first()
    if (!legacy) {
      await toggle(true)
      await palette(true)
      const create = await menu()
      await more.click()
      await page.locator('.file-tree__submenu button', { hasText: 'Geschichte importieren' }).waitFor()
      await create.click()
      await paper.click({ position: { x: 200, y: 320 } })
      await page.keyboard.type('Zedernwald')
      await toggle(false)
      await palette(false)
      await paper.waitFor()
      await until(() => saved('Zedernwald'), 'text survives disabling stories')
      await page.locator('.wm-toolbar button').first().click()
      await page.locator('.wm-root').waitFor({ state: 'detached' })
      assert.equal(await (await menu()).count(), 0)
      await page.keyboard.press('Escape')
    } else {
      const row = page.locator('.file-tree__row', { hasText: 'Neue Geschichte' })
      if (!await row.count()) await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Deutsch' }).first().locator('.file-tree__entry-button').click()
      await row.locator('.file-tree__entry-button').click()
      await paper.getByText('Zedernwald').first().waitFor()
      await paper.click({ position: { x: 200, y: 320 } })
      await page.keyboard.press('End')
      await page.keyboard.type(' am See')
      await until(() => saved('Zedernwald am See'), 'existing story saved while disabled')
      await shot('edited')
    }
    await quit(app, page)
  } finally { await stop(app, browser) }
}

try {
  await run(false)
  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(config.settings.storiesEnabled, false)
  delete config.settings.storiesEnabled
  config.settings.theme = 'dark'
  fs.writeFileSync(file, JSON.stringify(config))
  await run(true)
  console.log('PASS story setting, live toggle and editing while off')
} finally { profile.dispose() }
