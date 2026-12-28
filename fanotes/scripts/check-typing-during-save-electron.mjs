// Real Electron: typing goes on while the app saves the note and looks at its file. Each first key after a save makes the app
// compare the tab with the file (useExternalTabChanges.ts). On a busy computer the answer is older than the tab's last save.
// The app took its own older text for someone else's edit, paused the note for a moment, the editor lost the focus and every
// key after that went nowhere (2026-12-25). The delay is made on purpose here (FANOTES_TEST_READ_DELAY), so no load is needed.
// Parts (TYPING_SAVE_PARTS=saves,tabs,outside,lock,kept,conflict,dead,close,pen; all by default):
//   saves    .md, .famd and .fanote: nothing is lost or locked by the app's own saves
//   tabs     the same when the note is closed and opened again, renamed, and in the second pane
//   outside  another program really changes the words being typed: the note pauses, neither version is overwritten
//   lock     keys typed while a note is locked wait in order (Enter, Backspace, Ctrl+Z, paste), and none follows the user elsewhere
//   kept     a note deleted outside is restored or saved under a new name with what was typed meanwhile
//   conflict typing goes on for seconds while a real conflict is open; then either version is chosen, or the note goes to the trash
//   dead     the same for ^ and ¨ on a Swiss keyboard (real key presses, lib/x-keys.py)
//   close    a pause ends and the window closes at once: the waiting text is in the file
//   pen      a stroke drawn and saved while an older page of ink is read stays, on screen and in the file
// Run: node scripts/check-typing-during-save-electron.mjs   (needs `vite build`, xvfb-run)
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`typing during save: skipped (${skip})`); process.exit(77) }
const require = createRequire(import.meta.url)
const { serializeFamd, parseFamd, emptyFamdPayload, stripFamdPayload } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok, failed } = createReporter()
const PARTS = (process.env.TYPING_SAVE_PARTS || 'saves,tabs,outside,lock,kept,conflict,dead,close,pen').split(',')
const AT = '2026-11-01T08:00:00.000Z'
const START = '# Tippen\n\nHier schreiben\n\nLetzte Zeile\n'
const strokeAt = (y) => ({ color: '#1d3557', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + k * 0.02, y, t: k * 8, pressure: 0.5 })) })
const famd = (text, strokes = []) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Tippen', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: new Date().toISOString(), strokes }, paperStyle: 'plain' })

const session = async (work, settings = {}) => {
  const profile = createProfile('typing-save-', { autosaveDelay: 100, ...settings })
  const file = (name) => path.join(profile.vault, name)
  const delay = path.join(profile.temporary, 'read-delay')
  process.env.FANOTES_TEST_READ_DELAY = delay
  process.env.FANOTES_TEST_INK_WRITES = '1'
  const inkOrder = path.join(profile.configHome, 'ink-writes.json')
  const slow = (ms) => (ms ? fs.writeFileSync(delay, String(ms)) : fs.rmSync(delay, { force: true }))
  const slowInk = (ms) => (ms ? fs.writeFileSync(inkOrder, JSON.stringify({ read: ms })) : fs.rmSync(inkOrder, { force: true }))
  const textOf = async (name) => {
    const raw = name.endsWith('.fanote') ? Buffer.from(await store.core.openFanote(new Uint8Array(fs.readFileSync(file(name)))).read('note.famd')).toString('utf8') : fs.readFileSync(file(name), 'utf8')
    return stripFamdPayload(raw).trimEnd()
  }
  const self = { profile, file, slow, slowInk, textOf, app: null, browser: null }
  self.start = async () => {
    self.app = launch(profile)
    const connected = await connect(self.app)
    self.browser = connected.browser
    self.page = connected.page
    await dismissNotices(self.page)
    self.cdp = await self.page.context().newCDPSession(self.page)
  }
  self.pane = '.cm-content'
  self.editor = (body) => self.page.evaluate(([code, pane]) => { const node = document.querySelector(pane); const view = (node?.cmView ?? node?.cmTile)?.view; return view ? new Function('view', code)(view) : null }, [body, self.pane])
  self.text = async () => (await self.editor('return view.state.doc.toString()')) ?? ''
  self.line = async () => /Hier.*/u.exec(await self.text())?.[0]
  self.locked = () => self.page.evaluate(() => document.querySelector('.cm-content')?.getAttribute('contenteditable') !== 'true')
  self.open = async (name, word = 'schreiben') => {
    await openFile(self.page, name.split('.')[0])
    await until(async () => (await self.text()).startsWith('# Tippen'), `${name} open`)
    await sleep(1000)
    await self.editor(`const text = view.state.doc.toString(); view.focus(); view.dispatch({ selection: { anchor: text.indexOf(${JSON.stringify(word)}) + ${word.length} } })`)
  }
  /** Counts how often an editor on the screen is made read-only from here on. */
  self.watchLocks = () => self.page.evaluate(() => {
    window.__locks = 0
    window.__watch?.disconnect()
    window.__watch = new MutationObserver((records) => { for (const { target } of records) if (target.classList.contains('cm-content') && target.getAttribute('contenteditable') !== 'true') window.__locks += 1 })
    window.__watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['contenteditable'] })
  })
  self.locks = () => self.page.evaluate(() => window.__locks)
  // The person comes back from the other program: only then the app surely looks (its own refresh of the list can swallow what the watcher saw).
  self.back = () => self.page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  self.type = async (text, pause = 40) => { for (const key of text) { await self.page.keyboard.press(key === ' ' ? 'Space' : key); await sleep(pause) } }
  try { await work(self) } finally { await stop(self.app, self.browser); if (!failed()) profile.dispose() }
}

