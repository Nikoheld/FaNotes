// Real Electron, real keys and mouse: finding and filing notes with few steps.
import { sleep, until } from './lib/desktop-flow.mjs'
import { uiFlow } from './lib/ui-flow.mjs'

await uiFlow('organise electron', {
  'Garten/Obst.md': '# Obst\n\nEin Kirschbaum blüht im April.\n',
  'Garten/Gemüse.md': '# Gemüse\n\nTomaten brauchen Sonne.\n',
}, async ({ page, ok, step, row, editorText }) => {
  const active = () => page.evaluate(() => document.querySelector('.note-tab.active')?.title ?? '')
  const activeIs = async (name, wanted) => { await until(async () => (await active()) === wanted, wanted, 8000).catch(() => undefined); ok(name, (await active()) === wanted, await active()) }
  const panel = page.locator('.search-panel')
  const field = panel.locator('.sidebar-search input')
  const hits = panel.locator('.search-results > button')

  await step('Enter in the search', async () => {
    await row('Alpha').click(); await activeIs('a note is open', 'Alpha.md')
    await page.keyboard.press('Control+Shift+F')
    await field.waitFor()
    await page.keyboard.type('Kirschbaum')
    await hits.first().waitFor({ timeout: 60_000 })
    await page.keyboard.press('Enter')
    await activeIs('Enter opens the first hit', 'Garten/Obst.md')
    ok('and the search is closed', await panel.count() === 0)

    await page.keyboard.press('Control+Shift+F')
    await field.waitFor()
    await page.keyboard.press('Control+a'); await page.keyboard.type('Kirschbaum')
    await hits.first().waitFor()
    // Other word and Enter at once: the hits on the screen are still those of the word before.
    await page.keyboard.press('Control+a'); await page.keyboard.type('Tomaten'); await page.keyboard.press('Enter')
    await activeIs('Enter right after typing waits for the hits of that word', 'Garten/Gemüse.md')

    await page.keyboard.press('Control+Shift+F')
    await field.waitFor()
    await page.keyboard.press('Control+a'); await page.keyboard.type('Zwetschgenwähe'); await page.keyboard.press('Enter')
    await panel.locator('.empty-mini').waitFor(); await sleep(600)
    ok('without a hit the search stays', await panel.count() === 1 && await field.inputValue() === 'Zwetschgenwähe')
    ok('and the open note too', await active() === 'Garten/Gemüse.md', await active())
    await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' })
  })
})
