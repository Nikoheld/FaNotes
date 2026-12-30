// Real Electron: dialogs stand above the writing mode (FN-44), Enter ends a list (FN-51), the undo message goes by itself (FN-63),
// a changed repeat rule for one event of a series asks first, the reset dialog (FN-64), a narrow window folds the sidebar (FN-91), the touch menu keeps off the sidebar (FN-92).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { sleep, until } from './lib/desktop-flow.mjs'
import { uiFlow } from './lib/ui-flow.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

// A daily event that began last week, so every day in view is a later one of the series.
const lastWeek = new Date(Date.now() - 8 * 86_400_000)
const day = `${lastWeek.getFullYear()}-${String(lastWeek.getMonth() + 1).padStart(2, '0')}-${String(lastWeek.getDate()).padStart(2, '0')}`
const now = new Date()
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
const calendar = { version: 1, calendars: [{ id: 'personal', name: 'Persönlich', color: '#7f6df2', visible: true }], events: [{ id: 'chor', calendarId: 'personal', title: 'Chor', start: `${day}T10:00`, end: `${day}T11:00`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'daily', recurrenceUntil: null, exceptionDates: [] },
  { id: 'turnen', calendarId: 'personal', title: 'Turnen', start: `${today}T14:00`, end: `${today}T15:00`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'weekly', recurrenceUntil: null, exceptionDates: [] }] }

