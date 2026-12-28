// Typing right after a tab switch must not lose characters (real Electron under Xvfb, ink note with a heavy picture).
// A user switches to a note whose picture (lib/tabSnapshot) is shown while the live editor mounts, clicks into the text
// at once and types at once. Every typed character must end up in the note, whatever the speed of the machine.
// HELD_ROUNDS sets how many times it is tried (default 5), HELD_KEY_DELAY the ms between keys (default 15), HELD_SHOW_TRACE=1
// prints every round's key trace. Needs `vite build`, Xvfb and playwright-core (PLAYWRIGHT_CORE).
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { archiveOf, convertFixtureVault, readNoteText, workingCopyOf } = await import('./lib/fanote-fixture.mjs')
const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v Xvfb'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SKIP_BROWSER !== '1') {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
}
const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no Xvfb'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(executable) ? 'no electron'
        : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
if (missing) {
  console.log(`held note typing: skipped (${missing})`)
  process.exit(77)
}
const chromium = playwright.chromium ?? playwright.default.chromium
const shots = process.env.SWITCH_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-switch-sections-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, timeout = 20_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return true; await sleep(150) }
  return false
}
const results = []
const ok = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 240)}` : ''}`) }
const paragraph = (title, n) => `${title} Absatz ${n}: Der schnelle braune Fuchs springt über den faulen Hund und läuft weiter über die ganze Seite.`


