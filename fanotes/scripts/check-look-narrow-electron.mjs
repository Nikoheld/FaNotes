/**
 * Narrow windows and phone widths, in the real desktop app: nothing that must be read is cut off.
 *  - 960 px with the sidebar: folder names in "Übersicht", the choices and the date in "Aufgaben", the times in "Lernzeit",
 *  - 390 px: the calendar bar leaves no button alone in a row; a tapped button does not leave its name over the tabs,
 *  - "Speichern" is the main button of an appointment, icons beside long names keep their size,
 *  - a search hit shows its words without the "# " of a heading, from the quick search and from the full index.
 * Needs a build (dist/), xvfb-run and playwright-core. FANOTES_LOOK_SHOTS=dir keeps the pictures.
 */
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, sleep, stop, until } from './lib/desktop-flow.mjs'

const shots = process.env.FANOTES_LOOK_SHOTS
const profile = createProfile('fanotes-narrow-', {})
const write = (name, text) => { const file = path.join(profile.vault, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const pad = (value) => String(value).padStart(2, '0')
const today = ((date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`)(new Date())
write('Alle.md', '# Alle\n\nText.\n')
write('Geschichte der Neuzeit/Fuchs.md', '# Fuchs\n\nEin Satz.\n')
write('Mathe/Ein sehr langer Notizname, der bestimmt nicht in die schmale Liste eines Dialogs passt.md', '# Lang\n')
write('Kalender.md', `# Kalender\n\n<!-- fanotes-calendar-v1\n${JSON.stringify({ version: 1, calendars: [{ id: 'c1', name: 'Schule', color: '#3d8bfd', visible: true }], events: [{ id: '1', calendarId: 'c1', title: 'Mathematik', start: `${today}T08:00`, end: `${today}T08:45`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [] }] }, null, 2)}\n-->\n`)
const { ok: check, failed, count } = createReporter()
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  page.setDefaultTimeout(8000)
  await dismissNotices(page)
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.jpg`), quality: 80 }) } }
  const size = async (width, height) => { await page.setViewportSize({ width, height }); await sleep(500) }
  const command = async (name) => {
    await page.keyboard.press('Control+p')
    await page.locator('.command-palette input').first().waitFor()
    await page.keyboard.type(name)
    await page.locator('.palette-results button.selected', { hasText: name }).waitFor()
    await page.keyboard.press('Enter')
  }
  /** One part: when it cannot go on, that is its failure, and the next part still runs. */
  const part = async (name, run) => {
    try { await run() } catch (error) { check(name, false, String(error.message).split('\n')[0]); await shot(`Fehler-${name}`) }
    for (let index = 0; index < 2; index += 1) await page.keyboard.press('Escape')
    await sleep(200)
  }
  const cut = (selector) => page.evaluate((query) => [...document.querySelectorAll(query)].filter((node) => node.getClientRects().length && node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent), selector)

  await part('search', async () => {
    // The quick search answers first, the full index once every note was read.
    await page.locator('.sidebar-search input').first().fill('Fuchs')
    await page.keyboard.press('Enter')
    const hit = page.locator('.search-panel p', { hasText: 'Satz' }).first()
    await hit.waitFor()
    check('search, first answer: no "# " in front of the words', !(await hit.textContent()).startsWith('#'), await hit.textContent())
    await until(async () => !/geprüft/u.test(await page.locator('.search-panel').textContent()), 'every note is read', 60_000)
    await sleep(500)
    check('search, full index: no "# " in front of the words', !(await hit.textContent()).startsWith('#'), await hit.textContent())
    await shot('Suche')
  })

  await page.locator('.ribbon > button[aria-label^="Notizen"]').click()
  await page.locator('.file-tree__row', { hasText: 'Alle' }).first().dblclick()
  await page.locator('.cm-content').waitFor()

  await part('insert a note', async () => {
    await command('Notiz in Notiz einfügen')
    await page.locator('.insert-note-dialog li').first().waitFor()
    const icons = await page.evaluate(() => [...document.querySelectorAll('.insert-note-dialog li > svg')].map((node) => Math.round(node.getBoundingClientRect().width)))
    check('insert a note: every icon has the same size, also beside a long name', icons.length > 2 && new Set(icons).size === 1, icons.join())
    await page.keyboard.press('Escape')
  })

  await size(960, 600)
  await part('overview', async () => {
    await command('Übersicht')
    await page.locator('.vault-overview__folder-copy strong').first().waitFor()
    await sleep(400)
    check('overview at 960 px: no folder name is cut off', (await cut('.vault-overview__folder-copy strong')).length === 0, (await cut('.vault-overview__folder-copy strong')).join())
    const tops = await page.evaluate(() => [...document.querySelectorAll('.vault-overview__list-head > span')].filter((node) => node.getClientRects().length).map((node) => Math.round(node.getBoundingClientRect().top)))
    check('overview at 960 px: the column names stand in one row', tops.length > 1 && new Set(tops).size === 1, tops.join())
    await shot('Uebersicht')
  })

  await part('study time', async () => {
    await command('Lernzeit')
    await page.locator('.study-subjects div').first().waitFor({ timeout: 20_000 })
    const broken = await page.evaluate(() => [...document.querySelectorAll('.study-subjects span')].filter((node) => {
      // The row stretches its cells to the tallest one: count the lines of the text itself.
      const range = document.createRange()
      range.selectNodeContents(node)
      return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size > 1
    }).map((node) => node.textContent))
    check('study time at 960 px: every time stands on one line', broken.length === 0, broken.join())
    await shot('Lernzeit')
  })

  await part('tasks', async () => {
    await page.locator('.ribbon > button[aria-label^="Aufgaben"]').click()
    await page.locator('.homework-composer').waitFor()
    await sleep(400)
    const tight = await page.evaluate(() => [...document.querySelectorAll('.homework-composer select, .homework-composer input[type="date"]')].map((node) => {
      const free = node.cloneNode(true)
      if (node.tagName === 'SELECT') free.value = node.value
      free.style.cssText = 'position:absolute;width:max-content'
      node.parentElement.append(free)
      const needs = free.offsetWidth
      free.remove()
      return { has: node.offsetWidth, needs }
    }))
    check('tasks at 960 px: the choices and the date have the room they need', tight.length >= 3 && tight.every((field) => field.has >= field.needs - 1), JSON.stringify(tight))
    const [title, subject] = await page.evaluate(() => ['.homework-field.is-grow input', '.homework-field input[list]'].map((query) => document.querySelector(query).offsetWidth))
    check('tasks at 960 px: the title has the widest field', title > 1.5 * subject, `${title} beside ${subject}`)
    await shot('Aufgaben')
  })

  await part('appointment', async () => {
    await page.locator('.ribbon > button[aria-label^="Kalender"]').click()
    await page.locator('.cal-event').first().click()
    const save = await page.locator('.cal-editor-actions button[type="submit"]').evaluate((node) => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--accent)'; const accent = getComputedStyle(probe).color; probe.remove(); return { background: getComputedStyle(node).backgroundColor, accent } })
    check('an appointment: "Speichern" is the main button', save.background === save.accent, JSON.stringify(save))
    await shot('Termin')
    await page.keyboard.press('Escape')
  })

  await size(390, 844)
  await part('calendar bar', async () => {
    if (!await page.locator('.cal-toolbar').count()) await page.locator('.ribbon > button[aria-label^="Kalender"]').click()
    await page.locator('.cal-toolbar').waitFor()
    const rows = await page.evaluate(() => {
      const lines = []
      for (const node of document.querySelector('.cal-toolbar').children) {
        const box = node.getBoundingClientRect()
        if (!box.width) continue
        const middle = box.top + box.height / 2
        const line = lines.find((entry) => Math.abs(entry.middle - middle) < 12)
        if (line) line.count += 1
        else lines.push({ middle, count: 1 })
      }
      return lines.map((line) => line.count)
    })
    check('calendar at 390 px: at most three rows, no button alone in the last', rows.length <= 3 && rows.at(-1) > 1, rows.join())
    await shot('Kalender-390')
  })

  await part('tap', async () => {
    // The app counts a finger as the input in use only when no mouse was used in the last two seconds.
    await sleep(2200)
    const button = page.locator('.ribbon > button[aria-label^="Aufgaben"]')
    const box = await button.boundingBox()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.locator('.homework-composer').waitFor()
    await sleep(1200)
    const name = await button.evaluate((node) => { const style = getComputedStyle(node, '::after'); return { hover: node.matches(':hover'), content: style.content, opacity: style.opacity } })
    check('after a tap the name of the button does not stay over the tabs', name.content === 'none' || Number(name.opacity) === 0, JSON.stringify(name))
    await shot('Tipp-390')
  })
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed()) { console.error(`${failed()} of ${count()} checks failed`); process.exit(1) }
console.log(`ok: ${count()} checks`)
