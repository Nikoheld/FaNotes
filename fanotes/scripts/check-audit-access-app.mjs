// The access for an agent (electron/audit/access-host.cjs) in the real app: nothing but a yes in the dialog begins it, every
// window shows it while it is on, one click in any of them ends it, and what the tool read stands in Settings.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
//   FANOTES_AUDIT_SHOTS=<dir> saves pictures (light, dark, narrow, English).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`audit access app: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('audit access app: skipped (no playwright-core)'); process.exit(77) }
const { ok, failed } = createReporter()
setTimeout(() => { console.error('audit access app: timed out'); process.exit(1) }, 280_000).unref()

const shots = process.env.FANOTES_AUDIT_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
// Settings that would switch it on if there were such settings.
const profile = createProfile('audit-access-', { storiesEnabled: true, theme: 'light', auditAccess: true, auditEnabled: true, auditUntil: Date.now() + 3_600_000 })
fs.writeFileSync(path.join(profile.vault, 'Geheimplan.md'), '# Geheimplan\n\nMein Tagebuch.\n')
fs.writeFileSync(path.join(profile.vault, 'Zweite.md'), '# Zweite\n\nText.\n')
fs.mkdirSync(path.join(profile.vault, 'Schreiben'))
// A text box at the top edge of its sheet, with a table: its toolbar has the least room there.
const { serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const TABLE = '| Name | Wert |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |\n\nText darunter'
const boxNote = (title) => { const text = `# ${title}\n\n${'Ein Absatz.\n\n'.repeat(60)}`; return [text, serializeFamd(text, { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), paperStyle: 'lines', textFields: [{ id: 'tf-oben', page: 1, x: 0.3, y: 0.002, width: 0.4, fontSize: 16, text: TABLE, updatedAt: 1000, aspect: 1.2 }] })] }
fs.writeFileSync(path.join(profile.vault, 'Kasten.famd'), boxNote('Kasten')[1])
// The same in a typed note, for its own window: only typed notes and PDFs have one (canPopOut in lib/notePopout.ts), a handwritten one does not.
for (const [index, ending] of ['.md', '.famd'].entries()) fs.writeFileSync(path.join(profile.vault, `Fenster${ending}`), boxNote('Fenster')[index])
const sessionFile = path.join(profile.userData, '.audit', 'session.json')
const session = () => { try { return JSON.parse(fs.readFileSync(sessionFile, 'utf8')) } catch { return null } }
const questions = () => { try { return fs.readFileSync(`${profile.dialogs}.messages`, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) } catch { return [] } }
/** What the owner says next, whatever was asked before. */
const answerNext = (response) => profile.answerDialogs({ message: [...questions().map(() => 0), response] })
let number = 0
const windows = async () => {
  const file = `${profile.dialogs}.windows-${number += 1}`
  fs.appendFileSync(`${profile.dialogs}.commands`, `windows\t${number}\n`)
  await until(() => fs.existsSync(file) && fs.statSync(file).size > 0, 'the list of windows')
  return JSON.parse(fs.readFileSync(file, 'utf8')).filter((win) => /index\.html/u.test(win.url))
}
const bar = (where) => where.evaluate(() => {
  const node = document.querySelector('.audit-bar')
  if (!node) return null
  const box = node.getBoundingClientRect()
  const button = node.querySelector('button').getBoundingClientRect()
  const top = (at) => document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)
  return {
    text: node.innerText, y: box.y, width: box.width, height: box.height, all: window.innerWidth, clickable: node.querySelector('button').contains(top(button)), visible: node.contains(top(box)),
    app: document.getElementById('root').getBoundingClientRect().y, bottom: document.getElementById('root').getBoundingClientRect().bottom <= window.innerHeight + 0.5,
  }
})
/** Controls that lie under the bar, where nobody can reach them: every element at points across it, not only the top one. */
const underBar = (where) => where.evaluate(() => {
  const box = document.querySelector('.audit-bar').getBoundingClientRect()
  const found = new Set()
  for (let x = 4; x < window.innerWidth; x += 8) for (const y of [2, box.height / 2, box.height - 2]) for (const node of document.elementsFromPoint(x, y)) {
    const control = node.closest('button, input, select, textarea, summary, a[href], [role=button], [role=menuitem], [role=tab], [contenteditable=true]')
    if (control && !control.closest('.audit-bar')) found.add(control.getAttribute('aria-label') || control.title || control.innerText.slice(0, 30) || control.tagName)
  }
  return [...found]
})
const clear = async (where, what) => { const found = await underBar(where); ok(`no control under the bar: ${what}`, found.length === 0, found.slice(0, 8).join(' | ')) }
const barGone = (where) => until(async () => await bar(where) === null, 'no bar')
const wellPlaced = (it) => Boolean(it) && it.y === 0 && it.width === it.all && it.height >= 28 && it.clickable && it.visible && it.app === it.height && it.bottom
const openCard = async (page) => {
  await page.locator('button[aria-label="Einstellungen öffnen"], button[aria-label="Open Settings"]').first().click()
  await page.locator('.settings-nav button', { hasText: /Daten senden|Send data/u }).first().click()
  const card = page.locator('#settings-audit-access')
  await card.waitFor({ timeout: 10_000 })
  await card.scrollIntoViewIfNeeded()
  return card
}

