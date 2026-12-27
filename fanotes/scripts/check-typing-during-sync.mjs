// Writing in a note while the sync runs, in the real desktop app: nothing that arrives may move the caret or a key.
// Electron under Xvfb with a temp profile, signed in to the real fanotes-site/server.mjs on a spare local port (never
// production); a second device (the sync engine in this process) changes the open note and big notes beside it. With
// `.fanote` and with `.famd` notes:
//   arrival  the tablet changed the open note above and below the caret: the caret, a selection, the undo steps and the
//            text in the window stay, in the main pane and in the second one of the split view
//   typing   words typed into the middle of the note while big notes come in and the window is slow: after every word the
//            text and the caret are exactly where they belong (2026-12-12: the app handed an older text back, about 1 of
//            50 words got its last letter behind the caret)
//   both     words typed into the note while the tablet changes other lines of the same note: both are in it at the end
//   moment   the same with the order fixed (2026-12-14, 1 run in 4 of "both" lost the word being typed): the app's sync
//            write of the tablet's version is held (FANOTES_TEST_SYNC_HOLD, electron/main.cjs) while keys are typed, so
//            unsaved keys meet the arriving version every time, before and after it is written
// scripts/check-editor-outside-text.mjs has the same rules without the app, with the order of events fixed.
//   TYPING_SYNC_KINDS=fanote,famd  TYPING_SYNC_PHASES=arrival,typing,both,moment,split  TYPING_SYNC_ROUNDS=15  TYPING_SYNC_CPU=4
//   (CDP throttle)  TYPING_SYNC_LOAD=250 (ms of the longest artificial freeze)  TYPING_SYNC_REPORT=1 (count the bad words
//   only, for an older build)
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`typing during sync: skipped (${skip})`); process.exit(77) }