const parts = {
  saves: async () => {
    for (const fanote of [false, true]) {
      await session(async (s) => {
        const names = fanote ? ['Archiv.fanote'] : ['Text.md', 'Schrift.famd']
        for (const name of names) {
          if (name.endsWith('.fanote')) fs.writeFileSync(s.file(name), Buffer.from((await store.core.writeFanote({ kind: 'famd', title: 'Archiv', created: AT, modified: AT, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': new TextEncoder().encode(famd(START)), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })).bytes))
          else fs.writeFileSync(s.file(name), name.endsWith('.md') ? START : famd(START))
        }
        await s.start()
        for (const name of names) {
          s.slow(0)
          await s.open(name)
          await s.watchLocks()
          s.slow(700)
          const typed = ' abcdefghijklmnopqrstuvwxyz'
          await s.type(typed, 260)
          s.slow(0)
          await sleep(2000)
          const wanted = START.replace('schreiben', `schreiben${typed}`).trimEnd()
          ok(`${name}: every key typed while the app saves is in the note`, (await s.text()).trimEnd() === wanted, JSON.stringify(await s.line()))
          ok(`${name}: the editor keeps the focus`, await s.editor('return view.hasFocus'))
          const locks = await s.locks()
          ok(`${name}: the app's own save never locks the note`, locks === 0, `${locks} locks`)
          // An archive is packed 10 s after the last change.
          ok(`${name}: the file holds what was typed`, await until(async () => (await s.textOf(name)) === wanted, 'file', fanote ? 40_000 : 6_000, 300).catch(() => false), JSON.stringify(/Hier.*/u.exec(await s.textOf(name))?.[0]))
        }
      }, { experimentalFanoteFormat: fanote })
    }
  },

  tabs: () => session(async (s) => {
    const texts = (name) => s.textOf(name)
    fs.writeFileSync(s.file('Text.md'), START)
    fs.writeFileSync(s.file('Andere.md'), '# Tippen\n\nAndere Notiz\n')
    await s.start()
    await s.open('Text.md')
    await s.watchLocks()
    s.slow(700)
    await s.type(' abc', 260)
    await s.page.keyboard.press('Control+w')
    await until(async () => !(await s.text()).includes('abc'), 'the tab is closed')
    await s.open('Text.md', 'schreiben abc')
    await s.type('defghi', 260)
    ok('tabs: closed and opened again, every key is in the note', (await s.line()) === 'Hier schreiben abcdefghi', JSON.stringify(await s.line()))

    await s.page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Text' }).first().click({ button: 'right' })
    await s.page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
    const field = s.page.locator('.file-tree__rename-input')
    await field.fill('Neu')
    await field.press('Enter')
    await until(() => fs.existsSync(s.file('Neu.md')) && !fs.existsSync(s.file('Text.md')), 'renamed', 10_000)
    // The file has its new name a moment before the window follows, makes the editor again and gives the focus to the row.
    await s.page.locator('.note-tab').filter({ hasText: 'Neu' }).first().waitFor({ timeout: 8000 })
    await until(async () => !await s.locked(), 'the note can be edited', 8000)
    await sleep(700)
    await s.editor("const text = view.state.doc.toString(); view.focus(); view.dispatch({ selection: { anchor: text.indexOf('defghi') + 6 } })")
    await s.watchLocks()
    await s.type('jklmno', 260)
    const line = 'Hier schreiben abcdefghijklmno'
    ok('tabs: renamed, every key is in the note', (await s.line()) === line, JSON.stringify(await s.line()))
    ok('tabs: renamed, no lock', (await s.locks()) === 0, `${await s.locks()} locks`)
    ok('tabs: the file with the new name holds them', await until(async () => (await texts('Neu.md')).includes(`${line}\n`), 'file', 8000).catch(() => false) && !fs.existsSync(s.file('Text.md')), JSON.stringify(await texts('Neu.md')))

    await openFile(s.page, 'Andere')
    await until(async () => (await s.text()).includes('Andere Notiz'), 'the other note')
    await s.page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await s.page.locator('[role=menuitem]', { hasText: 'Geteilte Ansicht' }).click()
    await s.page.waitForSelector('.split-pane .cm-content', { timeout: 10_000 })
    await sleep(1000)
    s.pane = '.split-pane .cm-content'
    await s.editor("const text = view.state.doc.toString(); view.focus(); view.dispatch({ selection: { anchor: text.indexOf('mno') + 3 } })")
    await s.watchLocks()
    await s.type('pqrstuvw', 260)
    ok('tabs: second pane, every key is in the note', (await s.line()) === `${line}pqrstuvw`, JSON.stringify(await s.line()))
    ok('tabs: second pane, no lock', (await s.locks()) === 0, `${await s.locks()} locks`)
    ok('tabs: second pane, the file holds them', await until(async () => (await texts('Neu.md')).includes(`${line}pqrstuvw\n`), 'file', 8000).catch(() => false), JSON.stringify(await texts('Neu.md')))
  }),

  outside: () => session(async (s) => {
    fs.writeFileSync(s.file('Text.md'), START)
    await s.start()
    await s.open('Text.md')
    s.slow(700)
    await s.type(' abcde', 200)
    const other = START.replace(/Hier.*/u, 'Hier schreibt ein anderes Programm')
    fs.writeFileSync(s.file('Text.md'), other)
    let paused = false
    for (const key of 'fghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz') { await s.page.keyboard.press(key); await sleep(120); if (await s.page.locator('.external-banner.is-conflict').count()) { paused = true; break } }
    ok('outside: the note pauses while the typing goes on', paused || await until(async () => (await s.page.locator('.external-banner.is-conflict').count()) > 0, 'banner', 8000).catch(() => false))
    s.slow(0)
    await sleep(2500)
    ok('outside: the file keeps the other version', (await s.textOf('Text.md')) === other.trimEnd(), JSON.stringify(/Hier.*/u.exec(await s.textOf('Text.md'))?.[0]))
    ok('outside: the tab keeps the typed text', (await s.line())?.startsWith('Hier schreiben abcdef'), JSON.stringify(await s.line()))
  }),

  lock: () => session(async (s) => {
    fs.writeFileSync(s.file('Text.md'), START)
    fs.writeFileSync(s.file('Andere.md'), '# Tippen\n\nAndere Notiz\n')
    await s.start()
    const away = path.join(s.profile.temporary, 'Text.md')
    const lock = async () => { await until(async () => (await s.textOf('Text.md')) === (await s.text()).trimEnd(), 'saved', 8000); await sleep(400); fs.renameSync(s.file('Text.md'), away); await s.back(); await until(s.locked, 'the note is locked', 12_000) }
    const unlock = async () => { fs.copyFileSync(away, s.file('Text.md')); fs.rmSync(away); await s.back(); await until(async () => !await s.locked(), 'the note can be edited again', 12_000); await sleep(300) }
    await s.open('Text.md')
    await s.type(' eins')
    await lock()
    ok('lock: the editor keeps the focus', await s.editor('return view.hasFocus'))
    await s.type(' zweix')
    await s.page.keyboard.press('Backspace')
    await s.page.keyboard.press('Enter')
    await s.type('drei')
    await s.editor("const data = new DataTransfer(); data.setData('text/plain', ' vier'); view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))")
    await s.type(' neun') // a word autocorrect leaves alone (it makes fünf of fuenf)
    ok('lock: nothing changes while the note is locked', (await s.line()) === 'Hier schreiben eins', JSON.stringify(await s.line()))
    await unlock()
    await s.type(' sechs')
    const wanted = START.replace('schreiben', 'schreiben eins zwei\ndrei vier neun sechs').trimEnd()
    ok('lock: Enter, Backspace, paste and keys come in the order they were typed', (await s.text()).trimEnd() === wanted, JSON.stringify(await s.text()))
    ok('lock: the file holds them', await until(async () => (await s.textOf('Text.md')) === wanted, 'file', 6000).catch(() => false), JSON.stringify(await s.textOf('Text.md')))

    await sleep(900)
    await s.type('abc')
    await lock()
    await s.page.keyboard.press('Control+z')
    await s.type('X')
    await unlock()
    ok('lock: Ctrl+Z waits its turn', (await s.text()).includes('sechsX\n'), JSON.stringify(await s.text()))

    // Text that comes without a key: the emoji panel, dictation, an on-screen keyboard.
    const plain = (await s.text()).trimEnd()
    await lock()
    await s.page.keyboard.type('a')
    await s.page.keyboard.insertText('ß😀')
    await s.page.keyboard.type('b')
    await unlock()
    ok('lock: text without a key waits too', (await s.text()).trimEnd() === plain.replace('sechsX', 'sechsXaß😀b'), JSON.stringify(await s.text()))
    for (let index = 0; index < 4; index += 1) await s.page.keyboard.press('Backspace')
    ok('lock: and it can be deleted again', (await s.text()).trimEnd() === plain, JSON.stringify(await s.text()))
    await lock()
    const before = (await s.text()).trimEnd()
    await s.type('Y')
    const field = s.page.getByPlaceholder(/^Im Vault suchen/u)
    await field.click()
    await s.type('such')
    await unlock()
    ok('lock: what was typed elsewhere stays there', (await field.inputValue()).endsWith('such') && !(await s.text()).includes('such'), await field.inputValue().catch(() => 'no field'))
    ok('lock: the focus stays where the user went', !await s.editor('return view.hasFocus'))
    ok('lock: the key typed before is in the note', (await s.text()).trimEnd() === before.replace('sechsX', 'sechsXY'), JSON.stringify(await s.text()))
    await field.fill('')
    await s.page.keyboard.press('Escape')

    await s.editor('view.focus()')
    await until(async () => (await s.textOf('Text.md')) === (await s.text()).trimEnd(), 'saved', 8000)
    await lock()
    await s.type('Z')
    await openFile(s.page, 'Andere')
    await until(async () => (await s.text()).includes('Andere Notiz'), 'the other note')
    await unlock()
    ok('lock: no key goes into another note', (await s.text()).trimEnd() === '# Tippen\n\nAndere Notiz', JSON.stringify(await s.text()))
    ok('lock: it is saved in its own note', await until(async () => (await s.textOf('Text.md')).includes('sechsXYZ'), 'file', 8000).catch(() => false), JSON.stringify(await s.textOf('Text.md')))
  }),

  kept: () => session(async (s) => {
    fs.writeFileSync(s.file('Text.md'), START)
    await s.start()
    await s.open('Text.md')
    const button = (text) => s.page.locator('.external-banner button', { hasText: text }).first()
    const paused = async (typed) => {
      await until(async () => fs.existsSync(s.file('Text.md')) && (await s.textOf('Text.md')) === (await s.text()).trimEnd(), 'saved', 8000)
      await sleep(400)
      fs.rmSync(s.file('Text.md'))
      await s.back()
      await until(s.locked, 'the note is locked', 12_000)
      await s.type(typed)
    }
    await paused(' eins')
    await button('Wiederherstellen').click()
    const holds = (name, line) => until(async () => fs.existsSync(s.file(name)) && (await s.textOf(name)).includes(`${line}\n`), 'file', 8000).catch(() => false)
    ok('kept: "Wiederherstellen" writes what was typed during the pause', await holds('Text.md', 'Hier schreiben eins'), JSON.stringify(await s.line()))
    await until(async () => !await s.locked(), 'the note can be edited', 8000)
    await sleep(700)
    await s.editor("const text = view.state.doc.toString(); view.focus(); view.dispatch({ selection: { anchor: text.indexOf('eins') + 4 } })")
    await paused(' zwei')
    await button('Speichern unter').click()
    const field = s.page.locator('.external-banner input')
    await field.fill('Neu')
    await field.press('Enter')
    ok('kept: "Speichern unter" writes what was typed during the pause', await holds('Neu.md', 'Hier schreiben eins zwei'), JSON.stringify(await s.line()))
    ok('kept: the note shows it', (await s.line()) === 'Hier schreiben eins zwei', JSON.stringify(await s.line()))
  }),

  conflict: () => session(async (s) => {
    const other = START.replace(/Hier.*/u, 'Hier schreibt ein anderes Programm')
    const names = ['Fremde', 'Meine', 'Papierkorb']
    for (const name of names) fs.writeFileSync(s.file(`${name}.md`), START)
    fs.writeFileSync(s.file('Andere.md'), '# Tippen\n\nAndere Notiz\n')
    await s.start()
    const copies = (name) => fs.readdirSync(s.profile.vault).filter((file) => file.startsWith(name) && file !== `${name}.md`).map((file) => fs.readFileSync(s.file(file), 'utf8'))
    const paused = async (name) => {
      await s.open(`${name}.md`)
      await s.type(' eins')
      fs.writeFileSync(s.file(`${name}.md`), other)
      await s.back()
      await until(async () => (await s.page.locator('.external-banner.is-conflict').count()) > 0 && await s.locked(), 'the conflict', 12_000)
      await s.type(' zwei drei vier', 200)
    }
    const mine = 'Hier schreiben eins zwei drei vier'
    const settled = () => until(async () => !await s.locked(), 'the note can be edited again', 12_000).then(() => sleep(1500))

    await paused('Fremde')
    await s.page.locator('.external-banner button', { hasText: 'Externe Fassung laden' }).click()
    await settled()
    ok('conflict, the other version: it is shown as it is', (await s.text()).trimEnd() === other.trimEnd(), JSON.stringify(await s.line()))
    ok('conflict, the other version: the file holds it', (await s.textOf('Fremde.md')) === other.trimEnd(), JSON.stringify(await s.textOf('Fremde.md')))
    ok('conflict, the other version: all that was typed is in the copy', copies('Fremde').filter((text) => text.includes(`${mine}\n`)).length === 1, JSON.stringify(copies('Fremde')))

    await paused('Meine')
    await s.page.locator('.external-banner button', { hasText: 'Meine Fassung behalten' }).click()
    await settled()
    ok('conflict, my version: every key once', (await s.line()) === mine, JSON.stringify(await s.line()))
    ok('conflict, my version: the file holds it', await until(async () => (await s.textOf('Meine.md')).includes(`${mine}\n`), 'file', 8000).catch(() => false), JSON.stringify(await s.textOf('Meine.md')))
    ok('conflict, my version: the other one is in the copy', copies('Meine').some((text) => text.includes('ein anderes Programm')), JSON.stringify(copies('Meine')))

    await openFile(s.page, 'Andere')
    await until(async () => (await s.text()).includes('Andere Notiz'), 'the other note')
    await paused('Papierkorb')
    await s.page.locator('.file-tree__row:not([data-kind="folder"])', { has: s.page.locator('.file-tree__name', { hasText: /^Papierkorb$/u }) }).first().click({ button: 'right' })
    await s.page.locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).click()
    await s.page.locator('[role=dialog] button, [role=alertdialog] button', { hasText: /Papierkorb|Verschieben|Löschen/u }).last().click()
    await sleep(3000)
    const everywhere = ['Fremde.md', 'Meine.md', 'Andere.md'].map((name) => fs.readFileSync(s.file(name), 'utf8'))
    ok('conflict, moved to the trash: no other note gets the waiting keys', everywhere[0].trimEnd() === other.trimEnd() && everywhere[1].split('vier').length === 2 && everywhere[2].trimEnd() === '# Tippen\n\nAndere Notiz', JSON.stringify(everywhere))
    // Not judged: where the text of the note itself went (its file and copies, the app's trash, the history).
    const held = vaultFiles(s.profile.temporary, { hidden: true }).filter((name) => /\.(?:md|famd|json)$/u.test(name) && !name.endsWith('Meine.md') && !name.includes('Fremde'))
      .filter((name) => { try { return fs.readFileSync(path.join(s.profile.temporary, name), 'utf8').includes(mine) } catch { return false } })
    console.log(`     after the trash: file ${fs.existsSync(s.file('Papierkorb.md')) ? 'still there' : 'gone'}, its typed text in ${JSON.stringify(held)}`)
  }, { autosaveDelay: 4000 }),

  dead: () => session(async (s) => {
    fs.writeFileSync(s.file('Text.md'), START)
    await s.start()
    await s.open('Text.md')
    fs.appendFileSync(`${s.profile.dialogs}.commands`, 'display\n')
    const shown = `${s.profile.dialogs}.display`
    await until(() => fs.existsSync(shown), 'the display')
    await sleep(200)
    const env = { ...process.env, ...JSON.parse(fs.readFileSync(shown, 'utf8')) }
    const press = async (...keys) => {
      const run = spawnSync('python3', [path.join(root, 'scripts/lib/x-keys.py'), ...keys], { env, encoding: 'utf8' })
      if (run.status !== 0) throw new Error(`x-keys: ${run.stderr || run.error?.message}`)
      await sleep(300)
    }
    // Without a lock first: this is what the keys give.
    await press('space', 'dead_circumflex', 'e', 'dead_diaeresis', 'i', 'n')
    ok('dead: the keys make ê and ï', (await s.line()) === 'Hier schreiben êïn', JSON.stringify(await s.line()))
    await until(async () => (await s.textOf('Text.md')) === (await s.text()).trimEnd(), 'saved', 8000)
    await sleep(400)
    const away = path.join(s.profile.temporary, 'Text.md')
    fs.renameSync(s.file('Text.md'), away)
    await s.back()
    await until(s.locked, 'the note is locked', 12_000)
    await press('space', 'a', 'dead_circumflex', 'e', 'dead_diaeresis', 'i', 'n', 'BackSpace', 'm')
    fs.copyFileSync(away, s.file('Text.md'))
    await s.back()
    await until(async () => !await s.locked(), 'the note can be edited again', 12_000)
    await sleep(500)
    ok('dead: ê and ï typed during the lock are in the note', (await s.line()) === 'Hier schreiben êïn aêïm', JSON.stringify(await s.line()))
  }),

  close: async () => {
    await session(async (s) => {
      fs.writeFileSync(s.file('Text.md'), START)
      await s.start()
      await s.open('Text.md')
      await s.type(' eins')
      await until(async () => (await s.textOf('Text.md')).includes('eins'), 'saved', 8000)
      fs.rmSync(s.file('Text.md'))
      await s.back()
      await until(s.locked, 'the note is locked', 12_000)
      await s.type(' zwei')
      fs.appendFileSync(`${s.profile.dialogs}.commands`, 'close\n')
      const kept = () => fs.readdirSync(s.profile.vault).filter((name) => name.endsWith('.md')).map((name) => fs.readFileSync(s.file(name), 'utf8')).join('')
      ok('close: what was typed during a lock is kept beside the note when the window closes', await until(() => kept().includes('Hier schreiben eins zwei'), 'copy', 10_000).catch(() => false), JSON.stringify(kept()))
    })
    await session(async (s) => {
    fs.writeFileSync(s.file('Text.md'), START)
    await s.start()
    await s.open('Text.md')
    const away = path.join(s.profile.temporary, 'Text.md')
    fs.renameSync(s.file('Text.md'), away)
    await s.type(' wartet')
    await until(s.locked, 'the note is locked', 12_000)
    await s.type(' noch')
    fs.copyFileSync(away, s.file('Text.md'))
    await s.back()
    await until(async () => !await s.locked(), 'the note can be edited again', 12_000)
    fs.appendFileSync(`${s.profile.dialogs}.commands`, 'close\n')
    const wanted = START.replace('schreiben', 'schreiben wartet noch').trimEnd()
    ok('close: the waiting text is in the file', await until(async () => (await s.textOf('Text.md')) === wanted, 'file', 10_000).catch(() => false), JSON.stringify(/Hier.*/u.exec(await s.textOf('Text.md'))?.[0]))
  }, { autosaveDelay: 750 })
  },

  pen: () => session(async (s) => {
    const base = [strokeAt(0.6), strokeAt(0.65)]
    fs.writeFileSync(s.file('Schrift.famd'), famd(START, base))
    await s.start()
    await s.open('Schrift.famd')
    const live = () => s.page.evaluate(() => Boolean(document.querySelector('canvas.lw-tablet-canvas-live.is-input-active')))
    if (!await live()) { await s.page.keyboard.press('Control+d'); await until(live, 'the pen is on') }
    await sleep(1500)
    const strokes = () => { try { return parseFamd(fs.readFileSync(s.file('Schrift.famd'), 'utf8')).payload?.ink?.strokes ?? [] } catch { return [] } }
    const box = await s.page.evaluate(() => { const r = document.querySelector('.paper-view .unified-paper').getBoundingClientRect(); return { x: r.left, y: Math.max(r.top, 0), w: r.width } })
    const draw = async (row) => {
      const pen = { button: 'left', pointerType: 'pen', force: 0.5 }
      const at = (k) => ({ x: box.x + 150 + k * 8, y: box.y + 330 + row * 40 + Math.sin(k) * 8 })
      await s.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at(0), buttons: 1, clickCount: 1, ...pen })
      for (let k = 1; k < 20; k += 1) await s.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at(k), buttons: 1, ...pen })
      await s.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at(19), buttons: 0, clickCount: 1, ...pen })
    }
    const calls = () => { try { return fs.readFileSync(path.join(s.profile.configHome, 'ink-calls.log'), 'utf8') } catch { return '' } }
    // Another program changes the text, then text and ink: the app reads the page of ink again, slowly. Strokes drawn and
    // saved during that read are newer than the page it brings.
    let wanted = strokes().length
    let row = 0
    for (const [what, more] of [['the text', []], ['text and ink', [strokeAt(0.7)]]]) {
      const seen = calls().length
      s.slowInk(4000)
      const { payload } = parseFamd(fs.readFileSync(s.file('Schrift.famd'), 'utf8'))
      const ink = { ...payload.ink, strokes: [...payload.ink.strokes, ...more], updatedAt: new Date().toISOString() }
      fs.writeFileSync(s.file('Schrift.famd'), serializeFamd(START.replace('Letzte Zeile', `Von aussen: ${what}`), { ...payload, ink }))
      wanted += more.length + 1
      await s.back()
      await until(async () => (await s.text()).includes(what), 'the outside text', 12_000).catch(async (error) => {
        const banner = await s.page.locator('.external-banner').allInnerTexts()
        throw new Error(`${error.message}; editor ${JSON.stringify(await s.text())}, file ${JSON.stringify(await s.textOf('Schrift.famd'))}, banner ${JSON.stringify(banner)}\n${calls().slice(seen)}`)
      })
      await until(() => calls().slice(seen).includes('> read-famd-ink'), 'the page is being read', 8000)
      await draw(row)
      ok(`pen, ${what} changed: the stroke is saved during the read`, await until(() => strokes().length >= wanted, 'stroke', 8000).catch(() => false), `${strokes().length} of ${wanted} strokes`)
      await sleep(5000)
      s.slowInk(0)
      const after = calls().length
      await draw(row + 1)
      wanted += 1
      row += 2
      await sleep(4000)
      ok(`pen, ${what} changed: no stroke is lost when the older page arrives`, strokes().length === wanted, `${strokes().length} of ${wanted} strokes in the file`)
      const sent = Number(/> save-drawing (\d+) strokes/gu.exec(calls().slice(after))?.[1])
      ok(`pen, ${what} changed: no stroke goes from the screen`, sent === wanted, `${sent} of ${wanted} strokes on the board`)
      ok(`pen, ${what} changed: the outside text is still there`, (await s.textOf('Schrift.famd')).includes(what))
      if (process.env.TYPING_SAVE_TRACE) console.log(strokes().map((stroke) => `${stroke.id} ${stroke.color} y ${stroke.points[0].y.toFixed(3)} n ${stroke.points.length}`).join('\n'), calls().slice(seen))
    }
  }),
}

for (const name of PARTS) {
  try { await parts[name]() } catch (error) { ok(`${name}: ran to its end`, false, error?.message ?? error) }
}
if (failed()) { console.error(`${failed()} check(s) failed`); process.exit(1) }
console.log('typing during save: ok')