const { serializeFamd, emptyFamdPayload, parseFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
/** A handwriting note with one stroke. */
const inkNote = (title) => serializeFamd(`# ${title}\n`, { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), paperStyle: 'lines', textFields: [], ink: {
  schemaVersion: 1, title, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  strokes: [{ color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', points: Array.from({ length: 20 }, (_, index) => ({ x: 0.3 + index * 0.01, y: 0.6, t: index * 8, pressure: 0.5 })) }],
} })
/** Double click with the mouse and the pen, double tap with the finger; the time between the two in ms. */
const DOUBLE_CLICKS = [['Maus', 150], ['Maus', 350], ['Maus', 480], ['Stift', 150], ['Stift', 350], ['Finger', 150], ['Finger', 350]]

await uiFlow('ui dialogs electron', {
  ...Object.fromEntries(DOUBLE_CLICKS.map(([tool, gap]) => [`Tinte ${tool} ${gap}.famd`, inkNote(`Tinte ${tool} ${gap}`)])),
  'Tinte einmal.famd': inkNote('Tinte einmal'),
  'Kalender.md': `# Kalender\n\n<!-- fanotes-calendar-v1\n${JSON.stringify(calendar, null, 2)}\n-->\n`,
  'Liste.md': '# Liste\n\n- eins\n',
  'Lang.md': `# Lang\n\n${Array.from({ length: 200 }, (_, index) => `Das Suchwort Kirschbaum steht in Zeile ${index + 1}.`).join('\n\n')}\n`,
  'Viele/Notiz.md': '# Notiz\n',
}, async ({ page, file, ok, step, row, editorText, endOf }) => {
  await step('FN-51', async () => {
    await row('Liste').click(); await until(async () => (await editorText()).includes('eins'), 'the list')
    await endOf()
    // With one item before it, the empty one used to stay and got a blank line above it instead.
    await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.keyboard.type('danach')
    await until(() => fs.readFileSync(file('Liste.md'), 'utf8').includes('danach'), 'the list on disk')
    const text = fs.readFileSync(file('Liste.md'), 'utf8')
    ok('Enter on an empty item ends the list', /- eins\n+danach/u.test(text), JSON.stringify(text))
  })

  await step('FN-63', async () => {
    await row('Delta').click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Papierkorb' }).first().click()
    const confirm = page.locator('.confirm-dialog .danger-button, .confirm-dialog .primary-button')
    if (await confirm.first().waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.first().click()
    const toast = page.locator('.toast', { hasText: 'Papierkorb' })
    await toast.first().waitFor()
    await page.mouse.move(700, 500)
    await until(async () => await toast.count() === 0, 'the message is gone', 14_000)
    ok('"In den Papierkorb verschoben" goes by itself', true)
  })

  await step('FN-64', async () => {
    await page.keyboard.press('Control+,')
    await page.locator('.settings-search input').fill('Verhalten zurücksetzen')
    await page.locator('.settings-nav button, .settings-search-results button', { hasText: 'Verhalten zurücksetzen' }).first().click()
    const dialog = page.locator('.settings-reset-dialog')
    await dialog.waitFor(); await sleep(300)
    ok('the search opens the reset dialog itself', true)
    const inside = () => page.evaluate(() => Boolean(document.activeElement?.closest('.settings-reset-dialog')))
    ok('the focus is in the dialog', await inside())
    let kept = true
    for (let press = 0; press < 5; press += 1) { await page.keyboard.press('Tab'); kept &&= await inside() }
    ok('Tab stays in the dialog', kept)
    await page.keyboard.press('Escape'); await sleep(300)
    ok('Escape closes the dialog and leaves the settings open', await dialog.count() === 0 && await page.locator('.settings-nav').count() === 1)
    await page.locator('.settings-content footer .primary-button').click(); await sleep(300)
  })

  await step('FN-44', async () => {
    const folder = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Viele' }).first()
    await folder.hover()
    await folder.locator('button[aria-haspopup="menu"]').click({ force: true })
    await page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' }).click()
    await page.locator('.wm-page').first().waitFor({ timeout: 60_000 }); await sleep(800)
    const story = file('Viele/Neue Geschichte.story')
    await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
    await page.keyboard.type('Es war einmal.')
    const onTop = (selector) => page.evaluate((wanted) => {
      const box = document.querySelector(wanted)?.getBoundingClientRect()
      return Boolean(box && document.elementFromPoint(box.x + box.width / 2, box.y + 20)?.closest(wanted))
    }, selector)
    await page.keyboard.press('Control+Shift+p'); await page.locator('.command-palette').waitFor()
    ok('the command palette stands above the writing mode', await onTop('.command-palette'))
    await page.keyboard.press('Escape'); await sleep(300)
    await page.keyboard.press('Control+,'); await page.locator('.settings-nav').waitFor(); await sleep(300)
    ok('the settings as well', await onTop('.settings-nav'))
    await page.locator('.settings-content footer .primary-button').click(); await sleep(300)
    ok('the writing mode is still open behind them', await page.locator('.wm-page').count() > 0)
    await page.keyboard.press('Control+o'); await page.locator('.command-palette input').waitFor()
    await page.keyboard.type('Gamma'); await sleep(400); await page.keyboard.press('Enter')
    await until(async () => await page.locator('.wm-root').count() === 0 && /Gamma/u.test(await editorText()), 'the note instead of the story')
    const scenes = vaultFiles(story).filter((name) => name.startsWith('scenes/')).map((name) => fs.readFileSync(path.join(story, name), 'utf8')).join('')
    ok('a note opened there shows itself, the story is saved', scenes.includes('Es war einmal.'))
  })

  await step('FN-92', async () => {
    const cdp = await page.context().newCDPSession(page)
    await row('Lang').click(); await until(async () => /Kirschbaum/u.test(await editorText()), 'Lang'); await sleep(500)
    const at = await page.evaluate(() => {
      const line = [...document.querySelectorAll('.cm-line')].find((item) => item.innerText.startsWith('Das Suchwort') && item.getBoundingClientRect().top > 260)
      const box = line.getBoundingClientRect()
      return { x: box.left + 10, y: box.top + box.height / 2 }
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at, id: 1 }] })
    await sleep(800)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.locator('.cm-touch-menu').waitFor(); await sleep(200)
    const edges = await page.evaluate(() => ({ menu: document.querySelector('.cm-touch-menu').getBoundingClientRect().left, sidebar: document.querySelector('.app-body > .sidebar').getBoundingClientRect().right }))
    ok('the touch menu keeps off the sidebar', edges.menu >= edges.sidebar, JSON.stringify(edges))
    await page.locator('.cm-content').click()
  })

  // A double click keeps the note open. In a narrow window its second click must not meet the page the sidebar gave way to.
  await step('FN-91, double click', async () => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(700)
    const shown = () => page.evaluate(() => !document.querySelector('.app-body > .sidebar').classList.contains('is-hidden'))
    const strokes = (name) => { const { ink } = parseFamd(fs.readFileSync(file(name), 'utf8')).payload; const sheet = typeof ink?.drawingJson === 'string' ? JSON.parse(ink.drawingJson) : ink; return sheet.strokes.length }
    await page.evaluate(() => {
      window.__onPage = 0
      window.addEventListener('pointerdown', (event) => { if (event.target instanceof Element && event.target.closest('.paper-view')) window.__onPage += 1 }, true)
    })
    const pick = async (name, tool, gap) => {
      await page.evaluate((path) => { const key = 'fanotes.docInputMode.v1'; localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), [path]: true })); window.__onPage = 0 }, name)
      if (!await shown()) { await page.locator('button[aria-label="Seitenleiste einblenden"]').first().click(); await sleep(500) }
      const item = page.locator(`.file-tree__entry-button[data-path="${name}"]`)
      await item.scrollIntoViewIfNeeded(); await sleep(200)
      const box = await item.boundingBox()
      const at = { x: Math.round(box.x + 70), y: Math.round(box.y + box.height / 2) }
      const once = async (clickCount) => {
        if (tool === 'Finger') { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at, id: 1 }] }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); return }
        const pointer = { ...at, button: 'left', clickCount, pointerType: tool === 'Stift' ? 'pen' : 'mouse' }
        await cdp.send('Input.dispatchMouseEvent', { ...pointer, type: 'mousePressed', buttons: 1, force: 0.5 })
        // A pen never stands quite still.
        if (tool === 'Stift') await cdp.send('Input.dispatchMouseEvent', { ...pointer, x: at.x + 2, y: at.y + 1, type: 'mouseMoved', buttons: 1, force: 0.5 })
        await cdp.send('Input.dispatchMouseEvent', { ...pointer, type: 'mouseReleased', buttons: 0 })
      }
      if (tool === 'Maus') await page.mouse.move(at.x, at.y)
      const begun = Date.now()
      await once(1)
      if (gap) { await sleep(Math.max(0, gap - (Date.now() - begun))); await once(2) }
      return Date.now() - begun
    }
    // The whole page in the window: nothing around it is scrolled sideways, before and after the sidebar folds.
    const aside = () => page.evaluate(() => { let most = 0; for (let item = document.querySelector('.workspace'); item; item = item.parentElement) most = Math.max(most, Math.abs(item.scrollLeft)); return most + Math.max(0, document.querySelector('.workspace').getBoundingClientRect().right - window.innerWidth) })
    for (const [tool, gap] of DOUBLE_CLICKS) {
      const name = `Tinte ${tool} ${gap}.famd`
      const took = await pick(name, tool, gap)
      const early = await aside()
      await sleep(3000) // the page is saved by itself after the pen rests
      const seen = { strokes: strokes(name), onPage: await page.evaluate(() => window.__onPage), folded: !await shown(), stays: await page.locator('.note-tab:not(.is-preview)', { hasText: name.replace('.famd', '') }).count() === 1, took, aside: Math.max(early, await aside()) }
      ok(`${tool}, ${gap} ms: the window is not scrolled sideways`, seen.aside === 0, JSON.stringify(seen))
      ok(`${tool}, two clicks within ${gap} ms in a narrow window: none meets the page, no stroke is added, then the sidebar folds`, seen.strokes === 1 && seen.onPage === 0 && seen.folded, JSON.stringify(seen))
      if (tool !== 'Finger') ok(`${tool}, ${gap} ms: the note stays open in a tab of its own`, seen.stays, JSON.stringify(seen))
    }
    await pick('Tinte einmal.famd', 'Maus', 0); await sleep(1500)
    ok('one click still makes room for the page', !await shown())
    await cdp.send('Emulation.clearDeviceMetricsOverride'); await sleep(500)
  })

  await step('FN-91', async () => {
    const cdp = await page.context().newCDPSession(page)
    const width = async (value) => { await cdp.send('Emulation.setDeviceMetricsOverride', { width: value, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(700) }
    const shown = () => page.evaluate(() => !document.querySelector('.app-body > .sidebar').classList.contains('is-hidden'))
    ok('a wide window shows the sidebar', await shown())
    await width(480); ok('a narrow one folds it away', !await shown())
    await page.locator('button[aria-label="Seitenleiste einblenden"]').first().click(); await sleep(400)
    await row('Alpha').click(); await sleep(1200)
    ok('it can be opened there and makes room for the note that was picked', !await shown() && /Alpha/u.test(await editorText()))
    await width(1200); ok('a wide window shows it again', await shown())
    await page.locator('button[aria-label="Seitenleiste einklappen"]').first().click(); await sleep(300)
    await width(480); await width(1200); ok('a sidebar folded by hand stays folded', !await shown())
  })

  await step('repeat rule for one event', async () => {
    const events = () => JSON.parse(/<!-- fanotes-calendar-v1\n([\s\S]*?)\n-->/u.exec(fs.readFileSync(file('Kalender.md'), 'utf8'))[1]).events.filter((event) => event.id !== 'turnen')
    await page.getByRole('button', { name: 'Kalender öffnen' }).click()
    await page.locator('.cal-event', { hasText: 'Chor' }).first().click()
    const editor = page.locator('.cal-editor')
    await editor.waitFor()
    const rule = editor.locator('label', { hasText: 'Wiederholung' }).locator('select')
    const save = editor.locator('button[type="submit"]')
    const choice = editor.locator('.cal-rule-choice')
    await editor.locator('.cal-editor-title').fill('Chorprobe')
    await rule.selectOption('weekly')
    await save.click()
    ok('a new repeat rule for one event asks before anything is saved', await choice.waitFor({ timeout: 4000 }).then(() => true, () => false) && events().length === 1 && events()[0].recurrence === 'daily', JSON.stringify(events().map((event) => [event.title, event.recurrence])))
    await choice.locator('button', { hasText: 'Zurück' }).click()
    ok('"back" keeps the editor and everything typed', await choice.count() === 0 && await rule.inputValue() === 'weekly' && await editor.locator('.cal-editor-title').inputValue() === 'Chorprobe')
    await save.click(); await choice.locator('button', { hasText: 'Ganze Serie ändern' }).click()
    await until(() => events()[0].recurrence === 'weekly', 'the series with its new rule')
    ok('"whole series" saves the rule and the other changes', events().length === 1 && events()[0].title === 'Chorprobe', JSON.stringify(events()))
    await editor.waitFor({ state: 'detached' })
    await page.locator('.cal-event', { hasText: 'Chorprobe' }).first().click()
    await editor.locator('.cal-editor-title').fill('Konzert'); await save.click()
    await until(() => events().length === 2, 'the single event')
    ok('one event without a new rule is saved without a question', await editor.count() === 0 && events().some((event) => event.title === 'Konzert' && event.recurrence === 'none') && events().some((event) => event.title === 'Chorprobe' && event.recurrence === 'weekly'))
    // The first day of a series: "this event only" used to change every event.
    await page.locator('.cal-event', { hasText: 'Turnen' }).first().click()
    await rule.selectOption('daily'); await save.click()
    ok('the first event of a series asks as well', await choice.waitFor({ timeout: 4000 }).then(() => true, () => false) && /"id": "turnen"[^}]*"recurrence": "weekly"/u.test(fs.readFileSync(file('Kalender.md'), 'utf8')))
    await page.keyboard.press('Escape')
    // The changed event stays open on Escape.
    if (await editor.count()) await editor.getByRole('button', { name: 'Abbrechen' }).click()
    await page.locator('.cal-side-head button').click({ timeout: 3000 }).catch(() => undefined)
  })
}, { storiesEnabled: true })
