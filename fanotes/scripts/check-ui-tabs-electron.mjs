// Real Electron: a click in the sidebar opens the preview tab, which the next click replaces; an edit, a double click or a pin keeps it (FN-57);
// typing in a new note replaces its title, and the note takes that name when it is left (FN-43); pen or keyboard per note (FN-53).
import fs from 'node:fs'
import { sleep, until } from './lib/desktop-flow.mjs'
import { uiFlow } from './lib/ui-flow.mjs'

await uiFlow('ui tabs electron', { 'Kurz.md': '# Kurz\n' }, async ({ page, vault, file, ok, step, row, editorText, endOf }) => {
  const tabs = () => page.evaluate(() => [...document.querySelectorAll('.note-tab')].map((tab) => `${tab.title.replace(/\.md$/u, '')}${tab.classList.contains('is-preview') ? '*' : ''}${tab.classList.contains('active') ? '!' : ''}`).join(' '))
  const tabsAre = async (name, wanted) => { await until(async () => (await tabs()) === wanted, wanted, 8000).catch(() => undefined); ok(name, (await tabs()) === wanted, await tabs()) }
  const closeAll = async () => {
    for (let left = await page.locator('.note-tab').count(); left > 0; left -= 1) { await page.locator('.note-tab.active .tab-close, .note-tab .tab-close').first().click(); await sleep(500) }
  }

  await step('FN-57', async () => {
    await closeAll()
    await row('Alpha').click(); await tabsAre('one click opens the preview tab', 'Alpha*!')
    await row('Beta').click(); await tabsAre('the next click takes its place', 'Beta*!')
    await endOf(); await page.keyboard.type(' dazu')
    await tabsAre('an edit makes it a normal tab', 'Beta!')
    await row('Gamma').click(); await tabsAre('an edited tab stays when another note is clicked', 'Beta Gamma*!')
    await row('Delta').dblclick(); await sleep(400); await tabsAre('a double click opens a tab that stays, in place of the preview', 'Beta Delta!')
    await row('Alpha').click(); await tabsAre('and the next click leaves it alone', 'Beta Delta Alpha*!')
    await page.locator('.note-tab.active .note-tab-main').dblclick(); await tabsAre('a double click on the tab keeps it', 'Beta Delta Alpha!')
    await row('Gamma').click(); await tabsAre('three kept tabs and a preview', 'Beta Delta Alpha Gamma*!')
    await page.locator('.note-tab.active').click({ button: 'right' })
    await page.locator('.tab-context-menu button', { hasText: /anheften/iu }).first().click()
    await until(async () => page.evaluate(() => Boolean(document.querySelector('.note-tab.is-pinned:not(.is-preview)'))), 'pinned')
    await row('Kurz').click(); await sleep(900)
    ok('a pinned tab is kept as well', /(?:^| )Gamma(?: |$)/u.test(await tabs()) && / Kurz\*!/u.test(await tabs()), await tabs())
    await until(() => fs.readFileSync(file('Beta.md'), 'utf8').includes(' dazu'), 'the typed text on disk')
    ok('what was typed is on disk', true)
  })

  await step('FN-43', async () => {
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+n')
    await until(() => fs.readdirSync(vault).some((name) => /^Unbenannt/u.test(name)) || fs.existsSync(file('Eingang')), 'the new note')
    await until(async () => /Unbenannt/u.test(await editorText()), 'the new note in the editor')
    await sleep(700)
    await page.keyboard.type('Optik')
    await sleep(300)
    const typed = await editorText()
    ok('typing in a new note replaces its title', /^(?:#\s*)?Optik\s*$/u.test(typed.trim()), JSON.stringify(typed))
    await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.type('Licht bricht sich.')
    await sleep(300)
    await row('Alpha').click()
    const named = () => fs.readdirSync(vault, { recursive: true }).find((name) => /(?:^|\/)Optik\.md$/u.test(String(name)))
    await until(() => Boolean(named()), 'the note under its title')
    await until(() => fs.readFileSync(file(named()), 'utf8').includes('Licht bricht sich.'), 'its text on disk', 8000).catch(() => undefined)
    const text = fs.readFileSync(file(named()), 'utf8')
    ok('it takes that title as its name when it is left', text.startsWith('# Optik\n') && text.includes('Licht bricht sich.'), JSON.stringify(text.slice(0, 80)))
    ok('leaving it shows no error', await page.locator('.toast.error').count() === 0, (await page.locator('.toast.error').allInnerTexts()).join(' | '))
    ok('and no copy under the old name stays', !fs.readdirSync(vault, { recursive: true }).some((name) => /Unbenannt/u.test(String(name))))

    // Names a note does not take by itself: the calendar's in the main folder, a conflict copy's. No message either.
    for (const title of ['Kalender', 'Optik (Konflikt Laptop 2026-12-25 20-15)']) {
      const before = new Set(fs.readdirSync(vault, { recursive: true }).map(String))
      await page.locator('.cm-content').click()
      await page.keyboard.press('Control+n')
      const added = () => fs.readdirSync(vault, { recursive: true }).map(String).find((name) => /(?:^|\/)Unbenannt[^/]*\.md$/u.test(name) && !before.has(name))
      await until(() => Boolean(added()), 'another new note')
      await until(async () => /Unbenannt/u.test(await editorText()), 'it in the editor'); await sleep(700)
      const first = added()
      await page.keyboard.type(title); await sleep(300)
      if (title === 'Kalender') { await row('Alpha').click(); await sleep(60) }
      await row('Beta').click(); await until(async () => /Ein Satz in Beta/u.test(await editorText()), 'the next note'); await sleep(2500)
      ok(`a new note titled "${title}" keeps its first name`, !first.includes('/') && fs.readFileSync(file(first), 'utf8').startsWith(`# ${title}`) && await page.locator('.toast.error').count() === 0, JSON.stringify([first, fs.readFileSync(file(first), 'utf8'), await page.locator('.toast.error').allInnerTexts(), fs.readdirSync(vault)]))
      // This note has the name the first new one had a moment ago: its text once went into that one.
      ok('and the note named before keeps its own text', fs.readFileSync(file(named()), 'utf8') === text)
      fs.rmSync(file(first)); await until(async () => await row(first.replace(/\.md$/u, '')).count() === 0, 'its row is gone')
    }
  })

  await step('FN-53', async () => {
    await page.evaluate(() => localStorage.removeItem('fanotes.docInputMode.v1'))
    const pen = () => page.evaluate(() => document.querySelector('.mode-switch button[aria-label="Tastatur"]')?.getAttribute('aria-pressed') === 'false')
    await row('Alpha').dblclick(); await sleep(700)
    if (!await pen()) { await page.locator('.mode-switch button').nth(1).click(); await until(pen, 'the pen') }
    await row('Delta').click(); await until(async () => /Delta/u.test(await editorText()), 'Delta'); await sleep(500)
    ok('the pen chosen in one note is not the mode of the next', !await pen())
    await row('Alpha').click(); await sleep(900)
    ok('and the first note still has its pen', await pen())
    await page.locator('.mode-switch button').first().click(); await sleep(300)
  })
})
