// Real Electron (Xvfb): what the interface says, in German, English, French and Italian.
//   FN-47  notes and a folder named like words of the interface ("Abbrechen", "Fach") keep their name everywhere
//   FN-78  no German text is left on the main screens and on every settings page
//   FN-80, FN-84  no word that was replaced (scripts/ui-words.json)
//   FN-82  no numeric date (12/26/2026); the calendar title is whole, also in a narrow window
//   FN-85  the buttons of the flashcard window say what they do
//   FN-86  "0 overdue" is not a warning, "1 overdue" is
//   FN-87  the AI provider window shows its whole subtitle; a long name under "Last opened" ends with an ellipsis
//   FN-89  the window title names the note, and stays out of everything the app writes to its own folder
// `--language en` runs one language, FANOTES_QA_DIR=<dir> writes screenshots there, FANOTES_QA_THEME sets the theme.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const only = process.argv.includes('--language') ? process.argv[process.argv.indexOf('--language') + 1] : ''
const languages = only ? [only] : ['de', 'en', 'fr', 'it']
const qa = process.env.FANOTES_QA_DIR || ''
if (qa) fs.mkdirSync(qa, { recursive: true })
const { ok: report, failed, count } = createReporter()
const words = JSON.parse(fs.readFileSync(path.join(root, 'scripts/ui-words.json'), 'utf8'))
const allowed = words.allowedTexts.map((entry) => entry.text)
const same = JSON.parse(fs.readFileSync(path.join(root, 'scripts/i18n-same-in-every-language.json'), 'utf8')).texts
const LONG = 'Eine Notiz mit einem sehr langen Namen der nie in die schmale Seitenleiste passt'

const { serializeHomework } = createRequire(import.meta.url)('../electron/local-mcp-vault.cjs')

