// Somebody types while the automatic conversion turns the note into an archive: every word arrives in the note's archive and in the
// tab, and the tab goes along. Beside a PDF the note becomes `X (2).fanote`, because the PDF has the name: up to 2026.12.2-beta.8 the
// tab did not find it, took the note for deleted, and what was typed was in no file.
//   notes    pdf: beside a PDF with ink, in an account (the first conversion), a second device syncs along; beside: the same in a
//            vault without an account, where the note keeps the name and the PDF gets `X (PDF)`; alone; ink: alone with its own ink
//   places   the tab, the second pane; window: the tab while the note is also open in a window of its own (which only shows it)
//   moments  the conversion is held in the real app: before the archive has its name (new), before the old file goes (before), once
//            it is gone (after). Typing goes on before, during and after the hold.
//   blocked  a loose `Zelle (2).md` lies where the archive gets its name and cannot be converted (nobody can say whose the handwriting beside
//            it is): the archive cannot be opened, so the words go into a note of their own, the tab stays open for typing
//   soon     the same with one that is converted right after: the tab waits, then goes on in the archive the list names
//   same     blocked, and that file holds the very text of the note: it is another note all the same, and the words are not in it
//   paused   blocked, and nothing is typed: the tab is paused, and goes on by itself in the archive once that file is gone
//   killed   the app is killed two seconds after the last word: all of it is there at the next start
//   other    at the hold before the old file goes, the archive the list names is replaced by one with another text: nothing is written into it, the words are in a note of their own
// Real Electron under Xvfb, a local site server for `pdf`, a second sync client as the other device; made-up notes and accounts. TYPING_CASE=<note>:<place>:<moment>[:kill|:other|:blocked|:soon|:same|:paused]: one case, a comma between several.
// Needs `vite build` (dist/), xvfb-run, openssl, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !electronBinary ? 'no Electron' : !has('openssl') ? 'no openssl' : ''
if (skip) { console.log(`typing-through-conversion: skipped (${skip})`); process.exit(77) }
const { emptyFamdPayload, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const { ok, failed } = createReporter()
const AT = '2026-11-01T08:00:00.000Z'
const ink = (id, text, layout) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, id, title: id, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, ...(layout ? { pdfLayout: { column: 700, top: 24, gap: 18, border: 1 } } : {}), strokes: [{ color: '#2457d6', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 12 }, (_, k) => ({ x: 0.2 + k * 0.01, y: 0.2, t: k * 8, pressure: 0.5 })) }] } })
const TEXT = '# Zelle\n\nDie Zelle hat einen Kern.\n'
const all = ['pdf', 'beside', 'alone', 'ink'].flatMap((note) => ['new', 'before', 'after'].map((moment) => `${note}:tab:${moment}`))
  .concat(['new', 'before', 'after'].flatMap((moment) => [`pdf:pane:${moment}`, `pdf:window:${moment}`]), 'pdf:tab:after:kill', 'pdf:tab:before:kill', 'pdf:tab:before:other', 'pdf:tab:before:blocked', 'pdf:tab:before:soon', 'pdf:tab:after:same', 'pdf:tab:before:paused')
const cases = (process.env.TYPING_CASE ?? all.join()).split(',')