let app
let browser
let page
const start = async (args) => {
  app = launch(profile, args)
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
}
/** The owner closes the app. */
const end = async () => { await quit(app, page); await stop(app, browser) }
const popout = async () => {
  await openFile(page, 'Geheimplan')
  await page.locator('.note-tab', { hasText: 'Geheimplan' }).click({ button: 'right' })
  await page.locator('.tab-context-menu button', { hasText: 'In eigenem Fenster öffnen' }).click()
  return until(async () => {
    for (const candidate of browser.contexts().flatMap((context) => context.pages())) if (candidate.url().includes('#note-popout=') && await candidate.evaluate(() => Boolean(document.querySelector('.note-popout'))).catch(() => false)) return candidate
    return null
  }, 'the window of the note')
}

try {
  await start(['--audit', 'on', '--audit=on', 'fanotes://audit/on'])
  await sleep(500)
  ok('off after a start that asks for it in every way', session() === null && await bar(page) === null && questions().length === 0 && (await page.evaluate(() => window.fanotes.audit.access.state())).on === false)
  const win = await popout()

  answerNext(0)
  const refused = await page.evaluate(() => window.fanotes.audit.access.ask(60))
  ok('a page that asks gets the question to the owner, and a no is a no', refused.on === false && questions().length === 1 && session() === null, JSON.stringify(questions()))
  ok('the question says what the program sees, and for how long', /1 Stunde/u.test(questions()[0]?.message ?? '') && /alle Notizen/u.test(questions()[0]?.detail ?? '') && /Was du in Notizen geschrieben hast, sieht es/u.test(questions()[0]?.detail ?? '') && /Er endet um \d\d:\d\d, oder wenn du FaNotes schließt/u.test(questions()[0]?.detail ?? '') && /Berichte ohne Notiztext bleiben auch nach dem Zugriff/u.test(questions()[0]?.detail ?? ''))
  answerNext(1)
  const odd = await page.evaluate(async () => { const out = []; for (const value of [0, 60.5, '60', 10_000, null]) out.push(await window.fanotes.audit.access.ask(value).then((status) => status.on, () => 'refused')); return out })
  const other = await win.evaluate(() => window.fanotes.audit.access.ask(60).then(() => 'asked', () => 'refused'))
  ok('no other time, and no other window', odd.every((value) => value === false || value === 'refused') && other === 'refused' && questions().length === 1 && session() === null, JSON.stringify([odd, other]))

  const card = await openCard(page)
  ok('the card says what it is, and that it is off', /alle Notizen, mit Namen und Text/u.test(await card.innerText()) && /Was du in Notizen geschrieben hast, sieht es\./u.test(await card.innerText()) && /Ausgeschaltet/u.test(await card.innerText()))
  await card.locator('button', { hasText: 'Einschalten' }).click()
  await until(async () => await bar(page), 'the bar')
  const [inMain, inNote] = [await bar(page), await until(() => bar(win), 'the bar of the other window')]
  ok('the bar is on top in the main window, over the open settings', wellPlaced(inMain) && /Prüfzugriff aktiv bis \d\d:\d\d/u.test(inMain.text), JSON.stringify(inMain))
  ok('and in the window of a note', wellPlaced(inNote), JSON.stringify(inNote))
  ok('titles say it', (await windows()).every((item) => item.title.startsWith('Prüfzugriff · ')), (await windows()).map((item) => item.title).join(' | '))
  const text = await card.innerText()
  ok('the card says since when and until when', /Eingeschaltet seit \d\d:\d\d\. Er endet um \d\d:\d\d, oder wenn du FaNotes schließt/u.test(text) && session()?.on === true)
  const [top, close] = await page.evaluate(() => { const close = document.querySelector('.settings-modal button[aria-label*="schließen" i], .settings-modal header button').getBoundingClientRect(); return [document.querySelector('.settings-modal').getBoundingClientRect().y, close.y] })
  ok('the settings begin below it', top >= inMain.height && close >= inMain.height, `${top} ${close}`)

  await clear(page, 'settings')
  await clear(win, 'window of a note')
  await page.locator('.reset-settings').click()
  await page.locator('.settings-reset-dialog-backdrop').waitFor({ timeout: 5000 })
  await clear(page, 'question in the settings')
  await page.locator('.settings-reset-dialog-backdrop').click({ position: { x: 5, y: 5 } })

  // As an agent starts it: the program of the app without its windows.
  const { tool } = await page.evaluate(() => window.fanotes.audit.access.status())
  const ask = (...argv) => { const { stdout, stderr } = spawnSync(electronBinary, [tool.entryPath, ...argv], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', XDG_CONFIG_HOME: profile.configHome, HOME: profile.home }, encoding: 'utf8', timeout: 30_000 }); try { return JSON.parse(stdout) } catch { return { ok: false, stdout, stderr } } }
  const list = ask('vault-list', '--names', '--json')
  ok('the tool answers', list.ok === true && list.data.notes.length === 4, JSON.stringify(list).slice(0, 200))
  await page.keyboard.press('Escape')
  await page.locator('.settings-modal').waitFor({ state: 'detached', timeout: 5000 })
  ok('the app below it is whole', wellPlaced(await bar(page)) && await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight))
  await clear(page, 'main window')
  // Everything that fills the window, opened as the owner opens it.
  const palette = async (words) => { await page.keyboard.press('Control+p'); await page.locator('.modal-backdrop input').first().fill(words); await sleep(250) }
  await palette('Was ist neu')
  await clear(page, 'command palette')
  await page.keyboard.press('Enter')
  await page.locator('.wn-backdrop').waitFor({ timeout: 10_000 })
  await clear(page, "what's new")
  await page.keyboard.press('Escape')
  await page.locator('.wn-backdrop').waitFor({ state: 'detached', timeout: 5000 })
  await page.setViewportSize({ width: 1000, height: 420 })
  await page.locator('.file-tree__row', { hasText: 'Zweite' }).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu').waitFor({ timeout: 5000 })
  await clear(page, 'long menu in a low window')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.locator('button', { hasText: 'Kalender' }).first().click()
  await page.locator('.cal-primary').click({ timeout: 10_000 })
  await page.locator('.cal-editor-backdrop').waitFor({ timeout: 5000 })
  await clear(page, 'new event')
  await page.keyboard.press('Escape')
  await page.locator('button', { hasText: 'Notizen' }).first().click()
  await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Schreiben' }).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' }).click({ timeout: 10_000 })
  await page.locator('.wm-toolbar').waitFor({ timeout: 10_000 })
  await sleep(300)
  await clear(page, 'writing mode')
  ok('writing mode begins below it', await page.evaluate(() => document.querySelector('.wm-root').getBoundingClientRect().y === document.querySelector('.audit-bar').getBoundingClientRect().height))
  if (shots) await page.screenshot({ path: path.join(shots, 'access-writing.png') })
  await page.mouse.click(840, 420) // into the page: the shortcut belongs to the text
  await page.keyboard.press('Control+g')
  await page.locator('.wm-quick-backdrop').waitFor({ timeout: 5000 })
  await clear(page, 'jump in writing mode')
  await page.keyboard.press('Escape')
  await page.locator('.wm-root button[title="Zurück zu den Notizen"]').click()
  await page.locator('.wm-root').waitFor({ state: 'detached', timeout: 10_000 })
  // The text box at the top of its sheet: the bar of its table, the menus of the toolbar, and the sheet scrolled under it.
  await page.locator('.file-tree__entry-button[data-path="Kasten.famd"]').click()
  const box = page.locator('.note-text-field').first()
  await box.locator('.note-text-field-render td').first().click({ timeout: 20_000 })
  const tableBar = page.locator('.note-text-field-editor .cm-table-toolbar-host')
  await tableBar.waitFor({ timeout: 10_000 })
  await sleep(300)
  /** Whether the whole of it can be seen and clicked, below the bar. */
  const reachable = () => tableBar.evaluate((host) => { const line = document.querySelector('.audit-bar').getBoundingClientRect().bottom; const buttons = [...host.querySelectorAll('button')].filter((item) => item.offsetWidth); return { line, top: host.getBoundingClientRect().top, buttons: buttons.length, hidden: buttons.filter((item) => { const at = item.getBoundingClientRect(); const hit = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2); return at.top < line || !item.contains(hit) }).map((item) => item.title || item.innerText) } })
  const free = async (what) => { const it = await reachable(); ok(`the bar of a table in a text box can be reached: ${what}`, it.buttons > 0 && it.hidden.length === 0, JSON.stringify(it)); await clear(page, `text box, ${what}`) }
  await free('as the note opens')
  if (shots) await page.screenshot({ path: path.join(shots, 'access-textbox.png') })
  await page.locator('.paper-view').first().hover()
  await page.mouse.wheel(0, 70)
  await sleep(400)
  await free('sheet scrolled')
  // The box up to the edge of what is shown, right below the bars of the app: there the toolbar has the least room.
  const toEdge = () => page.evaluate(() => document.querySelector('.note-text-field').getBoundingClientRect().top - document.querySelector('.paper-view').getBoundingClientRect().top)
  await page.mouse.wheel(0, Math.round(await toEdge()))
  await sleep(400)
  ok('the box is at the upper edge', Math.abs(await toEdge()) < 8, String(await toEdge()))
  await free('at the upper edge')
  if (shots) await page.screenshot({ path: path.join(shots, 'access-textbox-edge.png') })
  await page.mouse.wheel(0, -800)
  await sleep(400)
  for (const menu of await page.locator('.note-text-field-toolbar [aria-haspopup]:visible, .note-text-field-toolbar .ftb-trigger:visible').all()) {
    const name = await menu.getAttribute('aria-label') ?? await menu.getAttribute('title')
    await menu.click()
    await sleep(120)
    await clear(page, `text box, menu "${name}"`)
    await page.keyboard.press('Escape')
  }
  for (let press = 0; press < 3; press += 1) await page.keyboard.press('Escape')
  await openFile(page, 'Fenster')
  await page.locator('.note-tab', { hasText: 'Fenster' }).click({ button: 'right' })
  await page.locator('.tab-context-menu button', { hasText: 'In eigenem Fenster öffnen' }).click()
  const second = await until(async () => { for (const one of browser.contexts().flatMap((context) => context.pages())) if (one !== win && one.url().includes('#note-popout=') && await one.evaluate(() => Boolean(document.querySelector('.note-text-field'))).catch(() => false)) return one; return null }, 'the window of the note with the box')
  await second.locator('.note-text-field td').first().click()
  await sleep(300)
  await clear(second, 'text box in a note window')
  await second.close()
  // And each of their boxes by itself, whatever opens it.
  const roots = [...fs.readFileSync(path.join(root, 'src/components/auditBar.css'), 'utf8').matchAll(/:is\(([^)]+)\) \{ top: var\(--audit-bar\)/gu)].flatMap(([, list]) => list.split(',').map((item) => item.trim().slice(1)))
  const tops = await page.evaluate((names) => names.map((name) => { const box = document.createElement('div'); box.className = name; document.body.append(box); const { y } = box.getBoundingClientRect(); box.remove(); return y }), roots)
  ok('every box that fills the window begins below it', roots.length >= 6 && tops.every((y) => y === 32), JSON.stringify([roots, tops]))
  await page.evaluate(() => window.fanotes.setFullscreen(true))
  await sleep(500)
  ok('also in full screen', wellPlaced(await bar(page)))
  await clear(page, 'full screen')
  await page.evaluate(() => window.fanotes.setFullscreen(false))
  const again = await openCard(page)
  await again.locator('summary', { hasText: 'Bisherige Zugriffe' }).click()
  ok('the read is in the list of the card', /vault_list · mit Namen/u.test(await again.innerText()) && !/Geheimplan/u.test(await again.innerText()), (await again.innerText()).slice(-160))
  // What a tool leaves on this device: named here, and deleted with one click.
  const [snapshot, report] = [ask('snapshot-save', '--json'), ask('report-export', '--names', '--json')]
  fs.appendFileSync(path.join(profile.vault, 'Zweite.md'), 'Noch etwas.\n')
  const difference = ask('compare', '--names', '--json')
  ok('a snapshot, and what changed since', snapshot.ok === true && difference.ok === true && difference.data.from.file === snapshot.data.file && difference.data.states.changed === 1 && Object.values(difference.data.userContent.names).join() === 'Zweite.md', JSON.stringify(difference).slice(0, 300))
  const kept = path.join(profile.userData, '.audit', 'kept')
  ok('two files, for this user only', report.ok === true && fs.readdirSync(kept).length === 2 && fs.readdirSync(kept).every((name) => (fs.statSync(path.join(kept, name)).mode & 0o777) === 0o600), fs.readdirSync(kept).join())
  await page.keyboard.press('Escape')
  const listed = await openCard(page)
  await listed.locator('summary', { hasText: 'Gespeicherte Dateien' }).click()
  const files = listed.locator('details', { hasText: 'Gespeicherte Dateien' })
  ok('the card lists them', /Bericht · mit Namen · \d+ KB/u.test(await files.innerText()) && /Stand zum Vergleichen · ohne Namen · \d+ KB/u.test(await files.innerText()), await files.innerText())
  await files.scrollIntoViewIfNeeded()
  if (shots) await page.screenshot({ path: path.join(shots, 'access-files.png') })
  ok('another window cannot delete them', await win.evaluate(() => window.fanotes.audit.access.clearFiles().then(() => 'deleted', () => 'refused')) === 'refused' && fs.readdirSync(kept).length === 2)
  await files.locator('button', { hasText: 'Löschen' }).click()
  await until(() => fs.readdirSync(kept).length === 0, 'the files are deleted')
  await files.waitFor({ state: 'detached', timeout: 5000 })
  ok('and one click deletes them', true)
  const shot = async (where, name) => { if (shots) await where.screenshot({ path: path.join(shots, `${name}.png`) }) }
  await again.scrollIntoViewIfNeeded()
  await shot(page, 'access-light')
  await shot(win, 'access-note-light')
  await page.setViewportSize({ width: 480, height: 800 })
  await sleep(400)
  const narrow = await bar(page)
  ok('narrow: the bar still has its button', wellPlaced(narrow), JSON.stringify(narrow))
  await again.locator('.setting-row').first().scrollIntoViewIfNeeded()
  await shot(page, 'access-narrow')

  await win.locator('.audit-bar button').click()
  await barGone(win)
  await barGone(page)
  ok('one click in any window ends it everywhere', session()?.on === false && session().reason === 'stopped-by-owner' && (await windows()).every((item) => !item.title.includes('Prüfzugriff')))
  ok('the app has the whole window again', await page.evaluate(() => document.getElementById('root').getBoundingClientRect().y === 0 && document.getElementById('root').getBoundingClientRect().height === window.innerHeight))
  ok('the tool gets no more answers', ask('vault-list', '--json').error?.code === 'stopped-by-owner')

  // A crash: it goes on, the tool can look into it, and the next start shows it.
  const switchOn = async () => { answerNext(1); await page.evaluate(() => window.fanotes.audit.access.ask(15)); assert.equal(session()?.on, true); await until(() => bar(page), 'the bar') }
  await switchOn()
  app.ending = true
  process.kill(-app.child.pid, 'SIGKILL')
  await browser.close().catch(() => {})
  await sleep(300)
  ok('after a crash the tool still answers', ask('vault-list', '--json').ok === true && session().on === true)
  if (shots) {
    const configPath = path.join(profile.userData, 'config.json')
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    fs.writeFileSync(configPath, JSON.stringify({ ...config, settings: { ...config.settings, theme: 'dark', uiLanguage: 'en' } }))
  }
  await start([])
  const back = await until(() => bar(page), 'the bar after a crash')
  ok('and the next start shows it', wellPlaced(back) && (await windows()).every((item) => /^(?:Prüfzugriff|Audit access) · /u.test(item.title)), JSON.stringify(back))
  if (shots) {
    const english = await openCard(page)
    await english.locator('summary').last().click()
    await sleep(500)
    ok('English: every word', !/[äöüß]|Zugriff|Programm /u.test(await english.innerText()) && /Audit access on until/u.test(back.text), (await english.innerText()).slice(0, 200))
    await page.screenshot({ path: path.join(shots, 'access-dark-english.png') })
    await page.keyboard.press('Escape')
  }
  ok('the tool can end it itself', ask('off').on === false)
  await barGone(page)
  // A file nobody in the app asked for; and one in a folder that was put in the place of the watched one.
  const planted = () => JSON.stringify({ ...session(), on: true, until: Date.now() + 600_000 })
  fs.writeFileSync(sessionFile, planted(), { mode: 0o600 })
  await until(() => session()?.on === false, 'the planted session ends')
  ok('a session that appears by itself is ended', session().reason === 'not-from-here' && await bar(page) === null && ask('overview').error?.code === 'audit-off')
  const [again2, folder] = [planted(), path.dirname(sessionFile)]
  fs.renameSync(folder, `${folder}-old`)
  await sleep(200)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  fs.writeFileSync(sessionFile, again2, { mode: 0o600 })
  await until(() => session()?.on === false, 'the session of the other folder ends')
  ok('also in a folder that was put back', session().reason === 'not-from-here' && await bar(page) === null)

  // Without its mark the tools get nothing, and no window says that it is on.
  await switchOn()
  fs.unlinkSync(path.join(folder, 'open.json'))
  await barGone(page)
  ok('without its mark it is over in the windows too', session().reason === 'removed' && ask('overview').error?.code === 'audit-off', JSON.stringify(session()))

  // Closed by the owner: over, and nothing brings it back.
  await switchOn()
  const wasOn = fs.readFileSync(sessionFile)
  await end()
  ok('closing FaNotes ends it', session().on === false && session().reason === 'closed' && ask('overview').error?.code === 'audit-off', JSON.stringify(session()))
  fs.writeFileSync(sessionFile, wasOn, { mode: 0o600 })
  ok('a session put back while the app is closed gets no answer', ask('overview').error?.code === 'audit-off')
  await start([])
  ok('and the next start ends it', session().reason === 'not-from-here' && await bar(page) === null)
  // Logging off: the system asks the app to end.
  await switchOn()
  const main = spawnSync('ps', ['-eo', 'pid=,pgid=,args=', '-ww'], { encoding: 'utf8' }).stdout.split('\n').map((line) => line.trim().split(/\s+/u)).find(([, group, program, ...rest]) => Number(group) === app.child.pid && path.basename(program) === path.basename(electronBinary) && !rest.some((word) => word.startsWith('--type=')))
  app.ending = true
  process.kill(Number(main[0]), 'SIGTERM')
  await until(() => app.child.exitCode !== null, 'the end of the app')
  ok('logging off ends it as well', session().reason === 'closed', JSON.stringify(session()))
  ok('one question for every time it was switched on', questions().length === 6, questions().length)
} catch (error) {
  ok('ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `audit access app: ${failed()} failed` : 'audit access app ok')
process.exit(failed() ? 1 : 0)