const KINDS = (process.env.TYPING_SYNC_KINDS || 'fanote,famd').split(',')
const PHASES = new Set((process.env.TYPING_SYNC_PHASES || 'arrival,typing,both,moment,split').split(','))
const ROUNDS = Number(process.env.TYPING_SYNC_ROUNDS || 15)
const CPU = Number(process.env.TYPING_SYNC_CPU || 4)
const LOAD = Number(process.env.TYPING_SYNC_LOAD || 250)
const REPORT = process.env.TYPING_SYNC_REPORT === '1'
const PASSWORD = 'korrektes pferd batterie'
const AT = '2026-11-01T08:00:00.000Z'
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
process.env.FANOTES_FANOTE_MIGRATION = '1'
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const stroke = (index) => ({ id: `s${index}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 60 }, (_, k) => ({ x: 0.1 + k * 0.001, y: 0.6 + (index % 50) * 0.005, t: k * 8, pressure: 0.5, pointerType: 'pen' })) })
const STROKES = Array.from({ length: 1000 }, (_, index) => stroke(index))
const { ok, failed } = createReporter()

const run = async (kind) => {
  const fanote = kind === 'fanote'
  const extension = `.${kind}`
  const bytesOf = async (text, strokes = []) => {
    const at = new Date().toISOString()
    const bytes = new TextEncoder().encode(famd.serializeFamd(text, { schema: 'fanotes-famd-v1', updatedAt: at, ink: { schemaVersion: 1, title: 'x', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: at, strokes }, worksheets: [], paperStyle: 'lines' }, 'v2'))
    if (!fanote) return bytes
    const written = await store.core.writeFanote({ kind: 'famd', title: 'x', created: AT, modified: at, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': bytes, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
    return new Uint8Array(written.bytes)
  }
  const textIn = async (bytes) => famd.parseFamd(Buffer.from(fanote ? await store.core.openFanote(new Uint8Array(bytes)).read('note.famd') : bytes).toString('utf8')).markdown
  const profile = createProfile(`typing-sync-${kind}-`, { syncAutomatic: true, experimentalFanoteFormat: fanote, syncDeviceName: 'Laptop' })
  const site = await startSite(profile.temporary)
  const front = await startSyncFront(site, profile.temporary)
  const user = `typing.${kind}.${Date.now().toString(36)}`

  // ── The other device ──
  const tabletFiles = new Map()
  const states = new Map()
  const secrets = new Map()
  const tablet = new SyncEngine(new SyncApi(site.origin))
  tablet.attach({
    async vaultId() { return 'vault-typing-tablet' },
    async scan() { return [...tabletFiles.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = tabletFiles.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { tabletFiles.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: tabletFiles.get(file).mtimeMs } },
    async remove(file) { tabletFiles.delete(file) },
    async readState(id) { return states.get(id) ?? null },
    async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.1', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  await tablet.start()
  await tablet.createAccount({ username: user, password: PASSWORD })
  tablet.vaultSyncChanged()
  const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); assert.equal(state.status, 'idle', `tablet: ${state.error}`) }
  await tabletSync()
  if (fanote) {
    await tablet.fanoteFormatStep('claim')
    await tablet.fanoteFormatStep('progress', { done: 0, total: 0 })
    await tablet.fanoteFormatStep('done')
  }
  const OPEN = `Tippen${extension}`
  const lines = Array.from({ length: 60 }, (_, index) => `Absatz ${index + 1}`)
  lines[39] = 'Hier schreiben'
  fs.writeFileSync(path.join(profile.vault, OPEN), await bytesOf(`# Tippen\n\n${lines.join('\n\n')}`))
  fs.writeFileSync(path.join(profile.vault, `Andere${extension}`), await bytesOf('# Andere'))
  const big = Array.from({ length: 4 }, (_, index) => `Heft ${index}${extension}`)
  const tabletDraws = async (turn) => {
    for (const name of big) tabletFiles.set(name, { bytes: await bytesOf(`# ${name}\n\nRunde ${turn}`, STROKES), mtimeMs: Date.now() })
    await tabletSync()
  }
  await tabletDraws(0)

  // The app's next sync write of a path matching `pattern` waits `ms` before its compare-and-swap (main.cjs testSyncWriteHold).
  const hold = path.join(profile.temporary, 'sync-hold.json')
  process.env.FANOTES_TEST_SYNC_HOLD = hold
  const app = launch(profile, front.args)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    const cdp = await page.context().newCDPSession(page)
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
    await sleep(500)
    await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
    const form = page.locator('form.sync-form').first()
    await form.locator('input[type=text]').first().fill(user)
    await form.locator('input[type=password]').first().fill(PASSWORD)
    await form.locator('button[type=submit]').click()
    await until(async () => (await page.locator('button', { hasText: 'Abmelden' }).count()) > 0, 'desktop signed in', 90_000)
    const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
    if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
    await page.keyboard.press('Escape')
    await until(() => big.every((name) => fs.existsSync(path.join(profile.vault, name))), 'download', 120_000)

    // ── The editor of one pane ──
    let pane = ''
    const inEditor = (work, value) => page.evaluate(([body, where, given]) => {
      const content = [...document.querySelectorAll('.cm-content')].find((node) => Boolean(node.closest('.split-pane')) === (where === 'split'))
      const view = (content?.cmView ?? content?.cmTile)?.view
      // eslint-disable-next-line no-new-func
      return view ? new Function('view', 'given', body)(view, given) : null
    }, [work, pane, value])
    /** Records what the window does with the keys, so that a word that goes wrong once in a while explains itself. */
    const record = () => page.evaluate(() => {
      if (window.__typingLog) return
      const log = window.__typingLog = []
      const note = (what, ...rest) => { log.push([Math.round(performance.now()), what, ...rest]); if (log.length > 400) log.shift() }
      const views = new WeakMap()
      let made = 0
      const nameOf = (view) => { if (!views.has(view)) views.set(view, `editor ${made += 1}`); return views.get(view) }
      const name = (node) => (node instanceof Element ? `${node.tagName.toLowerCase()}.${String(node.getAttribute('class') ?? '').slice(0, 50)}${node.isContentEditable ? '' : ' (not editable)'}` : String(node))
      for (const type of ['keydown', 'beforeinput', 'input', 'focusin', 'focusout', 'compositionstart']) document.addEventListener(type, (event) => note(type, event.key ?? event.data ?? '', name(event.target)), true)
      for (const type of ['blur', 'focus']) window.addEventListener(type, (event) => { if (event.target === window) note(`window ${type}`) })
      document.addEventListener('keydown', (event) => { if (event.defaultPrevented) note('key taken', event.key) })
      const editors = () => { for (const node of document.querySelectorAll('.cm-content')) { const view = (node.cmView ?? node.cmTile)?.view; if (view) nameOf(view) } return made }
      editors()
      const content = document.querySelector('.cm-content')
      const editor = Object.getPrototypeOf((content.cmView ?? content.cmTile).view)
      const update = editor.update
      editor.update = function (transactions) {
        const before = this.state.readOnly
        for (const change of transactions) {
          if (!change.docChanged) continue
          const parts = []
          change.changes.iterChanges((from, to, _from, _to, insert) => parts.push([from, to, insert.toString().slice(0, 60)]))
          note('change', nameOf(this), change.isUserEvent('input') ? 'typed' : change.isUserEvent('undo') || change.isUserEvent('redo') ? 'undo/redo' : 'from outside', JSON.stringify(parts))
        }
        const result = update.call(this, transactions)
        if (this.state.readOnly !== before) note('read-only', nameOf(this), this.state.readOnly)
        return result
      }
      new MutationObserver((list) => {
        for (const item of list) {
          if (item.type === 'attributes') { if (item.target.classList.contains('cm-content')) note('contenteditable', item.target.getAttribute('contenteditable')) }
          else for (const [what, nodes] of [['editor added', item.addedNodes], ['editor removed', item.removedNodes]]) for (const node of nodes) if (node instanceof Element && (node.matches('.cm-editor') || node.querySelector('.cm-editor'))) { editors(); note(what, name(node)) }
        }
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['contenteditable'] })
    })
    /**
     * The first save of the handwriting page (the sheet grew with the text, no stroke needed) adds the note's hidden
     * marker as its last line (App.tsx attachNoteInk). Only that is no wrong word: one marker, none before, at the very
     * end, with the id of the handwriting record the app wrote for this note.
     */
    const ownMarkerAdded = (before, after) => {
      if (before.includes('fanotes-ink:')) return false
      const id = /<!-- fanotes-ink:([\w-]{1,96}) -->\n$/u.exec(after)?.[1]
      if (!id || after !== `${before}${before.endsWith('\n') ? '' : '\n'}<!-- fanotes-ink:${id} -->\n`) return false
      const record = path.join(profile.vault, '.fanotes', 'assets', `${id}.json`)
      return fs.existsSync(record) && JSON.parse(fs.readFileSync(record, 'utf8')).title === 'Tippen'
    }
    /** Where the text differs from what was typed, and what the window did meanwhile. */
    const explain = async (expected, head, now, sent) => {
      let from = 0
      while (from < expected.length && expected[from] === now.text[from]) from += 1
      let end = 0
      while (end < Math.min(expected.length, now.text.length) - from && expected[expected.length - 1 - end] === now.text[now.text.length - 1 - end]) end += 1
      const cut = (text) => JSON.stringify(text.slice(Math.max(0, from - 30), text.length - end + 10).slice(0, 300))
      console.log(now.text === expected ? '  the text is right' : `  the text differs at ${from} (length ${now.text.length} instead of ${expected.length}): expected ${cut(expected)}, in the note ${cut(now.text)}`)
      console.log(`  caret at ${now.head}, expected at ${head}`)
      const seen = await page.evaluate((since) => {
        const node = document.activeElement
        const content = [...document.querySelectorAll('.cm-content')]
        return {
          focus: `${node?.tagName}.${String(node?.getAttribute('class') ?? '').slice(0, 80)}`,
          windowHasFocus: document.hasFocus(),
          editors: content.map((item) => ({ editable: item.isContentEditable, readOnly: (item.cmView ?? item.cmTile)?.view?.state.readOnly })),
          messages: [...document.querySelectorAll('[role=dialog], [role=alert], [role=status]')].map((item) => item.textContent.trim().slice(0, 100)).filter(Boolean),
          log: (window.__typingLog ?? []).filter(([at]) => at >= since),
        }
      }, sent - 1000)
      const { log, ...rest } = seen
      console.log(`  ${JSON.stringify(rest)}`)
      console.log(`  first key sent at ${sent}; the window recorded:\n${log.map((entry) => `    ${entry.join(' ')}`).join('\n')}`)
      await sleep(3000)
      const later = await state()
      console.log(`  3 s later: ${later.text === expected ? 'the text is right' : later.text === now.text ? 'unchanged' : `changed again, length ${later.text.length}`}`)
    }
    const state = () => inEditor('const { anchor, head } = view.state.selection.main; return { text: view.state.doc.toString(), anchor, head }')
    /** The paper's scroll position is the text's: where the caret's line is in the window. */
    const caretTop = () => inEditor('return view.coordsAtPos(view.state.selection.main.head)?.top ?? null')
    /** Scrolls the sheet until the caret is above the window. */
    const readFurtherDown = () => inEditor(`const scroller = view.dom.closest('.paper-view, .unified-note-view')
      scroller.scrollTop += view.coordsAtPos(view.state.selection.main.head).bottom - scroller.getBoundingClientRect().top + 60`)
    const lineTop = (line) => inEditor('return view.coordsAtPos(view.state.doc.toString().indexOf(given))?.top ?? null', `\n${line}`)
    const select = (anchor, head = anchor) => inEditor('view.focus(); view.dispatch({ selection: { anchor: given[0], head: given[1] }, scrollIntoView: true })', [anchor, head])
    const toCaretLine = async () => { const { text } = await state(); const at = text.indexOf('\n', text.indexOf('Hier schreiben')); await select(at); await sleep(400) }
    const onTablet = async () => (tabletFiles.has(OPEN) ? textIn(tabletFiles.get(OPEN).bytes) : '')
    /** The tablet has what is on the screen here, changes it and sends it. */
    const tabletEdits = async (change) => {
      await until(async () => { await tabletSync(); return (await onTablet()).trimEnd() === (await state()).text.trimEnd() }, 'the tablet has the open note', 90_000, 500)
      const text = change((await onTablet()).trimEnd())
      tabletFiles.set(OPEN, { bytes: await bytesOf(text), mtimeMs: Date.now() })
      await tabletSync()
      return text
    }
    const arrived = (text) => until(async () => (await state()).text.trimEnd() === text.trimEnd(), 'the tablet\'s text in the editor', 60_000, 100)

    const arrival = async (label) => {
      await toCaretLine()
      await page.keyboard.type(' eins zwei', { delay: 30 })
      const before = await state()
      const line = before.text.slice(before.text.lastIndexOf('\n', before.head - 1) + 1, before.head)
      const top = await caretTop()
      const next = await tabletEdits((text) => text.replace('Absatz 3\n', `Absatz 3 vom Tablet (${label})\n\nNeuer Absatz\n\nUnd noch einer\n`).replace('Absatz 50\n', `Absatz 50 (${label})\n`))
      await arrived(next)
      await sleep(600)
      const after = await state()
      ok(`${kind} ${label}: the caret stays behind the typed text`, after.anchor === after.head && after.text.slice(0, after.head).endsWith(`\n${line}`), JSON.stringify(after.text.slice(Math.max(0, after.head - 30), after.head)))
      const moved = Math.abs(await caretTop() - top)
      ok(`${kind} ${label}: the text stays where it is in the window`, moved <= 2, `${moved} px`)
      await toCaretLine()
      await page.keyboard.press('Control+z')
      ok(`${kind} ${label}: undo takes back what was typed here and nothing else`, (await state()).text.trimEnd() === next.replace(/ eins zwei\n/u, '\n').trimEnd() || (await state()).text.trimEnd() === next.replace(/ zwei\n/u, '\n').trimEnd(), JSON.stringify((await state()).text.slice(0, 60)))
      await page.keyboard.press('Control+Shift+z')

      const now = await state()
      const from = now.text.indexOf('Hier schreiben')
      await select(from + 'Hier schreiben'.length, from)
      await sleep(300)
      await readFurtherDown()
      await sleep(600)
      const reading = await lineTop('Absatz 47')
      const other = await tabletEdits((text) => text.replace(`Absatz 3 vom Tablet (${label})\n`, 'Absatz 3\n\nMehr\n').replace(`Absatz 50 (${label})\n`, 'Absatz 50\n'))
      await arrived(other)
      await sleep(600)
      const selected = await state()
      const readingNow = await lineTop('Absatz 47')
      ok(`${kind} ${label}: the lines being read stay, with the caret above the window`, reading !== null && readingNow !== null && Math.abs(readingNow - reading) <= 2, `${reading} -> ${readingNow}`)
      ok(`${kind} ${label}: a selection keeps its text`, selected.text.slice(selected.head, selected.anchor) === 'Hier schreiben', JSON.stringify(selected.text.slice(Math.min(selected.head, selected.anchor), Math.max(selected.head, selected.anchor)).slice(0, 80)))
    }

    await openFile(page, 'Tippen')
    await page.locator('.cm-content').first().waitFor()
    await sleep(1500)
    if (PHASES.has('arrival')) await arrival('main pane')

    // ── Words typed while big notes come in and the window is slow ──
    let running = true
    if (PHASES.has('typing')) {
      await toCaretLine()
      await sleep(1500)
      if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
      await page.evaluate((longest) => {
        const freeze = () => {
          const end = performance.now() + Math.random() * longest
          while (performance.now() < end);
          window.__load = setTimeout(freeze, Math.random() * 120)
        }
        if (longest) freeze()
      }, LOAD)
      const drawing = (async () => { for (let turn = 1; running; turn += 1) { await tabletDraws(turn); await sleep(1200) } })()
      await record()
      let wrong = 0
      let { text: expected, head } = await state()
      for (let round = 1; round <= ROUNDS; round += 1) {
        const sent = await page.evaluate(() => Math.round(performance.now()))
        const word = ` ${Array.from({ length: 9 }, () => 'bcdfghklmnprstvw'[Math.floor(Math.random() * 16)]).join('')}`
        for (const letter of word) { await page.keyboard.press(letter === ' ' ? 'Space' : letter); await sleep(30 + Math.random() * 180) }
        await sleep(600)
        expected = expected.slice(0, head) + word + expected.slice(head)
        head += word.length
        const now = await state()
        if (now.text !== expected && ownMarkerAdded(expected, now.text)) {
          console.log(`${kind} word ${round}: the app added the note's handwriting marker at the end`)
          expected = now.text
        }
        if (now.text !== expected || now.head !== head) {
          wrong += 1
          console.log(`${kind} word ${round}: typed ${JSON.stringify(word)}`)
          await explain(expected, head, now, sent)
          await toCaretLine()
          ;({ text: expected, head } = await state())
        }
      }
      running = false
      await drawing
      await page.evaluate(() => clearTimeout(window.__load))
      if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      ok(`${kind}: every word typed during the sync is whole and the caret behind it`, wrong === 0, `${wrong} of ${ROUNDS} wrong`)
    }

    // ── Both write in the same note ──
    if (PHASES.has('both')) {
      await toCaretLine()
      const start = (await state()).text
      const line = start.slice(start.lastIndexOf('\n', (await state()).head - 1) + 1, (await state()).head)
      let typed = ''
      let turns = 0
      running = true
      const writing = (async () => {
        while (running) {
          await tabletSync()
          const text = await onTablet()
          turns += 1
          tabletFiles.set(OPEN, { bytes: await bytesOf(text.replace(/^Absatz 5\b.*$/mu, `Absatz 5 Tablet ${turns}`).replace(/^Absatz 55\b.*$/mu, `Absatz 55 Tablet ${turns}`)), mtimeMs: Date.now() })
          await tabletSync()
          await sleep(900)
        }
      })()
      for (let round = 0; round < 10; round += 1) {
        const word = ` wort${round}`
        for (const letter of word) { await page.keyboard.press(letter === ' ' ? 'Space' : letter); await sleep(40 + Math.random() * 120) }
        typed += word
        const now = await state()
        if (!now.text.slice(0, now.head).endsWith(`\n${line}${typed}`)) { ok(`${kind}: both write, word ${round}`, false, JSON.stringify(now.text.slice(Math.max(0, now.head - 60), now.head + 20))); break }
        await sleep(round % 3 === 2 ? 5000 : 300)
      }
      running = false
      await writing
      await until(async () => { await tabletSync(); const [here, there] = [(await state()).text.trimEnd(), (await onTablet()).trimEnd()]; return here === there && here.includes(`Tablet ${turns}`) }, 'both devices have the same text', 60_000, 700).catch(() => undefined)
      const [here, there] = [(await state()).text, await onTablet()]
      ok(`${kind}: both write in the note, both texts are in it on both devices`, [here, there].every((text) => text.includes(`\n${line}${typed}\n`) && text.includes(`Absatz 5 Tablet ${turns}\n`) && text.includes(`Absatz 55 Tablet ${turns}\n`)), `${turns} changes; same: ${here.trimEnd() === there.trimEnd()}`)
      const copies = fs.readdirSync(profile.vault).filter((name) => name.includes('(Konflikt'))
      ok(`${kind}: no conflict copy`, copies.length === 0, copies.join())
    }

    // ── The tablet's version is written while keys are typed ──
    if (PHASES.has('moment')) {
      await toCaretLine()
      const start = await state()
      const line = start.text.slice(start.text.lastIndexOf('\n', start.head - 1) + 1, start.head)
      let typed = ''
      let lost = false
      for (let round = 1; round <= 3 && !lost; round += 1) {
        fs.writeFileSync(hold, JSON.stringify({ pattern: `^${OPEN.replace('.', '\\.')}$`, ms: 1500 }))
        await tabletEdits((text) => text.replace(/^Absatz 7\b.*$/mu, `Absatz 7 Moment ${round}`))
        // The app has the tablet's version and holds its write: keys typed now are unsaved when it is written, and
        // the next ones come while the window takes it in.
        await until(() => !fs.existsSync(hold), 'the app writes the tablet\'s version', 60_000, 20)
        const word = ` jetzt${round} und${round}`
        for (const letter of word) { await page.keyboard.press(letter === ' ' ? 'Space' : letter); await sleep(140) }
        typed += word
        await sleep(300)
        const now = await state()
        lost = !now.text.slice(0, now.head).endsWith(`\n${line}${typed}`)
        ok(`${kind}: typed while the tablet's version ${round} lands, every key is there`, !lost, JSON.stringify(now.text.slice(Math.max(0, now.head - 60), now.head + 20)))
        ok(`${kind}: typed while the tablet's version ${round} lands, the note stays writable`, await inEditor('return view.state.readOnly') === false)
        await until(async () => (await state()).text.includes(`Absatz 7 Moment ${round}\n`), 'the tablet\'s version in the editor', 30_000, 100).catch(() => undefined)
      }
      await until(async () => { await tabletSync(); const [here, there] = [(await state()).text.trimEnd(), (await onTablet()).trimEnd()]; return here === there && here.includes(typed) }, 'both devices have the same text', 60_000, 700).catch(() => undefined)
      const [here, there] = [(await state()).text, await onTablet()]
      ok(`${kind}: typed while the tablet's versions land, both are in it on both devices`, [here, there].every((text) => text.includes(`\n${line}${typed}\n`) && /Absatz 7 Moment \d\n/u.test(text)), `same: ${here.trimEnd() === there.trimEnd()}`)
      const copies = fs.readdirSync(profile.vault).filter((name) => name.includes('(Konflikt'))
      ok(`${kind}: typed while the tablet's versions land, no conflict copy`, copies.length === 0, copies.join())
    }

    // ── The second pane ──
    if (!PHASES.has('split')) return
    await openFile(page, 'Andere')
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem]', { hasText: 'Geteilte Ansicht' }).click()
    await page.waitForSelector('.split-pane .cm-content', { timeout: 10_000 })
    await sleep(1000)
    pane = 'split'
    await arrival('second pane')
  } finally {
    await stop(app, browser)
    await front.stop()
    await site.stop()
    profile.dispose()
  }
}

for (const kind of KINDS) await run(kind)
await vite.close()
if (failed() && !REPORT) { console.log(`${failed()} check(s) failed`); process.exit(1) }
console.log('typing during sync: ok')
process.exit(0)