// The account and the second device of the `pdf` cases.
const PASSWORD = 'korrektes pferd batterie'
let server = null
const account = async () => {
  if (!server) {
    process.env.FANOTES_FANOTE_MIGRATION = '1'
    const folder = tempFolder('type-conv-site-')
    const site = await startSite(folder)
    globalThis.window = Object.assign(Object.create(null), {
      setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined,
      fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
    })
    const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
    server = { site, vite, folder, front: await startSyncFront(site, folder), SyncApi: (await vite.ssrLoadModule('/src/lib/sync/api.ts')).SyncApi, SyncEngine: (await vite.ssrLoadModule('/src/lib/sync/engine.ts')).SyncEngine, users: 0 }
  }
  const [files, states, secrets] = [new Map(), new Map(), new Map()]
  const tablet = new server.SyncEngine(new server.SyncApi(server.site.origin))
  tablet.attach({
    async vaultId() { return 'vault-tablet' },
    async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    async readState(id) { return states.get(id) ?? null }, async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null }, async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.2', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  await tablet.start()
  const user = `type${server.users += 1}.${Date.now().toString(36)}`
  await tablet.createAccount({ username: user, password: PASSWORD })
  tablet.vaultSyncChanged()
  return { user, tablet, files }
}
const signIn = async (page, user) => {
  await page.keyboard.press('Control+,')
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(user)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').count()) > 0, 'signed in', 90_000)
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
  if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
  await page.keyboard.press('Escape')
}

const run = async (name) => {
  const [note, place, moment, then] = name.split(':')
  const twin = note === 'pdf' || note === 'beside'
  const profile = createProfile('type-conv-', { experimentalFanoteFormat: true, ...(note === 'pdf' ? { syncVaultEnabled: true, syncAutomatic: true, syncDeviceName: 'Laptop' } : {}) })
  const at = (file) => path.join(profile.vault, file)
  const archive = note === 'pdf' ? 'Zelle (2).fanote' : 'Zelle.fanote'
  const marker = '<!-- fanotes-ink:ink-zelle -->\n'
  fs.writeFileSync(at('Andere.md'), '# Andere\n')
  fs.writeFileSync(at('Zelle.md'), note === 'ink' ? `${TEXT}\n${marker}` : TEXT)
  if (twin) { fs.writeFileSync(at('Zelle.pdf'), makePdf(['[0 0 595 842]'])); fs.writeFileSync(at('Zelle.famd'), ink('ink-zelle', marker, true)) }
  const blocked = then === 'blocked' || then === 'same' || then === 'paused'
  const loose = then === 'same' ? TEXT : '# Fremd\n\nGanz anderer Text.\n'
  if (blocked || then === 'soon') fs.writeFileSync(at('Zelle (2).md'), loose)
  if (blocked) { fs.writeFileSync(at('Zelle (2).pdf'), makePdf(['[0 0 595 842]'])); fs.writeFileSync(at('Zelle (2).famd'), ink('ink-zwei', '# Irgendwas\n\nNiemand nennt das.\n', true)) }
  if (note === 'ink') fs.writeFileSync(at('Zelle.famd'), ink('ink-zelle', `${TEXT}\n${marker}`, false))
  const sign = (file) => path.join(path.dirname(profile.dialogs), file)
  const go = (file) => fs.writeFileSync(sign(`${file}.go`), '')
  process.env.FANOTES_TEST_HOLD_NEW = at(archive)
  process.env.FANOTES_TEST_HOLD_FROM = moment === 'new' ? '' : `${moment}\t${at('Zelle.md')}`
  const other = note === 'pdf' ? await account() : null
  const start = () => launch(profile, other ? server.front.args : [])
  let app = start(), browser = null
  try {
    let { page, browser: connected } = await connect(app, '.file-tree')
    browser = connected
    await dismissNotices(page)
    if (other) await signIn(page, other.user)
    const kick = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    await until(async () => { if (other) { await kick(); await sleep(500); await other.tablet.syncNow('manual') } return fs.existsSync(sign(`${archive}.held`)) }, 'the conversion reached the note', 100_000)
    const row = (file) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`).first()
    const menu = async (file, item) => { await row(file).click({ button: 'right' }); await page.locator('.file-tree__context-menu button', { hasText: item }).first().click() }
    let own = null
    if (place === 'pane') {
      await row('Andere.md').dblclick()
      await sleep(500)
      await menu('Zelle.md', 'Rechts öffnen')
      await page.locator('.split-pane-head').first().waitFor({ timeout: 15_000 })
    } else {
      if (place === 'window') {
        await menu('Zelle.md', 'In eigenem Fenster öffnen')
        own = await until(async () => browser.contexts().flatMap((context) => context.pages()).find((one) => !one.isClosed() && one.url().includes('#note-popout=')), 'the window of the note', 30_000)
        await own.locator('.cm-content').first().waitFor({ timeout: 30_000 })
      }
      await row('Zelle.md').dblclick()
    }
    const editor = () => (place === 'pane' ? page.locator('.cm-content').last() : page.locator('.cm-content').first())
    await editor().waitFor({ timeout: 30_000 })
    await sleep(800)
    await editor().click()
    await page.keyboard.press('Control+End')
    const words = []
    let foreign = null
    const type = async (count) => { for (let k = 0; k < count; k += 1) { const word = `W${words.length}x`; words.push(word); await page.keyboard.type(` ${word}`, { delay: 25 }); await sleep(60) } }
    if (then !== 'paused') await type(3)
    if (moment === 'new') { await type(6); go(archive) } else {
      go(archive)
      for (const end = Date.now() + 30_000; !fs.existsSync(sign('Zelle.md.from.held')) && !fs.existsSync(sign('Zelle.md.from.go'));) { if (Date.now() > end) throw new Error('the conversion did not reach the old file'); if (then === 'paused') await sleep(100); else await type(1) }
      if (then !== 'paused') await type(6)
      if (then === 'other') {
        // The list says that the note became this archive, and by now the archive holds another note.
        await until(() => fs.existsSync(at('Andere.fanote')), 'the other note', 5000)
        fs.writeFileSync(at(archive), fs.readFileSync(at('Andere.fanote')))
        foreign = fs.readFileSync(at(archive))
      }
      go('Zelle.md.from')
    }
    if (then === 'paused') {
      const banner = page.locator('.external-banner', { hasText: 'gelöscht' })
      await banner.first().waitFor({ timeout: 40_000 })
      ok(`${name}: the archive cannot be opened, the tab is paused`, fs.existsSync(at(archive)) && fs.existsSync(at('Zelle (2).md')) && await editor().getAttribute('contenteditable') === 'false')
      for (const file of ['Zelle (2).pdf', 'Zelle (2).famd', 'Zelle (2).md']) fs.rmSync(at(file))
      ok(`${name}: that file is gone, the tab goes on by itself`, await until(async () => !await banner.count() && await editor().getAttribute('contenteditable') === 'true', 'open again', 20_000).then(() => true, () => false))
      await editor().click()
      await page.keyboard.press('Control+End')
    }
    await type(14)
    const texts = async () => {
      const found = {}
      for (const file of fs.readdirSync(profile.vault).filter((one) => one.startsWith('Zelle') && !one.endsWith('.pdf'))) {
        const { archive: open } = file.endsWith('.fanote') ? await store.readFanoteFile(at(file)).catch(() => ({ archive: null })) : { archive: null }
        found[file] = open ? { kind: open.kind, text: open.kind === 'markdown' ? await open.readText('note.md') : '', ink: open.names.includes('note.famd') } : { kind: 'file', text: fs.readFileSync(at(file), 'utf8'), ink: false }
      }
      return found
    }
    const whole = (text) => text.replace(/\s+/gu, ' ').includes(words.join(' '))
    const holder = async () => Object.entries(await texts()).filter(([, one]) => whole(one.text)).map(([file]) => file)
    if (then === 'kill') {
      await sleep(2000)
      app.ending = true
      process.kill(-app.child.pid, 'SIGKILL')
      await sleep(1000)
      process.env.FANOTES_TEST_HOLD_NEW = ''
      process.env.FANOTES_TEST_HOLD_FROM = ''
      app = start()
      ;({ page, browser } = await connect(app, '.file-tree'))
      await sleep(6000)
      ok(`${name}: killed two seconds after the last word, all ${words.length} words are there`, (await holder()).length === 1, JSON.stringify(await texts()).slice(0, 280))
      return
    }
    const saved = await until(async () => (await holder()).length === 1, 'every word is in the note', 20_000).then(() => true, () => false)
    if (!saved && process.env.FAMD_SHOTS) await page.screenshot({ path: path.join(process.env.FAMD_SHOTS, `typing-${name.replaceAll(':', '-')}-lost.png`) })
    const found = await texts()
    const [home] = await holder()
    const pdfHome = note === 'pdf' ? 'Zelle.fanote' : 'Zelle (PDF).fanote'
    ok(`${name}: all ${words.length} words are in one file, in their order`, saved, JSON.stringify(found).slice(0, 280))
    const shown = await editor().textContent()
    ok(`${name}: and in the editor, which is open for typing`, whole(shown) && await editor().getAttribute('contenteditable') === 'true', shown.slice(-120))
    if (own) ok(`${name}: the window of the note shows them too, and holds nothing back`, await until(async () => whole(await own.locator('.cm-content').first().textContent()) && await own.locator('.note-popout-hold').count() === 0, 'the other window', 10_000).then(() => true, () => false), (await own.locator('.cm-content').first().textContent()).slice(-90))
    if (blocked && then !== 'paused') {
      ok(`${name}: it is a note of its own, and every other file is as it was`, Boolean(home) && ![archive, 'Zelle (2).md', 'Zelle.fanote'].includes(home) && found[archive]?.text === TEXT && found['Zelle (2).md']?.text === loose, JSON.stringify(found).slice(0, 280))
    }
    else if (then === 'soon') {
      const other = Object.entries(found).filter(([file, one]) => file !== home && one.text === loose)
      ok(`${name}: that is the archive the list names, and the other note is as it was in its own`, home === archive && other.length === 1 && other[0][0] !== archive, JSON.stringify(found).slice(0, 280))
    }
    else if (then === 'other') {
      ok(`${name}: it is a note of its own`, Boolean(home) && home !== archive && home !== 'Zelle.fanote', home)
      const { archive: open } = await store.readFanoteFile(at(archive))
      ok(`${name}: nothing is written into the other one`, foreign !== null && await open.readText('note.md') === '# Andere\n', await open.readText('note.md'))
    }
    else {
      ok(`${name}: that is the note's archive, and nothing else of the name is left`, home === archive && Object.keys(found).sort().join() === (note === 'pdf' ? ['Zelle (2).fanote', 'Zelle.fanote'] : note === 'beside' ? ['Zelle (PDF).fanote', 'Zelle.fanote'] : ['Zelle.fanote']).join(), Object.keys(found).join())
      ok(`${name}: the handwriting is where it belongs`, twin ? found[pdfHome]?.kind === 'pdf' && found[pdfHome].ink && !found[archive]?.ink : found[archive]?.ink === (note === 'ink'))
    }
    await type(1)
    ok(`${name}: typing goes on into it`, await until(async () => (await holder()).join() === (then === 'blocked' || then === 'same' ? (await holder()).find((file) => file.startsWith('Zelle (Konflikt')) : home), 'the next word', 15_000).then(() => true, () => false))
    if (other && !['other', 'blocked', 'soon', 'same', 'paused'].includes(then)) {
      // The second device: the same archives, all words, and none of the old files.
      const there = async () => {
        const list = [...other.files.keys()].filter((file) => file.startsWith('Zelle')).sort()
        if (list.join() !== ['Zelle (2).fanote', 'Zelle.fanote'].join()) return false
        const look = path.join(profile.temporary, 'look.fanote')
        fs.writeFileSync(look, other.files.get(archive).bytes)
        const { archive: open } = await store.readFanoteFile(look)
        return open.kind === 'markdown' && whole(await open.readText('note.md'))
      }
      ok(`${name}: the second device has every word in the same archive and no old file`, await until(async () => { await kick(); await sleep(700); await other.tablet.syncNow('manual'); return there() }, 'the second device', 60_000).then(() => true, () => false), [...other.files.keys()].filter((file) => file.startsWith('Zelle')).join())
    }
  } catch (error) {
    if (process.env.FAMD_SHOTS && browser) for (const [k, one] of browser.contexts().flatMap((context) => context.pages()).entries()) await one.screenshot({ path: path.join(process.env.FAMD_SHOTS, `typing-${name.replaceAll(':', '-')}-${k}.png`) }).catch(() => undefined)
    ok(`${name}: ran to its end`, false, error?.stack ?? error)
  } finally {
    await stop(app, browser)
    other?.tablet.stop?.()
    profile.dispose()
  }
}
for (const name of cases) await run(name)
if (server) { await server.vite.close(); await server.front.stop(); await server.site.stop(); removeFolder(server.folder) }
console.log(failed() ? `typing-through-conversion: ${failed()} failed` : 'typing-through-conversion: ok')
process.exit(failed() ? 1 : 0)
