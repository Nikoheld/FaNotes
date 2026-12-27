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

  await step('the last search is there again', async () => {
    const chosen = () => field.evaluate((input) => input.value.slice(input.selectionStart, input.selectionEnd))
    const box = page.locator('.sidebar .sidebar-search input[aria-label="Im ganzen Vault suchen"]')
    await page.keyboard.press('Control+Shift+F'); await field.waitFor()
    await page.keyboard.press('Control+a'); await page.keyboard.type('Satz')
    await hits.nth(1).waitFor()
    await hits.first().click(); await panel.waitFor({ state: 'detached' })
    ok('after a hit the field in the sidebar is empty, so it looks like no filter', await box.inputValue() === '', await box.inputValue())
    await page.keyboard.press('Control+Shift+F'); await field.waitFor()
    await hits.nth(1).waitFor({ timeout: 8000 }).catch(() => undefined)
    ok('opened again, the search shows the words and hits from before', await field.inputValue() === 'Satz' && await hits.count() > 1, `${await field.inputValue()} ${await hits.count()}`)
    ok('the words are selected', await chosen() === 'Satz', await chosen())
    await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' })
    await until(async () => await box.inputValue() === '', 'the empty field', 2000).catch(() => undefined)
    ok('closed again without a change, the sidebar field stays empty', await box.inputValue() === '', await box.inputValue())
    await page.keyboard.press('Control+Shift+F'); await field.waitFor()
    await page.keyboard.type('Kirschbaum')
    ok('typing replaces them', await field.inputValue() === 'Kirschbaum', await field.inputValue())
    await hits.first().waitFor(); await hits.first().focus()
    await page.keyboard.press('Control+Shift+F'); await sleep(200)
    ok('Ctrl+Shift+F in the hits goes back to the field', await chosen() === 'Kirschbaum', await chosen())
    await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' })
    await box.click(); await field.waitFor()
    await page.keyboard.type('Tomaten')
    ok('a click into the sidebar field and typing loses no letter', await field.inputValue() === 'Tomaten', await field.inputValue())
    await field.fill(''); await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' })
    await page.keyboard.press('Control+Shift+F'); await field.waitFor()
    ok('words that were cleared do not come back', await field.inputValue() === '', await field.inputValue())
    await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' })
  })
})
