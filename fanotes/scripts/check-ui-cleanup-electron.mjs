// Real Electron (Xvfb): the 2026-12-07 desktop UI cleanup.
//   1. A finger double tap on a word opens exactly ONE menu (ours: the touch selection bar with handles); Chromium's own
//      touch contextmenu is swallowed and the PDF/AI page menus do not stack on top (CDP Input.dispatchTouchEvent).
//   2. Focus mode is gone: no Ctrl+Shift+E, no palette entry, no toolbar item; unknown stored ids are ignored.
//   3. "Verhalten zurücksetzen" resets tuning only, keeps theme/language/paths, and its dialog says what happens.
//   4. A heading shows its "#" subtly on the active line only; other headings render without it.
//   5. Routine save/sync states are a calm static icon (no spinner, no text); a save failure is called out.
//   6. No FaNotes logo/wordmark in the app's top bar; the window title stays.
//   7. In a normal and a narrow window nothing lies over the open note menu, each menu group is there once, and
//      tasks, calendar and settings show their labels and buttons whole.
// FANOTES_QA_DIR=<dir> writes screenshots there. Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`ui-cleanup electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ui-cleanup electron: skipped (no playwright-core)'); process.exit(0) }
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const qa = process.env.FANOTES_QA_DIR || ''
if (qa) fs.mkdirSync(qa, { recursive: true })
const shot = async (page, name) => { if (qa) await page.screenshot({ path: path.join(qa, name) }) }

// Pure checks: the toolbar registry has no focus mode and ignores a stored focusMode id.
const vite = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' })
try {
  const { resolveSurface } = await vite.ssrLoadModule('/src/lib/toolbar/profiles.ts')
  const resolved = resolveSurface('main', { order: ['focusMode', 'outline'], more: ['focusMode'], hidden: ['focusMode'], bar: ['focusMode'] })
  check('toolbar: no focusMode item, a stored focusMode id is ignored', !resolved.order.includes('focusMode') && !resolved.more.includes('focusMode') && !resolved.hidden.includes('focusMode') && resolved.order.includes('outline'))
} finally {
  await vite.close()
}

