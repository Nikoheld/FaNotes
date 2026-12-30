// A PDF and a typed note of one name on two computers (docs/FANOTE_FORMAT.md 11.3 and 11.6): two real apps with one account. The
// handwriting of the PDF stays with the PDF on both, whichever of the two the note is typed in, renamed or trashed in.
//   notes      typed in, trashed and renamed here and there; a normal note with ink of its own is as ever
//   arriving   the first app loses its connection after the small files: the second has the note and the handwriting, not the PDF
//   convert    .fanote archives switched on: the automatic conversion runs while somebody types on both
// Real Electron under Xvfb, local site server; made-up account and files. TWO_APPS_PART=notes|arriving|convert.
// TWO_APPS_OTHER=<fanotes folder of another version, built>: the second app is that one. An older version still takes the handwriting
// of the PDF along when the note is trashed or renamed there; the first app keeps it and sends it back.
// Needs `vite build` (dist/), xvfb-run, openssl, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !electronBinary || !fs.existsSync(electronBinary) ? 'no Electron' : ''
if (skip) { console.log(`famd-owner-two-apps: skipped (${skip})`); process.exit(77) }
const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const { ok, failed } = createReporter()
const part = process.env.TWO_APPS_PART ?? 'notes'
const OTHER = process.env.TWO_APPS_OTHER ?? ''
const older = OTHER !== ''
if (part === 'convert') process.env.FANOTES_FANOTE_MIGRATION = '1'

const AT = '2026-11-01T08:00:00.000Z'
const INK = 3
const stroke = (y) => ({ color: '#2457d6', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.2 + k * 0.008, y, t: k * 8, pressure: 0.5 })) })
const textOf = (name) => `# ${name}\n\nDie Zelle hat einen Kern.\n`
const famdOf = (name, text, layout) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, id: `ink-${name}`, title: name, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [0.2, 0.25, 0.3].map(stroke), ...(layout ? { pdfLayout: { column: 700, top: 24, gap: 18, border: 1 } } : {}) } })
const settings = (name) => ({ syncAutomatic: true, syncDeviceName: name, experimentalFanoteFormat: part === 'convert', shapeSnapSensitivity: 0 })
const profiles = [createProfile('two-apps-a-', settings('Laptop')), createProfile('two-apps-b-', settings('Tisch'))]
const at = (side, name) => path.join(profiles[side].vault, name)
const disk = (side, name) => { try { return fs.readFileSync(at(side, name)) } catch { return null } }
const list = (side, name) => fs.readdirSync(profiles[side].vault).filter((file) => new RegExp(`^${name}(?:Neu)?(?: \\([^)]*\\))?\\.`, 'u').test(file)).sort()
const strokesIn = (data) => { try { return data ? parseFamd(data.toString('utf8')).payload?.ink?.strokes?.length ?? 0 : 0 } catch { return -1 } }
const flat = makePdf(['[0 0 595 842]'])
const planted = new Map()
const make = (name) => { for (const [kind, data] of [['md', textOf(name)], ['pdf', flat], ['famd', famdOf(name, `<!-- fanotes-ink:ink-${name} -->\n`, true)]]) { fs.writeFileSync(at(0, `${name}.${kind}`), data); planted.set(`${name}.${kind}`, Buffer.from(data)) } }
const NAMES = { notes: ['TippDort', 'TippHier', 'WegDort', 'WegHier', 'NameDort', 'NameHier'], arriving: ['Tippen', 'Weg', 'Name'], convert: ['Ruhig', 'TippHier', 'TippDort'] }[part]
NAMES.forEach(make)
const own = `${textOf('Normal')}\n<!-- fanotes-ink:ink-Normal -->\n`
if (part === 'notes') { fs.writeFileSync(at(0, 'Normal.md'), own); fs.writeFileSync(at(0, 'Normal.famd'), famdOf('Normal', own, false)) }
if (part === 'convert') fs.writeFileSync(at(0, 'Allein.md'), textOf('Allein'))
if (part === 'arriving') for (const name of NAMES) { const big = Buffer.concat([flat, Buffer.from(`\n%${'0'.repeat(9_000_000)}\n`)]); fs.writeFileSync(at(0, `${name}.pdf`), big); planted.set(`${name}.pdf`, big) }
fs.writeFileSync(at(0, 'Andere.md'), '# Andere\n')