const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
// What the notes hold on disk: the saved text, not what an editor shows. The app saves into the open note's working copy at
// once (packed into the .fanote archive after an idle pause); a note without one is read from its archive. A file read in
// the middle of a save is read again.
const savedNote = async (vault, userData, relative, entry) => {
  const working = workingCopyOf(userData, archiveOf(vault, relative))
  const file = working ? path.join(working, entry) : null
  return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ((await readNoteText(vault, relative)) ?? '')
}
const savedText = async ({ vault, userData }) => {
  for (let tries = 0; ; tries += 1) {
    try {
      return { lang: await savedNote(vault, userData, 'Lang.md', 'note.md'), tinte: parseFamd(await savedNote(vault, userData, 'Tinte.famd', 'note.famd')).markdown }
    } catch (error) {
      if (tries >= 20) throw error
      await sleep(100)
    }
  }
}
// Saved texts that no longer change (an autosave of an earlier edit is not taken for the starting point).
const settledText = async (profile) => {
  let last = await savedText(profile)
  for (let tries = 0; tries < 40; tries += 1) {
    await sleep(400)
    const now = await savedText(profile)
    if (now.lang === last.lang && now.tinte === last.tinte) return now
    last = now
  }
  return last
}
// The text one insertion added to `before` (null when anything else changed: text removed).
const insertedText = (before, after) => {
  let head = 0
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1
  let tail = 0
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1
  return before.length - head - tail === 0 ? after.slice(head, after.length - tail) : null
}
// When a save does not show on disk: the tabs (a paused or resolving tab saves nothing) and how old the archives are.
const saveDiagnostics = async (page, vault) => {
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.note-tab')].map((tab) => `${tab.textContent?.trim().slice(0, 12)}[${tab.className.replace(/\s+/gu, ' ').trim()}]`).join(', '))
  const ages = ['Lang', 'Tinte'].map((stem) => { try { return `${stem}.fanote ${((Date.now() - fs.statSync(path.join(vault, `${stem}.fanote`)).mtimeMs) / 1000).toFixed(1)} s old` } catch { return `${stem}.fanote missing` } }).join(', ')
  return `tabs: ${tabs}; ${ages}`
}
// The same letters, each as often: an insertion next to equal letters can come out rotated ("chx" after "Fu" in "Fuchs"
// reads as "xch"), so the letters are compared, not their order.
const sameLetters = (a, b) => [...a].sort().join('') === [...b].sort().join('')
const at = '2026-11-01T00:00:00.000Z'
const strokesOf = (count, from = 0.02, span = 0.95) => Array.from({ length: count }, (_, i) => ({
  color: '#1d4ed8', baseWidth: 3, pressureEnabled: false, brush: 'fineliner',
  points: Array.from({ length: 40 }, (_, k) => ({ x: 0.1 + (k / 40) * 0.7, y: from + (i / count) * span + Math.sin(k / 4) * 0.004, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
}))
const inkNote = (count, sections) => ({
  ...emptyFamdPayload(at),
  paperStyle: 'lines',
  ink: {
    schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 3600, createdAt: at, updatedAt: at,
    strokes: strokesOf(count), ...(sections ? { sections } : {}),
  },
})
const section = (id, top, bodyTop, extra = {}) => ({ id, top, bodyTop, collapsed: false, hidden: null, ...extra })
const makePdf = (pages = 30) => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages} >>`]
  for (let i = 0; i < pages; i += 1) {
    const text = `BT /F1 24 Tf 40 60 Td (Seite ${i + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${3 + pages * 2} 0 R >> >> >>`)
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
const detailsText = (title) => `# ${title}\n\n${paragraph(title, 1)}\n\n<details>\n<summary>Klappe eins</summary>\n\nVerborgener Inhalt eins.\n\n</details>\n\n${paragraph(title, 2)}\n\n<details open>\n<summary>Klappe zwei</summary>\n\nSichtbarer Inhalt zwei.\n\n</details>\n\n${Array.from({ length: 30 }, (_, i) => paragraph(title, i + 3)).join('\n\n')}\n`

const display = `:${700 + Math.floor(Math.random() * 90)}`
const display_ = spawn(xvfb, [display, '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
const children = []
const stopAll = () => {
  for (const child of children) { try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ } }
  try { display_.kill('SIGKILL') } catch { /* gone */ }
}
process.on('exit', stopAll)
await sleep(800)

async function makeProfile(label, extra) {
  const dir = path.join(temporary, label)
  const profile = { dir, home: path.join(dir, 'home'), configHome: path.join(dir, 'config'), runtime: path.join(dir, 'runtime'), vault: path.join(dir, 'home', 'Notizen') }
  profile.userData = path.join(profile.configHome, 'FaNotes')
  for (const directory of [profile.home, profile.configHome, profile.runtime, profile.vault, profile.userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  extra(profile)
  await convertFixtureVault(profile.vault)
  fs.writeFileSync(path.join(profile.userData, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: profile.vault,
    settings: { uiLanguage: 'de', experimentalFanoteFormat: true, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, reduceMotion: true },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`, { mode: 0o600 })
  return profile
}
const envFor = (profile) => ({ ...process.env, DISPLAY: display, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime })
async function launch(profile) {
  const port = 19_700 + Math.floor(Math.random() * 250)
  const child = spawn(executable, [root, `--remote-debugging-port=${port}`, '--no-sandbox'], { env: envFor(profile), stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  let browser = null
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline && !browser) {
    try { browser = await connectApp(chromium, port) } catch { await sleep(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-500)}`)
  }
  assert.ok(browser, 'Electron did not open a debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await sleep(250)
  }
  assert.ok(page, 'no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const quit = async () => {
    await browser.close().catch(() => {})
    try { process.kill(child.pid, 'SIGTERM') } catch { /* gone */ }
    await until(() => child.exitCode !== null || child.signalCode !== null, 15_000)
    try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ }
  }
  return { page, quit }
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
const openFromTree = async (page, stem) => {
  await page.locator('.file-tree__row', { hasText: stem }).first().locator('.file-tree__entry-button').dblclick()
  await page.locator('.note-tab.active .note-tab-main', { hasText: stem }).waitFor({ timeout: 20_000 })
  await sleep(2500)
}
const isPen = (page) => page.evaluate(() => Boolean(document.querySelector('.editor-toolbar.is-ink')))
const setMode = async (page, pen) => {
  if ((await isPen(page)) !== pen) { await page.keyboard.press('Control+d'); await sleep(900) }
  assert.equal(await isPen(page), pen, 'mode switch')
}

const ROUNDS = Number(process.env.HELD_ROUNDS || 5)
// Before the fix every key after the new note appeared was lost (6 of 12 characters in half of the rounds, all of them on a slow
// machine): the editor of the old note had the focus and its teardown dropped it to the page body. Now the new editor takes the
// focus over and types the keys that came in between. Not one character may be lost.
const MAX_LOST = Number(process.env.HELD_MAX_LOST || 0)
const TYPED = process.env.HELD_TEXT || 'Zxqvbnmklpoi'
// A save that has not landed yet (autosave pause, a loaded machine) is waited for; the next round starts from what is saved.
const SAVE_WAIT_MS = 30_000
try {
  const profile = await makeProfile('held', (p) => {
    fs.writeFileSync(path.join(p.vault, 'Lang.md'), `# Lang\n\n${Array.from({ length: 400 }, (_, i) => paragraph('Lang', i + 1)).join('\n\n')}\n`)
    fs.writeFileSync(path.join(p.vault, 'Buch.pdf'), makePdf(6))
    fs.writeFileSync(path.join(p.vault, 'Tinte.famd'), serializeFamd(`# Tinte\n\n${Array.from({ length: 12 }, (_, i) => paragraph('Tinte', i + 1)).join('\n\n')}\n\n<!-- fanotes-ink:tinte-fixture -->\n`, inkNote(Number(process.env.SWITCH_STROKES || 3000))))
  })
  const app = await launch(profile)
  const page = app.page
  // HELD_THROTTLE=4 slows the renderer's CPU 4x (CDP), like a small CI runner, so a slow machine can be tried on a fast one.
  if (Number(process.env.HELD_THROTTLE || 1) > 1) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.HELD_THROTTLE) })
  }
  for (const stem of ['Lang', 'Tinte']) await openFromTree(page, stem)
  const goTo = async (stem) => { await page.locator('.note-tab-main', { hasText: stem }).first().click() }
  const snapshots = () => page.evaluate(() => Number(document.documentElement.dataset.tabSnapshots || 0))
  for (let round = 1; round <= ROUNDS; round += 1) {
    await goTo('Lang')
    await sleep(3500)
    // The ink note has to be photographed again after the last edit, or it comes back live (not what is tested here).
    await goTo('Tinte')
    await sleep(1500)
    const clip0 = await page.evaluate(() => { const r = document.querySelector('.paper-view').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    // The text sits at the top of the sheet (the rest is ink): scroll there, so there is a text line to click.
    await page.mouse.move(clip0.x, clip0.y)
    await page.mouse.wheel(0, -6000)
    await sleep(300)
    await page.mouse.wheel(0, 560)
    await sleep(500)
    await until(async () => (await snapshots()) >= 1, 30_000)
    await sleep(1500)
    // Where a user would click: on a line of the note's text (measured while the note is live).
    const line = await page.evaluate(() => {
      const view = document.querySelector('.paper-view').getBoundingClientRect()
      const l = [...document.querySelectorAll('.cm-line')].find((n) => { const b = n.getBoundingClientRect(); return (n.textContent ?? '').length > 40 && b.y > view.y + 60 && b.bottom < view.bottom - 60 })
      const b = l?.getBoundingClientRect()
      return b ? { x: b.x + 80, y: b.y + b.height / 2 } : null
    })
    if (!line) console.log('DEBUG lines', JSON.stringify(await page.evaluate(() => ({ view: JSON.stringify(document.querySelector('.paper-view').getBoundingClientRect()), lines: [...document.querySelectorAll('.cm-line')].slice(0, 6).map((n) => { const b = n.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.height), (n.textContent ?? '').length] }) }))))
    assert.ok(line, 'a text line of the ink note is on screen')
    await goTo('Lang')
    await sleep(1500)
    const clip = await page.evaluate(() => { const r = document.querySelector('.paper-view').getBoundingClientRect(); return { x: r.x, y: r.y } })
    const before = (await page.locator('.cm-content').innerText()).length
    const savedBefore = await settledText(profile)
    // Switch, click into the text at once, type at once: no waiting for the picture or the editor.
    if (process.env.HELD_TRACE) await page.evaluate(() => {
      const t0 = performance.now(); window.__trace = []
      const log = (what) => window.__trace.push(`${Math.round(performance.now() - t0)}ms ${what}`)
      for (const type of ['pointerdown', 'click', 'keydown']) document.addEventListener(type, (event) => { const e = event.target; log(`${type} on ${e?.tagName}.${String(e?.className).slice(0, 25)} ${type === 'keydown' ? event.key : ''} active=${document.activeElement?.tagName}.${String(document.activeElement?.className).slice(0, 18)}`) }, true)
      new MutationObserver(() => { const c = document.querySelector('.cm-content'); const txt = c?.textContent ?? ''; const now = txt.includes('Tinte Absatz') ? 'Tinte' : txt.includes('Lang Absatz') ? 'Lang' : txt ? 'other' : 'none'; if (window.__last !== now) { window.__last = now; log(`editor shows ${now}, focus in editor=${Boolean(document.activeElement?.closest?.('.cm-content'))}`) } }).observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    // What every key did (page side, always on): the next CI run says which way a lost key went.
    await page.evaluate(() => {
      const t0 = performance.now()
      const sink = window.__handoffTrace = []
      const log = (what) => sink.push(`${Math.round(performance.now())}ms ${what}`)
      window.__handoffT0 = t0
      if (window.__handoffProbe) return
      window.__handoffProbe = true
      const describe = (event) => { const t = event.target; return `${t?.tagName}.${String(t?.className).slice(0, 12)} sel=${document.getSelection()?.rangeCount}${document.getSelection()?.anchorNode?.parentElement?.closest?.('.cm-content') ? '(in editor)' : '(outside)'} active=${document.activeElement?.tagName}.${String(document.activeElement?.className).slice(0, 12)} sheet=${document.querySelector('.paper-view[data-camera-restoring]') ? 'hidden' : 'shown'}` }
      window.addEventListener('keydown', (event) => { window.__handoffTrace.push(`${Math.round(performance.now())}ms keydown ${event.key} ${describe(event)} prevented=${event.defaultPrevented}`) }, false)
      window.addEventListener('pointerdown', (event) => { const e = event.target; window.__handoffTrace.push(`${Math.round(performance.now())}ms pointerdown ${event.clientX},${event.clientY} on ${e?.tagName}.${String(e?.className).slice(0, 20)} stack=${document.elementsFromPoint(event.clientX, event.clientY).slice(0, 5).map((n) => `${n.tagName}.${String(n.className).slice(0, 14)}`).join('>')} editor=${(() => { const b = document.querySelector('.cm-editor')?.getBoundingClientRect(); return b ? [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] : null })()} lines=${document.querySelectorAll('.cm-line').length}`) }, true)
      window.addEventListener('beforeinput', (event) => window.__handoffTrace.push(`${Math.round(performance.now())}ms beforeinput ${event.data}`), true)
      window.addEventListener('input', (event) => window.__handoffTrace.push(`${Math.round(performance.now())}ms input ${event.data}`), true)
      window.addEventListener('keypress', (event) => window.__handoffTrace.push(`${Math.round(performance.now())}ms keypress ${event.key}`), true)
      new MutationObserver((records) => { for (const r of records) window.__handoffTrace.push(`${Math.round(performance.now())}ms attr ${r.attributeName}=${r.target.getAttribute?.(r.attributeName)} on ${r.target.tagName}.${String(r.target.className).slice(0, 12)}`) }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['contenteditable'] })
      window.addEventListener('focusin', (event) => window.__handoffTrace.push(`${Math.round(performance.now())}ms focusin ${event.target?.tagName}.${String(event.target?.className).slice(0, 12)}`), true)
      window.addEventListener('focusout', (event) => window.__handoffTrace.push(`${Math.round(performance.now())}ms focusout ${event.target?.tagName}.${String(event.target?.className).slice(0, 12)}`), true)
    })
    await page.locator('.note-tab-main', { hasText: 'Tinte' }).first().click()
    const overlay = await page.evaluate(() => document.querySelectorAll('.tab-snapshot').length)
    if (process.env.HELD_WAIT) await sleep(Number(process.env.HELD_WAIT))
    if (process.env.HELD_DEBUG) console.log('DEBUG at point', JSON.stringify(await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); const r = (n) => { const b = n?.getBoundingClientRect(); return b ? [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] : null }; const sc = document.querySelector('.cm-scroller'); return { el: `${e?.tagName}.${String(e?.className).slice(0, 50)}`, want: [x, y], editor: r(document.querySelector('.cm-editor')), scroller: r(sc), scrollTop: sc?.scrollTop, lines: [...document.querySelectorAll('.cm-line')].slice(0, 4).map(r), nlines: document.querySelectorAll('.cm-line').length, split: r(document.querySelector('.editor-split')), overlay: document.querySelectorAll('.tab-snapshot').length } }, line)))
    await page.mouse.click(line.x, line.y)
    // Different letters every round (so text typed in an earlier round cannot be mistaken for this one).
    const word = [...TYPED].map((character, index) => String.fromCharCode(97 + ((character.charCodeAt(0) + round * 5 + index * 7) % 26))).join('')
    await page.keyboard.type(word, { delay: Number(process.env.HELD_KEY_DELAY || 15) })
    const typedAt = Date.now()
    await sleep(4000)
    if (process.env.HELD_TRACE) console.log('TRACE', JSON.stringify(await page.evaluate(() => window.__trace), null, 1))
    const text = await page.locator('.cm-content').innerText()
    // The note on screen when the first keys arrive is still the previous one: those keys belong there (the user sees that
    // note). Every key after the new note shows must go into the new note. So the word splits at some point: the head in
    // the previous note, the tail in the new one. A character in neither is lost.
    await goTo('Lang')
    await sleep(2500)
    const previous = await page.locator('.cm-content').innerText()
    await goTo('Tinte')
    await sleep(2500)
    let kept = 0
    for (let split = 0; split <= word.length; split += 1) if (previous.includes(word.slice(0, split)) && text.includes(word.slice(split))) kept = Math.max(kept, word.length)
    const inPrevious = [...word].reduce((n, _c, i) => (previous.includes(word.slice(0, i + 1)) ? i + 1 : n), 0)
    const inNew = [...word].reduce((n, _c, i) => (text.includes(word.slice(word.length - i - 1)) ? i + 1 : n), 0)
    const lost = Math.max(0, word.length - inPrevious - inNew)
    const handoff = await page.evaluate(() => window.__handoffTrace)
    if (lost > 0 || process.env.HELD_SHOW_TRACE) console.log('HANDOFF TRACE', JSON.stringify(handoff, null, 1))
    // Keys that came in while the new note's sheet was still hidden (where the browser used to drop them).
    const whileHidden = handoff.filter((entry) => / keydown .*sheet=hidden/u.test(entry)).length
    ok(`typing right after the switch, round ${round}: ${MAX_LOST === 0 ? 'no' : `at most ${MAX_LOST}`} typed character lost`, lost <= MAX_LOST, `${inPrevious} of ${word.length} characters in the previous note, ${inNew} in the new one (${lost} lost${inPrevious + inNew < word.length ? `: "${word.slice(inPrevious, word.length - inNew)}" in neither` : ''}; ${whileHidden} typed while the sheet was hidden)`)
    // On disk, after the saves: what the two notes gained together is exactly the typed word, every character once (none
    // lost, none typed twice), and nothing else changed.
    let saved = null
    // When each note's part first showed on disk, counted from the last key.
    const landed = { previous: null, next: null }
    const since = (at) => (at === null ? 'not yet' : `${((at - typedAt) / 1000).toFixed(1)} s`)
    const savedOnce = () => saved && saved.inPrevious !== null && saved.inNew !== null && (MAX_LOST > 0 || sameLetters(saved.inPrevious + saved.inNew, word))
    await until(async () => {
      const now = await savedText(profile)
      saved = { inPrevious: insertedText(savedBefore.lang, now.lang), inNew: insertedText(savedBefore.tinte, now.tinte) }
      if (landed.previous === null && saved.inPrevious) landed.previous = Date.now()
      if (landed.next === null && saved.inNew) landed.next = Date.now()
      return savedOnce()
    }, SAVE_WAIT_MS)
    if (!savedOnce()) console.log('SAVE DIAGNOSTICS', await saveDiagnostics(page, profile.vault))
    ok(`typing right after the switch, round ${round}: saved on disk, every typed character exactly once`, savedOnce(), `typed "${word}"; the previous note gained ${saved?.inPrevious === null ? 'a change that is not one insertion' : `"${saved?.inPrevious}"`} (on disk after ${since(landed.previous)}), the new one ${saved?.inNew === null ? 'a change that is not one insertion' : `"${saved?.inNew}"`} (after ${since(landed.next)})`)
  }
  // The rounds above lost a key now and then on CI (1 in about 20): the first key after the new editor mounted, in the frame or
  // two where the note's sheet is still hidden until its remembered camera has landed (PaperView, data-camera-restoring). It
  // was `visibility: hidden` then: the editor had the focus and a selection, but Chromium inserts text only at a visible caret
  // and dropped the key without a beforeinput (and soon takes the focus from an invisible editor). That moment is too short to
  // hit on purpose: hold the sheet in its hidden state and type. Every character must arrive exactly once.
  for (const [attempt, hiddenWord] of ['qhwvxs', 'jzkpmb', 'ycutlo'].entries()) {
    const textLine = await page.evaluate(() => {
      const view = document.querySelector('.paper-view').getBoundingClientRect()
      const l = [...document.querySelectorAll('.cm-line')].find((n) => { const b = n.getBoundingClientRect(); return (n.textContent ?? '').length > 40 && b.y > view.y + 20 && b.bottom < view.bottom - 20 })
      const b = l?.getBoundingClientRect()
      return b ? { x: b.x + 80, y: b.y + b.height / 2 } : null
    })
    assert.ok(textLine, 'a text line of the ink note is on screen')
    await page.mouse.click(textLine.x, textLine.y)
    await sleep(300)
    // The sheet of the editor that has the focus (the one the click went into).
    const hidden = await page.evaluate(() => { const sheet = document.activeElement?.closest('.paper-view'); if (sheet) { window.__handoffTrace.length = 0; sheet.dataset.cameraRestoring = '1' } return Boolean(sheet) })
    assert.ok(hidden, 'the click put the focus into the ink note\'s editor')
    await page.keyboard.type(hiddenWord, { delay: 15 })
    await page.evaluate(() => { for (const sheet of document.querySelectorAll('.paper-view[data-camera-restoring]')) delete sheet.dataset.cameraRestoring })
    await sleep(800)
    const after = await page.locator('.cm-content').innerText()
    const found = after.split(hiddenWord).length - 1
    let foundOnDisk = 0
    const saveStarted = Date.now()
    await until(async () => { foundOnDisk = (await savedText(profile)).tinte.split(hiddenWord).length - 1; return foundOnDisk === 1 }, SAVE_WAIT_MS)
    if (foundOnDisk !== 1) console.log('SAVE DIAGNOSTICS', await saveDiagnostics(page, profile.vault))
    if (found !== 1 || process.env.HELD_SHOW_TRACE) console.log('HIDDEN SHEET TRACE', JSON.stringify(await page.evaluate(() => window.__handoffTrace), null, 1))
    ok(`typing while the sheet is hidden for its camera restore, attempt ${attempt + 1}: every character arrives exactly once, in the editor and on disk`, found === 1 && foundOnDisk === 1, `"${hiddenWord}" found ${found} times in the editor, ${foundOnDisk} times in the saved note (after ${((Date.now() - saveStarted) / 1000).toFixed(1)} s)`)
  }
  // A switch from a focused text note to a PDF mounts no text editor: single-key shortcuts of the PDF view must not be swallowed.
  await openFromTree(page, 'Buch')
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await goTo('Lang')
    await sleep(2500)
    const textLine = await page.evaluate(() => {
      const view = document.querySelector('.paper-view').getBoundingClientRect()
      const l = [...document.querySelectorAll('.cm-line')].find((n) => { const b = n.getBoundingClientRect(); return (n.textContent ?? '').length > 40 && b.y > view.y + 20 && b.bottom < view.bottom - 20 })
      const b = l?.getBoundingClientRect()
      return b ? { x: b.x + 80, y: b.y + b.height / 2 } : null
    })
    assert.ok(textLine, 'a text line of the text note is on screen')
    await page.mouse.click(textLine.x, textLine.y)
    await sleep(300)
    await page.evaluate(() => {
      window.__keys = []
      if (window.__keysInstalled) return
      window.__keysInstalled = true
      window.addEventListener('keydown', (event) => { const t = event.target; window.__keys.push({ key: event.key, prevented: event.defaultPrevented, inEditor: t instanceof Element && Boolean(t.closest('.cm-content, input, textarea')) }) })
    })
    await page.locator('.note-tab-main', { hasText: 'Buch' }).first().click()
    // Like a user who clicks back into the text that is still on screen while the PDF opens: the editor has the focus again.
    await page.mouse.click(textLine.x, textLine.y)
    for (let i = 0; i < 18; i += 1) { await page.keyboard.press('x'); await sleep(55) }
    const keys = await page.evaluate(() => window.__keys)
    const outside = keys.filter((entry) => !entry.inEditor)
    const swallowed = outside.filter((entry) => entry.prevented)
    ok(`switch from a focused text note to a PDF, attempt ${attempt}: single-key shortcuts are not swallowed`, outside.length > 0 && swallowed.length === 0, `${outside.length} keys reached the PDF view, ${swallowed.length} swallowed`)
  }
  await app.quit()
} finally {
  stopAll()
  fs.rmSync(temporary, { recursive: true, force: true })
}
console.log(`held note typing: ${results.filter(Boolean).length}/${results.length} passed`)
process.exit(results.every(Boolean) ? 0 : 1)