const profile = createProfile('ui-cleanup-', { theme: 'dark', smoothing: 0.9, penOnly: true, uiLanguage: 'de', defaultFolder: 'Meine/Ablage' })
fs.writeFileSync(path.join(profile.vault, 'Touch.md'), '# Überschrift\n\nEin Absatz mit mehreren Wörtern zum Antippen und Auswählen.\n\n## Zweite\n\nText.\n')
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await openFile(page, 'Touch')
  await page.waitForSelector('.cm-line', { timeout: 15_000 })
  await sleep(1200)

  // 6. The title bar logo is gone, the window title stays.
  check('top bar: no FaNotes logo or wordmark', await page.evaluate(() => !document.querySelector('.ribbon-brand') && !/FaNotes/u.test(document.querySelector('.ribbon')?.textContent ?? '')))
  check('the window names the open note', (await page.title()) === 'Touch – FaNotes', await page.title())

  // 4. Heading marks: "#" only on the active heading line.
  const headingText = () => page.evaluate(() => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent))
  await page.evaluate(() => { const view = document.querySelector('.cm-content').cmView?.view; if (view) view.dispatch({ selection: { anchor: view.state.doc.length } }) })
  await page.locator('.cm-line', { hasText: 'Absatz' }).click()
  await sleep(300)
  const idle = await headingText()
  check('heading marks: no "#" while the caret is elsewhere', !idle.some((text) => text.startsWith('#')), JSON.stringify(idle))
  await shot(page, 'hash-after-inactive.png')
  await page.locator('.cm-line', { hasText: 'Überschrift' }).click()
  await sleep(300)
  const active = await headingText()
  check('heading marks: the active heading shows its "# "', active.some((text) => text.startsWith('# Überschrift')) && !active.some((text) => text.startsWith('## ')), JSON.stringify(active))
  check('heading marks: the "#" is dimmed syntax', await page.evaluate(() => Boolean(document.querySelector('.cm-live-heading .cm-live-syntax'))))
  await shot(page, 'hash-after-active.png')

  // 5. Save indicator: calm while saving, loud only on failure.
  const status = () => page.evaluate(() => {
    const button = document.querySelector('.ribbon-status .save-status')
    return { calm: Boolean(button?.classList.contains('is-calm')), alert: Boolean(button?.classList.contains('is-alert')), text: (button?.textContent ?? '').trim(), spin: document.querySelectorAll('.ribbon-status .spin').length }
  })
  let sawSpinOrText = false
  await page.locator('.cm-line', { hasText: 'Absatz' }).click()
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.type('x')
    for (let k = 0; k < 5; k += 1) { const s = await status(); if (s.spin || s.text) sawSpinOrText = true; await sleep(120) }
  }
  await sleep(1500)
  const calm = await status()
  check('save: routine saving shows no spinner and no text', !sawSpinOrText && calm.calm, JSON.stringify(calm))
  await shot(page, 'indicator-after-calm.png')

  // 1. Double tap with a finger: one menu, ours.
  await page.evaluate(() => { window.__contextmenus = []; document.addEventListener('contextmenu', (event) => window.__contextmenus.push({ trusted: event.isTrusted, prevented: event.defaultPrevented }), false) })
  const spot = await page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((candidate) => candidate.textContent.includes('Absatz'))
    const range = document.createRange(); const node = line.firstChild; const at = line.textContent.indexOf('mehreren')
    range.setStart(node, at + 2); range.setEnd(node, at + 4)
    const box = range.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })
  const cdp = await page.context().newCDPSession(page)
  const tap = async () => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: spot.x, y: spot.y, id: 1 }] }); await sleep(40); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
  await tap(); await sleep(90); await tap(); await sleep(900)
  const menus = await page.evaluate(() => ({
    selection: String(getSelection()),
    ours: [...document.querySelectorAll('.cm-touch-menu')].filter((node) => !node.hidden && node.getBoundingClientRect().width > 0).length,
    handles: [...document.querySelectorAll('.cm-touch-handle')].filter((node) => !node.hidden).length,
    others: [...document.querySelectorAll('.pdf-picture-menu, .ai-actions-menu, .ai-actions-pill, .editor-more-menu, [role="menu"]')].filter((node) => node.getBoundingClientRect().width > 0).length,
    native: window.__contextmenus.filter((event) => event.trusted && !event.prevented).length,
  }))
  check('double tap selects the word', menus.selection === 'mehreren', menus.selection)
  check('double tap: exactly one menu (the touch selection bar) and its handles', menus.ours === 1 && menus.handles === 2 && menus.others === 0, JSON.stringify(menus))
  check('double tap: Chromium\'s own contextmenu does not reach the page', menus.native === 0, JSON.stringify(menus))
  await shot(page, 'double-tap-after.png')
  await page.mouse.click(900, 700)
  await sleep(300)
  // A real mouse right click still opens the page menu once.
  await page.locator('.cm-line', { hasText: /^Text\.$/u }).click({ button: 'right', position: { x: 12, y: 8 } })
  await sleep(500)
  const rightClick = await page.evaluate(() => ({ menus: document.querySelectorAll('.pdf-picture-menu').length, events: window.__contextmenus }))
  check('mouse right click still opens one page menu', rightClick.menus === 1, JSON.stringify(rightClick))
  await page.keyboard.press('Escape')
  await page.mouse.click(900, 700)
  await sleep(200)

  // 2. Focus mode is gone.
  const sidebarWidth = () => page.evaluate(() => document.querySelector('aside.sidebar')?.getBoundingClientRect().width ?? 0)
  const before = await sidebarWidth()
  await page.keyboard.press('Control+Shift+E')
  await sleep(500)
  check('Ctrl+Shift+E no longer hides the sidebars', before > 100 && Math.abs((await sidebarWidth()) - before) < 2, `${before}`)
  await page.keyboard.press('Control+p')
  await page.waitForSelector('.command-palette', { timeout: 5000 })
  await page.keyboard.type('Fokus')
  await sleep(400)
  check('command palette has no focus mode entry', (await page.evaluate(() => /Fokusmodus/u.test(document.querySelector('.command-palette')?.textContent ?? ''))) === false)
  await page.keyboard.press('Escape')
  await sleep(200)

  // 3. Behaviour reset: tuning goes back, personal choices stay.
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-modal', { timeout: 8000 })
  const resetButton = page.locator('.reset-settings')
  check('reset button is named for behaviour, not "Standard wiederherstellen"', /Verhalten zurücksetzen/u.test(await resetButton.textContent()))
  await page.locator('.settings-nav nav button', { hasText: 'Darstellung' }).first().click()
  await sleep(300)
  check('appearance: no per-setting reset button next to the theme', await page.evaluate(() => document.querySelectorAll('.setting-reset').length === 0))
  await shot(page, 'reset-after-appearance.png')
  await resetButton.click()
  await page.waitForSelector('.settings-reset-dialog', { timeout: 3000 })
  const dialog = await page.locator('.settings-reset-dialog').textContent()
  check('confirm dialog says what is reset and what stays', /Wird zurückgesetzt/u.test(dialog) && /Bleibt unverändert/u.test(dialog) && /Farbschema/u.test(dialog) && /Schlüssel/u.test(dialog), dialog.slice(0, 200))
  await shot(page, 'reset-after-dialog.png')
  await page.locator('.settings-reset-dialog .primary-button').click()
  await sleep(1500)
  const stored = JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).settings
  check('reset: theme, language and folder stay', stored.theme === 'dark' && stored.uiLanguage === 'de' && stored.defaultFolder === 'Meine/Ablage', JSON.stringify({ theme: stored.theme, lang: stored.uiLanguage, folder: stored.defaultFolder }))
  check('reset: pen smoothing and pen-only are back to their defaults', stored.smoothing !== 0.9 && stored.penOnly !== true, JSON.stringify({ smoothing: stored.smoothing, penOnly: stored.penOnly }))
  await page.keyboard.press('Escape')
  await sleep(300)
  if (await page.locator('.settings-modal').count()) await page.keyboard.press('Escape')
  await page.waitForSelector('.settings-modal', { state: 'detached', timeout: 5000 })

  // 7. Menus and labels in a normal and a narrow window.
  const ribbon = (label) => page.locator(`.ribbon button[aria-label="${label}"]`).first().click({ timeout: 5000 })
  for (const width of [1440, 480]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
    await sleep(700)
    await ribbon('Notizen')
    await sleep(400)
    if (await page.locator('.ribbon button[aria-label="Seitenleiste einblenden"]').count()) await ribbon('Seitenleiste einblenden')
    await sleep(400)
    // By keyboard: in a narrow window the open sidebar can cover the button itself.
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().press('Enter')
    await page.waitForSelector('.editor-more-menu', { timeout: 5000 })
    await sleep(300)
    const menu = await page.evaluate(() => {
      const node = document.querySelector('.editor-more-menu')
      const covered = [...node.querySelectorAll('[role^="menuitem"], button')].filter((row) => {
        const box = row.getBoundingClientRect()
        return [box.left + 8, box.left + box.width / 2, box.right - 8].some((x) => !node.contains(document.elementFromPoint(x, box.top + box.height / 2)))
      }).map((row) => row.textContent)
      return { covered, rows: node.querySelectorAll('button').length, sidebar: document.querySelector('aside.sidebar')?.getBoundingClientRect().width ?? 0, hud: Boolean(document.querySelector('.paper-view-hud')), groups: [...node.querySelectorAll('.editor-menu-label')].map((label) => label.textContent) }
    })
    check(`${width} px: nothing lies over the open note menu`, menu.rows > 5 && menu.hud && menu.sidebar > 100 && menu.covered.length === 0, JSON.stringify(menu))
    check(`${width} px: each group of the note menu is there once`, menu.groups.length > 1 && new Set(menu.groups).size === menu.groups.length, menu.groups.join(', '))
    await shot(page, `note-menu-${width}.png`)
    await page.keyboard.press('Escape')
    await sleep(200)
    if (width === 480) await ribbon('Seitenleiste einklappen')

    await ribbon('Aufgaben: Hausaufgaben und Termine öffnen')
    await page.waitForSelector('.homework-chips', { timeout: 8000 })
    await sleep(300)
    const tasks = await page.evaluate(() => {
      const chips = document.querySelector('.homework-chips')
      const field = chips.closest('.homework-field').getBoundingClientRect()
      const over = []
      for (let node = chips; node && node !== document.body; node = node.parentElement) if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline') over.push(node.className)
      return { over, outside: [...chips.children].filter((chip) => chip.getBoundingClientRect().right > field.right + 1).map((chip) => chip.textContent) }
    })
    check(`${width} px: the date buttons of a task stay inside their field`, tasks.outside.length === 0 && tasks.over.length === 0, JSON.stringify(tasks))

    await ribbon('Kalender öffnen')
    await page.waitForSelector('.cal-allday > span', { timeout: 8000 })
    await sleep(300)
    const allDay = await page.evaluate(() => {
      const label = document.querySelector('.cal-allday > span')
      const range = document.createRange(); range.selectNodeContents(label)
      const [text, cell] = [range.getBoundingClientRect(), label.getBoundingClientRect()]
      return { text: label.textContent, left: text.left - cell.left, right: cell.right - text.right }
    })
    check(`${width} px: the calendar shows its all-day label whole`, allDay.text === 'Ganztägig' && allDay.left >= 0 && allDay.right >= 0, JSON.stringify(allDay))
    await page.locator('.cal-allday-add').first().click()
    await page.waitForSelector('.cal-editor .cal-check', { timeout: 5000 })
    const row = await page.evaluate(() => {
      const label = document.querySelector('.cal-editor .cal-check')
      const range = document.createRange(); range.selectNodeContents(label.lastChild)
      return { width: label.querySelector('input').getBoundingClientRect().width, start: label.querySelector('input').getBoundingClientRect().left - label.getBoundingClientRect().left, gap: range.getBoundingClientRect().left - label.querySelector('input').getBoundingClientRect().right }
    })
    check(`${width} px: the all-day box stands right before its label`, row.width < 24 && row.start < 4 && row.gap >= 0 && row.gap < 12, JSON.stringify(row))
    await shot(page, `event-${width}.png`)
    await page.keyboard.press('Escape')
    await sleep(300)

    await ribbon('Einstellungen öffnen')
    await page.waitForSelector('.settings-modal', { timeout: 8000 })
    await page.locator('.reset-settings').click({ timeout: 4000 }).catch(() => {})
    await sleep(400)
    check(`${width} px: the settings offer the behaviour reset`, (await page.locator('.settings-reset-dialog').count()) === 1)
    await page.keyboard.press('Escape')
    await sleep(300)
    if (await page.locator('.settings-modal').count()) await page.keyboard.press('Escape')
    await page.waitForSelector('.settings-modal', { state: 'detached', timeout: 5000 })
  }
} catch (error) {
  check('flow completed', false, String(error?.stack ?? error).slice(0, 500))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(reporter.failed() === 0 ? `ui-cleanup electron: ok (${reporter.count()} checks)` : `ui-cleanup electron: ${reporter.failed()} FAILED`)
process.exit(reporter.failed() === 0 ? 0 : 1)