const site = await startSite(profiles[0].temporary)
const fronts = [await startSyncFront(site, profiles[0].temporary), await startSyncFront(site, profiles[1].temporary)]
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
// Only to make the account; it has no files and does nothing afterwards.
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const [{ SyncApi }, { SyncEngine }] = [await vite.ssrLoadModule('/src/lib/sync/api.ts'), await vite.ssrLoadModule('/src/lib/sync/engine.ts')]
const [states, secrets] = [new Map(), new Map()]
const maker = new SyncEngine(new SyncApi(site.origin))
maker.attach({
  async vaultId() { return 'vault-maker' }, async scan() { return [] }, async read() { throw new Error('ENOENT') }, async write() { throw new Error('not here') }, async remove() {},
  async readState(id) { return states.get(id) ?? null }, async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
  async readSecrets(slot = 'account') { return secrets.get(slot) ?? null }, async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
}, { platform: 'linux', deviceName: () => 'Konto', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.2', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
const [user, PASSWORD] = [`apps.${Date.now().toString(36)}`, 'korrektes pferd batterie']
await maker.start()
await maker.createAccount({ username: user, password: PASSWORD })

const apps = [], browsers = [null, null], pages = [null, null]
const open = async (side) => {
  apps[side] = launch(profiles[side], fronts[side].args, side === 1 && older ? { command: [electronBinary, '-r', path.join(OTHER, 'scripts', 'electron-test-stub.cjs'), OTHER, '--remote-debugging-port=0', '--no-sandbox'] } : {})
  const { page, browser } = await connect(apps[side], '.file-tree')
  ;[pages[side], browsers[side]] = [page, browser]
  await dismissNotices(page)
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
const kick = () => Promise.all(pages.map((page) => page?.evaluate(() => { window.dispatchEvent(new Event('focus')) })))
/** Until `done` holds on both, and it stays so. */
const both = async (done, what, ms = 90_000) => {
  const reached = await until(async () => { await kick(); await sleep(800); return done() }, what, ms, 200).then(() => true, () => false)
  for (let round = 0; round < 3; round += 1) { await kick(); await sleep(1500) }
  return reached && await done()
}
const row = (side, file) => pages[side].locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`).first()
const menu = async (side, file, item) => { await row(side, file).click({ button: 'right' }); await pages[side].locator('.file-tree__context-menu button', { hasText: item }).first().click() }
const type = async (side, name, text) => {
  await row(side, `${name}.md`).or(row(side, `${name} (2).md`)).first().dblclick()
  await pages[side].locator('.note-tab.active', { hasText: name }).first().waitFor({ timeout: 20_000 })
  await sleep(900)
  await pages[side].locator('.cm-content').first().click()
  await pages[side].keyboard.press('Control+End')
  await pages[side].keyboard.type(text, { delay: 30 })
}
const trash = async (side, file) => { await menu(side, file, 'In Papierkorb'); await pages[side].locator('.confirm-dialog button', { hasText: 'Verschieben' }).click(); await until(() => !disk(side, file), `${file} is trashed`, 15_000) }
const rename = async (side, name) => {
  await menu(side, `${name}.md`, 'Umbenennen')
  await pages[side].locator('.file-tree__rename-input').fill(`${name}Neu`)
  await pages[side].locator('.file-tree__rename-input').press('Enter')
  await until(() => disk(side, `${name}Neu.md`), `${name} has its new name`, 15_000)
}
const everywhere = (test) => [0, 1].every(test)
/** The PDF's file: every byte where nothing old wrote into it, else every stroke. */
const inkStays = (name, exact) => everywhere((side) => (exact ? Boolean(disk(side, `${name}.famd`)?.equals(planted.get(`${name}.famd`))) : strokesIn(disk(side, `${name}.famd`)) === INK))
const seen = (name) => [0, 1].map((side) => `${side ? 'there' : 'here'} ${list(side, name).map((file) => (file.endsWith('.famd') ? `${file}[${strokesIn(disk(side, file))}]` : file)).join(' ')}`).join(' | ')

setTimeout(async () => { console.error('famd-owner-two-apps: timed out'); for (const side of [0, 1]) await stop(apps[side], browsers[side]).catch(() => undefined); process.exit(1) }, 800_000).unref()
try {
  if (part === 'notes') {
    await Promise.all([open(0), open(1)])
    ok('everything is on both', await both(() => [...planted].every(([name, data]) => disk(1, name)?.equals(data)) && disk(1, 'Normal.famd'), 'the first sync', 150_000))
    await type(0, 'TippHier', ' hierwort')
    await type(1, 'TippDort', ' dortwort')
    await type(1, 'Normal', ' normalwort')
    ok('the typed words are on both', await both(() => everywhere((side) => disk(side, 'TippHier.md')?.includes('hierwort') && disk(side, 'TippDort.md')?.includes('dortwort') && disk(side, 'Normal.md')?.includes('normalwort')), 'the words'))
    ok('typed here: the handwriting of the PDF keeps every byte, on both', inkStays('TippHier', true), seen('TippHier'))
    ok(`typed there: the PDF has its handwriting on both${older ? '' : ', byte for byte'}`, inkStays('TippDort', !older), seen('TippDort'))
    ok('a normal note with ink: text and ink are together on both', await both(() => everywhere((side) => strokesIn(disk(side, 'Normal.famd')) === INK && parseFamd(disk(side, 'Normal.famd').toString()).markdown.includes('normalwort')), 'the note'), seen('Normal'))
    await trash(0, 'WegHier.md')
    await rename(0, 'NameHier')
    await trash(1, 'WegDort.md')
    if (older) ok('the case is the one meant: the older version takes the handwriting along', await until(() => !disk(1, 'WegDort.famd'), 'the famd', 10_000).then(() => true, () => false))
    await rename(1, 'NameDort')
    ok('trashed and renamed: the notes are gone and renamed on both', await both(() => everywhere((side) => !disk(side, 'WegHier.md') && !disk(side, 'WegDort.md') && disk(side, 'NameHierNeu.md') && disk(side, 'NameDortNeu.md')), 'the notes'))
    for (const name of ['WegHier', 'NameHier']) ok(`${name}: the handwriting stays with the PDF on both, byte for byte`, await both(() => inkStays(name, true) && everywhere((side) => disk(side, `${name}.pdf`)), name), seen(name))
    // A delete by an older version waits up to a minute here, then the handwriting goes back.
    for (const name of ['WegDort', 'NameDort']) ok(`${name}: ${older ? 'the older version took the handwriting, here it stays and goes back' : 'the handwriting stays with the PDF on both, byte for byte'}`, await both(() => inkStays(name, true) && everywhere((side) => disk(side, `${name}.pdf`)), name, 150_000), seen(name))
  }
  if (part === 'arriving') {
    // The handwriting and the text get through, no part of a PDF does.
    fronts[0].refuseLarger(1_000_000)
    await open(0)
    await open(1)
    const small = await both(() => NAMES.every((name) => disk(1, `${name}.md`) && disk(1, `${name}.famd`)), 'the small files', 90_000)
    const missing = NAMES.filter((name) => !disk(1, `${name}.pdf`))
    ok('the notes and the handwriting are here, the PDFs are not', small && missing.length === NAMES.length, `${seen('Tippen')}; missing ${missing.join()}`)
    fronts[1].setOnline(false)
    await type(1, 'Tippen', ' dortwort')
    await until(() => disk(1, 'Tippen.md').includes('dortwort'), 'saved', 15_000)
    await trash(1, 'Weg.md')
    await rename(1, 'Name')
    await sleep(2500)
    ok('typed, trashed and renamed without the PDF and offline: the handwriting stays, byte for byte', NAMES.every((name) => disk(1, `${name}.famd`)?.equals(planted.get(`${name}.famd`))), NAMES.map(seen).join('; '))
    fronts[0].refuseLarger(0)
    fronts.forEach((front) => front.setOnline(true))
    ok('then the PDFs come: each has its handwriting on both, byte for byte', await both(() => NAMES.every((name) => inkStays(name, true) && everywhere((side) => disk(side, `${name}.pdf`)?.equals(planted.get(`${name}.pdf`)))), 'the PDFs', 240_000), NAMES.map(seen).join('; '))
    ok('and the notes are typed, gone and renamed on both', await both(() => everywhere((side) => disk(side, 'Tippen.md')?.includes('dortwort') && !disk(side, 'Weg.md') && disk(side, 'NameNeu.md')), 'the notes'), NAMES.map(seen).join('; '))
  }
  if (part === 'convert') {
    await open(0)
    await open(1)
    await until(async () => { await kick(); await sleep(300); return fs.readdirSync(profiles[1].vault).length > 4 }, 'files on the second one', 120_000)
    // The switch on the server is on, both can read archives: the conversion begins by itself, while somebody types on both.
    const words = (sign) => Array.from({ length: 16 }, (_, k) => ` ${sign}${k}x`)
    const typing = async (side, name, sign) => {
      await type(side, name, words(sign)[0])
      for (const word of words(sign).slice(1)) { await pages[side].keyboard.type(word, { delay: 25 }); await sleep(900); await kick() }
    }
    await Promise.all([typing(0, 'TippHier', 'H'), typing(1, 'TippDort', 'D'), (async () => { await sleep(1000); await kick() })()])
    const look = async (side, name) => {
      const found = { files: list(side, name), pdf: 0, note: 0, text: '' }
      for (const file of found.files.filter((one) => one.endsWith('.fanote'))) {
        const { archive } = await store.readFanoteFile(at(side, file))
        for (const inner of archive.names.filter((one) => one.endsWith('.famd'))) found[archive.kind === 'pdf' ? 'pdf' : 'note'] += strokesIn(Buffer.from(await archive.read(inner)))
        if (archive.kind === 'markdown') found.text += await archive.readText('note.md')
      }
      return found
    }
    const right = async (name, sign, mustHaveWords = true) => {
      const sides = [await look(0, name), await look(1, name)]
      return { fine: sides.every((side) => side.pdf === INK && side.note === 0 && side.files.length === 2 && side.files.every((file) => file.endsWith('.fanote')) && (!sign || !mustHaveWords || side.text.includes(words(sign).join('').trim()))), sides }
    }
    ok('both have archives only', await both(() => everywhere((side) => !fs.readdirSync(profiles[side].vault).some((file) => /\.(?:md|pdf|famd)$/u.test(file))), 'the archives', 240_000), [0, 1].map((side) => fs.readdirSync(profiles[side].vault).filter((file) => /\.(?:md|pdf|famd)$/u.test(file)).join()).join(' | '))
    for (const [name, sign, must] of [['Ruhig', ''], ['TippHier', 'H', true], ['TippDort', 'D', !older]]) {
      const reached = await both(async () => (await right(name, sign, must)).fine, name, 60_000)
      ok(`${name}: the PDF has its handwriting, the note ${sign ? 'every word typed meanwhile' : 'its text'}, on both`, reached, JSON.stringify((await right(name, sign, must)).sides).slice(0, 420))
    }
  }
} catch (error) {
  if (process.env.FAMD_SHOTS) for (const [side, page] of pages.entries()) await page?.screenshot({ path: path.join(process.env.FAMD_SHOTS, `two-apps-${part}-${side}.png`) }).catch(() => undefined)
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await Promise.all([0, 1].map((side) => apps[side] && stop(apps[side], browsers[side])))
  for (const front of fronts) await front.stop()
  await site.stop()
  await vite.close()
  profiles.forEach((profile) => profile.dispose())
}
console.log(failed() ? `famd-owner-two-apps: ${failed()} failed` : 'famd-owner-two-apps: ok')
process.exit(failed() ? 1 : 0)