const run = async (language) => {
  const ok = (name, pass, detail) => report(`${language}: ${name}`, pass, detail)
  const catalog = language === 'de' ? {} : JSON.parse(fs.readFileSync(path.join(root, `resources/i18n/${language}.json`), 'utf8'))
  const say = (german) => (language === 'de' ? german : catalog[german] ?? german)
  const profile = createProfile(`ui-texts-${language}-`, { uiLanguage: language, ...(process.env.FANOTES_QA_THEME ? { theme: process.env.FANOTES_QA_THEME } : {}) })
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(profile.vault, name)), { recursive: true }); fs.writeFileSync(path.join(profile.vault, name), text) }
  write('Abbrechen.md', '# Alpha\n\nBeta.\n\n## Lernfragen\n\n<details><summary>Alpha?</summary>Beta</details>\n')
  write('Fach/Speichern.md', '# Gamma\n')
  write(`${LONG}.md`, '# Delta\n')
  // One language has a late task, the others have none.
  const late = language === 'fr'
  if (late) write('Hausaufgaben.md', serializeHomework({ tasks: [{ id: 't1', title: 'Alpha', dueDate: '2020-01-06', done: false }] }))
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    const shot = async (name) => { if (qa) await page.screenshot({ path: path.join(qa, `${language}-${process.env.FANOTES_QA_THEME || 'default'}-${name}.png`) }) }
    await page.locator('button', { hasText: say('Ausschalten') }).first().click({ timeout: 1500 }).catch(() => {})
    if (language === 'de') await dismissNotices(page)

    /** Every text and label in view that is not the user's own. */
    const shown = () => page.evaluate(() => {
      const names = ['Abbrechen', 'Fach', 'Speichern', 'Hausaufgaben']
      const own = '[data-i18n-ignore],[translate="no"],.cm-editor,.file-tree__name,.note-tab-main,.tab-close,style,script,code,kbd,textarea'
      const out = new Set()
      const visible = (element) => element.checkVisibility?.({ checkOpacity: false, checkVisibilityCSS: true }) ?? true
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement
        const text = node.data.replace(/\s+/gu, ' ').trim()
        if (text && element && !element.closest(own) && visible(element) && !(names.includes(text) && element.closest('.vault-overview__name, .vault-overview__recent-copy'))) out.add(text)
      }
      for (const element of document.querySelectorAll('[title],[aria-label],[placeholder],[data-tooltip]')) {
        if (element.closest(own) || !visible(element)) continue
        const skip = (element.getAttribute('data-i18n-ignore-attrs') ?? '').split(/\s+/u)
        for (const name of ['title', 'aria-label', 'placeholder', 'data-tooltip']) {
          const text = element.getAttribute(name)?.replace(/\s+/gu, ' ').trim()
          if (text && !skip.includes(name)) out.add(text)
        }
      }
      return [...out]
    })
    const values = new Set(Object.values(catalog))
    const rules = words.replaced.filter((rule) => rule.languages.includes(language)).map((rule) => new RegExp(rule.old, 'u'))
    const judge = async (screen) => {
      await sleep(350)
      const texts = await shown()
      const german = texts.filter((text) => typeof catalog[text] === 'string' && catalog[text] !== text && !values.has(text) && !same.includes(text))
      const letters = language === 'de' || language === 'fr' || language === 'it' ? [] : texts.filter((text) => /[äöüß]/iu.test(text) && !same.includes(text) && !text.includes(LONG))
      // The tooltip of a file in the tree starts with its real name.
      const old = texts.filter((text) => !text.startsWith('Hausaufgaben.md · ') && !allowed.includes(text) && rules.some((rule) => rule.test(text)))
      const dates = texts.filter((text) => /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/u.test(text))
      ok(`${screen}: ${texts.length} texts, none left in German, no replaced word, no numeric date`, texts.length > 5 && ![german, letters, old, dates].some((list) => list.length), JSON.stringify({ german, letters, old, dates }))
    }
    /** Not cut off: neither the element nor a parent that hides its overflow ends before the text does. */
    const whole = (selector) => page.evaluate((query) => {
      const element = document.querySelector(query)
      if (!element) return 'missing'
      const range = document.createRange()
      range.selectNodeContents(element)
      const text = range.getBoundingClientRect()
      for (let box = element; box && box !== document.body; box = box.parentElement) {
        if (getComputedStyle(box).overflowX === 'visible' && box !== element) continue
        const edge = box.getBoundingClientRect()
        if (text.right > edge.right + 1.5 || text.left < edge.left - 1.5 || text.bottom > edge.bottom + 1.5) return `${box.className}: ${Math.round(text.right)} > ${Math.round(edge.right)}`
      }
      return ''
    }, selector)
    const palette = async (label) => {
      await page.keyboard.press('Control+p')
      await page.locator('.palette-search input').fill(label)
      await page.locator('.palette-action-copy').getByText(say(label), { exact: true }).first().click()
    }
    const ribbon = (label) => page.locator(`.ribbon button[aria-label="${say(label)}"]`).click()

    await openFile(page, LONG)
    await until(async () => (await page.title()).startsWith('Eine Notiz'), 'title of the long note')
    await openFile(page, 'Speichern', 'Fach')
    await until(async () => (await page.title()) === 'Speichern – FaNotes', 'title of the note in the folder')
    await openFile(page, 'Abbrechen')
    await until(async () => (await page.title()) === 'Abbrechen – FaNotes', 'title of the first note')
    ok('the title names the note in view', true)
    // "Last opened" waits until the pointer has been in the sidebar and left it.
    await page.locator('.file-tree-wrap').first().hover()
    await page.locator('.cm-editor').first().hover()
    await page.locator('.quick-access__note').first().waitFor()
    const names = await page.evaluate(() => [...document.querySelectorAll('.file-tree__name, .note-tab-main, .quick-access__note span:not(.sr-only)')].map((element) => element.textContent.trim()))
    ok('tree, tabs and "Last opened" keep the names', ['Abbrechen', 'Speichern', 'Fach'].every((name) => names.includes(name)) && !names.some((name) => ['Cancel', 'Save', 'Subject'].includes(name)), names.join(', '))
    const long = await page.evaluate((name) => {
      const span = [...document.querySelectorAll('.quick-access__note span')].find((element) => element.textContent === name)
      const side = document.querySelector('.sidebar')?.getBoundingClientRect()
      return span ? { cut: span.scrollWidth > span.clientWidth, dots: getComputedStyle(span).textOverflow, inside: span.getBoundingClientRect().right <= side.right } : null
    }, LONG)
    ok('a long name under "Last opened" ends with an ellipsis inside the sidebar', long?.cut && long.dots === 'ellipsis' && long.inside, JSON.stringify(long))
    await judge('note')
    await shot('note')

    await page.keyboard.press('Control+o')
    await page.locator('.command-palette.is-note-switcher').waitFor()
    await page.locator('.palette-search input').fill('Speichern')
    await sleep(300)
    const row = await page.locator('.palette-results button', { hasText: 'Speichern' }).first().innerText()
    ok('Quick Open names note and folder as they are', /^Speichern\s+Fach/u.test(row.trim()), row)
    await page.keyboard.press('Escape')

    await palette('Karteikarten')
    await page.locator('.flashcard-dialog__tools').waitFor()
    const tools = await page.evaluate(() => [...document.querySelectorAll('.flashcard-dialog__tools button')].map((button) => button.innerText.trim()))
    ok('every button of the flashcard window has a label', tools.length === 3 && tools.every((text) => text.length > 3), tools.join(' | '))
    await judge('flashcards')
    await shot('flashcards')
    await page.keyboard.press('Escape')

    await palette('AI-Anbieter und Modell')
    await page.locator('#ai-panel-title').waitFor()
    ok('the subtitle of the AI provider window is whole', (await whole('.ai-panel-settings .lm-studio-header p')) === '', await whole('.ai-panel-settings .lm-studio-header p'))
    await judge('AI provider')
    await shot('ai-provider')
    await page.keyboard.press('Escape')

    await ribbon('Kalender öffnen')
    await page.locator('.cal-toolbar h2').waitFor()
    ok('the title is the app on a screen without a note', (await page.title()) === 'FaNotes', await page.title())
    for (const view of await page.locator('.cal-views button').all()) {
      await view.click()
      ok(`calendar title whole (${(await view.innerText()).trim()})`, (await whole('.cal-toolbar h2')) === '', await whole('.cal-toolbar h2'))
    }
    await page.locator('.cal-views button').nth(2).click()
    await judge('calendar')
    await shot('calendar')
    const devtools = await page.context().newCDPSession(page)
    await devtools.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 800, deviceScaleFactor: 1, mobile: false })
    await sleep(400)
    ok('calendar title whole in a narrow window', (await whole('.cal-toolbar h2')) === '', await whole('.cal-toolbar h2'))
    await shot('calendar-narrow')
    await devtools.send('Emulation.clearDeviceMetricsOverride')

    const overdue = () => page.evaluate(() => { const [open, late] = document.querySelectorAll('.homework-stat'); return { text: late.innerText, warn: late.className.includes('is-warn'), same: getComputedStyle(open).color === getComputedStyle(late).color } })
    await ribbon('Aufgaben: Hausaufgaben und Termine öffnen')
    await page.locator('.homework-stat').nth(1).waitFor()
    if (late) await until(async () => (await overdue()).text.startsWith('1'), 'the late task is counted')
    const tasks = await overdue()
    if (late) ok('"1 overdue" is a warning', tasks.warn && !tasks.same, JSON.stringify(tasks))
    else ok('"0 overdue" looks like the other numbers', tasks.text.startsWith('0') && !tasks.warn && tasks.same, JSON.stringify(tasks))
    await judge('tasks')
    await shot('tasks')

    await ribbon('Zusätzliche Werkzeuge ausklappen').catch(() => {})
    await ribbon('Übersicht öffnen')
    await page.locator('.vault-overview').waitFor()
    await judge('overview')
    await shot('overview')

    await ribbon('Einstellungen öffnen')
    await page.locator('.settings-nav nav button').first().waitFor()
    const pages = await page.locator('.settings-nav nav button').all()
    for (const [index, button] of pages.entries()) {
      await button.click()
      await judge(`settings page ${index + 1}`)
      await shot(`settings-${String(index + 1).padStart(2, '0')}`)
    }
    await page.keyboard.press('Escape')
    await quit(app, page)

    const leaks = []
    const visit = (directory) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name)
        if (entry.isDirectory()) visit(file)
        else if (entry.isFile() && fs.statSync(file).size < 32 * 1024 * 1024) {
          const bytes = fs.readFileSync(file)
          if (['utf8', 'utf16le'].some((encoding) => bytes.includes(Buffer.from('Abbrechen – FaNotes', encoding)))) leaks.push(path.relative(profile.userData, file))
        }
      }
    }
    visit(profile.userData)
    ok('the window title is in no file of the app', !leaks.length && !app.output().includes('Abbrechen – FaNotes'), leaks.join(', '))
  } catch (error) {
    ok('the walk through the app ends', false, String(error?.stack ?? error))
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

// Two at a time: each app needs about 1 GB.
const queue = [...languages]
await Promise.all([0, 1].map(async () => { while (queue.length) await run(queue.shift()) }))
console.log(`${count() - failed()} of ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
