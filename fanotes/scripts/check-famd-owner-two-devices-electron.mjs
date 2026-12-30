// Typing, deleting, renaming and moving a typed note `X.md` beside an inked `X.pdf`, with sync on: the handwriting of the PDF
// (`X.famd`) stays with the PDF on both devices (docs/FANOTE_FORMAT.md 11.3 and 11.6). Up to 2026.12.2-beta.8 one word in the
// note wrote its text into that file, and trashing the note took the handwriting along, also without a word typed.
//   typing      one word, also with the PDF in the second pane: `X.famd` keeps every byte here and on the other device
//   operations  trash, rename and move of the note, after typing and without: the ink is with the PDF here and there; undo
//   undo        trash and move of the note taken back, also of a file nobody can tell the owner of
//   archives    the conversion gives the ink to the PDF, also after a word typed in the note; what beta.8 wrote wrongly is left
//               as it is; the note's archive trashed: the PDF keeps its ink
//   the PDF     trash, rename and move of the PDF take its own ink along
//   written     what beta.8 wrote wrongly (the note's text in the PDF's file): kept with the note, one copy first, on both
//   looking     opening a PDF with turned pages changes no file and makes none; the first stroke writes the frame
//   later       a file of a later version is written by nothing
//   unsent      strokes drawn on the PDF a moment ago, then the note is trashed, renamed or moved: none is missing
// Real Electron under Xvfb, local site server, a second sync client as the other device; made-up account and files.
// FAMD_PART=notes|pdfs|undo: one part (without it these three); archives: with .fanote archives switched on. FAMD_SHOTS=folder: a picture when a step fails. Needs `vite build` (dist/), xvfb-run, openssl, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`famd-owner-two-devices: skipped (${skip})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('famd-owner-two-devices: skipped (no playwright-core)'); process.exit(77) }

const { emptyFamdPayload, parseFamd, serializeFamd, stripFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const { ok, failed } = createReporter()
const part = process.env.FAMD_PART ?? ''
const NOTES = !part || part === 'notes'
const PDFS = !part || part === 'pdfs'
const UNDO = !part || part === 'undo'
const ARCHIVES = part === 'archives'
if (ARCHIVES) process.env.FANOTES_FANOTE_MIGRATION = '1'
const AT = '2026-11-01T08:00:00.000Z'
const stroke = (y) => ({ color: '#2457d6', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.2 + k * 0.008, y, t: k * 8, pressure: 0.5 })) })
const INK = 3
const famdOf = (id, text, layout = true, more = {}) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, id, title: id, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [0.2, 0.25, 0.3].map(stroke), ...(layout ? { pdfLayout: { column: 700, top: 24, gap: 18, border: 1 } } : {}) }, ...more })
const flat = makePdf(['[0 0 595 842]'])
const turned = Buffer.from(flat.toString('latin1').replace('/MediaBox', '/Rotate 90 /MediaBox'), 'latin1')
const profile = createProfile('famd-two-', { experimentalFanoteFormat: ARCHIVES, syncVaultEnabled: true, syncAutomatic: true, syncDeviceName: 'Laptop' })
const at = (name) => path.join(profile.vault, name)
const disk = (name) => { try { return fs.readFileSync(at(name)) } catch { return null } }
const put = (name, data) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), data) }
const words = (name) => `# ${name}\n\nDie Zelle hat einen Kern.\n`
/** Without the reading time and the times of saving: those are written on purpose. */
const content = (data) => { const { markdown, payload } = parseFamd(data.toString('utf8')); return JSON.stringify([markdown, payload && { ...payload, pageStats: null, updatedAt: null }]) }
const make = (name, famd, pdf = flat) => { put(`${name}.md`, words(name)); if (pdf) put(`${name}.pdf`, pdf); if (famd) put(`${name}.famd`, famd) }
const OPERATIONS = ['Weg', 'Name', 'Ort']
let later = ''
if (ARCHIVES) {
  for (const name of ['Archiv', 'ArchivTipp', 'ArchivWeg']) make(name, famdOf(`ink-${name}`, `<!-- fanotes-ink:ink-${name} -->\n`))
  make('ArchivAlt', famdOf('ink-ArchivAlt', words('ArchivAlt')))
} else {
for (const operation of OPERATIONS) for (const how of ['Tipp', 'Nur', 'Pdf', 'Nass']) make(`${how}${operation}`, famdOf(`ink-${how}${operation}`, `<!-- fanotes-ink:ink-${how}${operation} -->\n`))
for (const operation of ['Weg', 'Ort']) { make(`Zurueck${operation}`, famdOf(`ink-Zurueck${operation}`, `<!-- fanotes-ink:ink-Zurueck${operation} -->\n`)); make(`AltZurueck${operation}`, famdOf(`ink-AltZurueck${operation}`, words(`AltZurueck${operation}`))) }
make('Daneben', famdOf('ink-daneben', '<!-- fanotes-ink:ink-daneben -->\n'))
for (const operation of OPERATIONS) make(`Alt${operation}`, famdOf(`ink-Alt${operation}`, words(`Alt${operation}`)))
make('DrehPdf', famdOf('ink-DrehPdf', '<!-- fanotes-ink:ink-DrehPdf -->\n'), turned)
make('DrehNotiz', famdOf('ink-DrehNotiz', words('DrehNotiz'), false), turned)
put('DrehAllein.pdf', turned)
put('DrehInk.pdf', turned); put('DrehInk.famd', famdOf('ink-DrehInk', '<!-- fanotes-ink:ink-DrehInk -->\n'))
later = serializeFamd(words('Neuer'), { ...emptyFamdPayload(AT), pageStats: { createdAt: AT, modifiedAt: AT } }, 'v1').replace('fanotes-famd:v1', 'fanotes-famd:v3').replaceAll('fanotes-famd-v1', 'fanotes-famd-v3')
put('Neuer.md', words('Neuer')); put('Neuer.famd', later)
put('NeuerPdf.pdf', flat); put('NeuerPdf.famd', later)
}
put('Ordner/Da.md', '# Da\n'); put('Andere.md', '# Andere\n')
const planted = new Map(fs.readdirSync(profile.vault).filter((name) => name.endsWith('.famd')).map((name) => [name, disk(name)]))

const site = await startSite(profile.temporary)
const front = await startSyncFront(site, profile.temporary)
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const files = new Map()
const states = new Map()
const secrets = new Map()
const user = `famd.${Date.now().toString(36)}`
const PASSWORD = 'korrektes pferd batterie'
const tablet = new SyncEngine(new SyncApi(site.origin))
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
await tablet.createAccount({ username: user, password: PASSWORD })
tablet.vaultSyncChanged()
const there = (name) => (files.has(name) ? Buffer.from(files.get(name).bytes) : null)
const same = (one, other) => Boolean(one && other && one.equals(other))
const strokesIn = (data) => { try { return data ? parseFamd(data.toString('utf8')).payload?.ink?.strokes?.length ?? 0 : 0 } catch { return -1 } }
const frameIn = (data) => (data ? parseFamd(data.toString('utf8')).payload?.pdfFrame ?? null : null)

const app = launch(profile, front.args)
let browser = null
let shot = null
setTimeout(async () => { console.error('famd-owner-two-devices: timed out'); await stop(app, browser).catch(() => undefined); process.exit(1) }, 500_000).unref()
try {
  const connected = await connect(app, '.file-tree')
  browser = connected.browser
  const { page } = connected
  shot = (file) => page.screenshot({ path: file })
  await dismissNotices(page)
  const kick = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  const both = async (done, what) => {
    const reached = await until(async () => { await kick(); await sleep(700); await tablet.syncNow('manual'); return done() }, what, 60_000, 200).then(() => true, () => false)
    // And it stays so.
    await kick(); await sleep(1500); await tablet.syncNow('manual')
    return reached && done()
  }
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
  if (!ARCHIVES) ok('everything is on both devices', await both(() => [...planted.keys()].every((name) => same(there(name), disk(name))) && files.has('Andere.md'), 'first sync'), [...planted.keys()].filter((name) => !same(there(name), disk(name))).join())

  const entry = (name) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first()
  const menu = async (name, item) => { await entry(name).click({ button: 'right' }); await page.locator('.file-tree__context-menu button', { hasText: item }).first().click() }
  const open = async (name) => {
    await entry(name).dblclick()
    await page.locator('.note-tab.active', { hasText: path.basename(name).replace(/\.\w+$/u, '') }).first().waitFor({ timeout: 20_000 })
    if (name.endsWith('.pdf')) await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page="1"] canvas')].some((canvas) => canvas.width > 0), null, { timeout: 30_000 })
    await sleep(900)
  }
  const type = async (name) => {
    await open(`${name}.md`)
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('Wort')
    const saved = await until(() => disk(`${name}.md`)?.includes('Wort'), 'saved', 15_000).then(() => true, () => false)
    // The .famd was written right after the text.
    await sleep(2000)
    ok(`${name}: the word is saved, the .famd keeps every byte`, saved && same(disk(`${name}.famd`), planted.get(`${name}.famd`)), stripFamdPayload(disk(`${name}.famd`)?.toString() ?? 'gone').slice(0, 60))
  }
  const cdp = await page.context().newCDPSession(page)
  const pen = (kind, x, y) => cdp.send('Input.dispatchMouseEvent', { type: kind, x, y, button: 'left', buttons: kind === 'mouseReleased' ? 0 : 1, clickCount: kind === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.4 })
  const draw = async (name) => {
    await open(`${name}.pdf`)
    await sleep(1500)
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('.lw-drawing-board.is-input-active').first().waitFor({ timeout: 20_000 })
    await page.locator('button[data-ink-tool="write"]').first().click()
    await sleep(1000)
    const view = await page.locator('.unified-note-view').first().boundingBox()
    const [x, y] = [view.x + view.width / 2 - 60, view.y + 300]
    await pen('mousePressed', x, y)
    for (let k = 1; k <= 20; k += 1) { await pen('mouseMoved', x + k * 6, y + Math.sin(k) * 6); await sleep(12) }
    await pen('mouseReleased', x + 120, y)
  }
  const hereList = () => fs.readdirSync(profile.vault)
  const thereList = () => [...files.keys()]
  const copies = (name, list) => list.filter((file) => file.startsWith(`${name} (Konflikt`))
  const ACT = {
    Weg: async (file) => { await menu(file, 'In Papierkorb'); await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click(); return null },
    Name: async (file) => {
      const stem = file.replace(/\.\w+$/u, '')
      await menu(file, 'Umbenennen')
      await page.locator('.file-tree__rename-input').fill(`${stem}Neu`)
      await page.locator('.file-tree__rename-input').press('Enter')
      return `${stem}Neu`
    },
    Ort: async (file) => {
      await menu(file, 'Verschieben nach')
      await page.locator('.move-to-dialog__search input, input.move-to-dialog__search').first().fill('Ordner')
      await page.locator('.move-to-dialog__list [role=option]', { hasText: 'Ordner' }).first().waitFor()
      await page.keyboard.press('Enter')
      return `Ordner/${file.replace(/\.\w+$/u, '')}`
    },
  }
  const act = async (operation, file) => { const to = await ACT[operation](file); await until(() => !disk(file), `${file} is gone`, 15_000); await sleep(1000); return to }
  if (ARCHIVES) {
    // Typed at once: the file is still loose, or an archive already. Both are right as long as the ink stays with the PDF.
    await entry('ArchivTipp.md').or(entry('ArchivTipp.fanote')).first().dblclick()
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('Wort')
    await sleep(2500)
    await open('Andere.md').catch(() => undefined)
    /** The strokes in every file of the name that is a PDF's (`pdf`) and in the others. */
    const holds = async (list, get, name) => {
      const found = { pdf: 0, note: 0, files: [] }
      for (const file of list().filter((item) => new RegExp(`^${name}(?: \\((?!Konflikt)[^)]*\\))?\\.(?:fanote|famd|pdf|md)$`, 'u').test(item))) {
        found.files.push(file)
        if (!/\.(?:fanote|famd)$/u.test(file)) continue
        const copy = path.join(profile.temporary, `look.${file.endsWith('.famd') ? 'famd' : 'fanote'}`)
        fs.writeFileSync(copy, get(file))
        if (file.endsWith('.famd')) { found[list().includes(`${name}.pdf`) && !list().includes(`${name}.fanote`) && !name.endsWith('Alt') ? 'pdf' : 'note'] += strokesIn(get(file)); continue }
        const { archive } = await store.readFanoteFile(copy)
        for (const inner of archive.names) if (/\.famd$/u.test(inner)) found[archive.kind === 'pdf' ? 'pdf' : 'note'] += strokesIn(Buffer.from(await archive.read(inner)))
      }
      return found
    }
    const [listed, sent] = [() => fs.readdirSync(profile.vault), () => [...files.keys()]]
    const converted = (list) => ['Archiv', 'ArchivTipp', 'ArchivWeg'].every((name) => list().filter((file) => file === `${name}.fanote` || (file.startsWith(`${name} (`) && file.endsWith('.fanote'))).length >= 2)
    await until(async () => { await kick(); await sleep(1500); await tablet.syncNow('manual'); return converted(listed) && converted(sent) }, 'both are archives on both devices', 150_000).catch((error) => console.log(`  ${error.message}: ${listed().join()} | ${sent().join()}`))
    // The old files go from the other device in a later round.
    await both(() => ![...listed(), ...sent()].some((file) => /^Archiv(?:Tipp|Weg)?\.(?:md|pdf|famd)$/u.test(file)), 'no old file is left')
    const look = async (name) => [await holds(listed, disk, name), await holds(sent, there, name)]
    for (const name of ['Archiv', 'ArchivTipp']) {
      const [ours, theirs] = await look(name)
      ok(`${name}: the conversion gives all the ink to the PDF, on both devices`, [ours, theirs].every((side) => side.pdf === INK && side.note === 0), JSON.stringify([ours, theirs]))
    }
    const old = () => [same(disk('ArchivAlt.famd'), planted.get('ArchivAlt.famd')), same(there('ArchivAlt.famd'), planted.get('ArchivAlt.famd')), Boolean(disk('ArchivAlt.pdf') && disk('ArchivAlt.md'))]
    ok('ArchivAlt: nobody can say whose the ink is, all three files stay as they are, on both devices', old().every(Boolean), old().join())
    await menu(await entry('ArchivWeg (2).md').count() ? 'ArchivWeg (2).md' : 'ArchivWeg.md', 'In Papierkorb')
    await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
    await both(() => ![...listed(), ...sent()].some((file) => /^ArchivWeg \(2\)\.fanote$/u.test(file)), 'the note is gone')
    const [ours, theirs] = await look('ArchivWeg')
    ok('ArchivWeg: the archive of the note is trashed, the PDF keeps its ink, on both devices', [ours, theirs].every((side) => side.pdf === INK), JSON.stringify([ours, theirs]))
  }
  if (UNDO) {
    // A move does not put a note beside a PDF of its name, also not back: it gets a number, and the app says so.
    const home = (name) => (name.endsWith('Ort') ? `${name} 2` : name)
    const names = ['ZurueckWeg', 'ZurueckOrt', 'AltZurueckWeg', 'AltZurueckOrt']
    for (const name of names) {
      await act(name.slice(-3), `${name}.md`)
      await page.locator('.toast', { hasText: name.endsWith('Weg') ? 'Papierkorb' : `„${name}“` }).locator('button', { hasText: 'Rückgängig' }).last().click()
      await until(() => disk(`${home(name)}.md`), `${name}.md is back`, 15_000)
      await sleep(1000)
    }
    const back = (get, list) => names.map((name) => {
      const [own, kept] = [planted.get(`${name}.famd`), copies(name, list())]
      const unsure = name.startsWith('Alt')
      return Boolean(get(`${home(name)}.md`) && get(`${name}.pdf`)) && same(get(`${unsure ? home(name) : name}.famd`), own) && (unsure ? kept.length === 1 && same(get(kept[0]), own) : kept.length === 0 && (home(name) === name || !get(`${home(name)}.famd`)))
    })
    await both(() => [...back(disk, hereList), ...back(there, thereList)].every(Boolean), 'all is back')
    for (const [index, name] of names.entries()) ok(`${name}: taken back, every byte of the ink is where it was (nobody can say: with the note, a copy beside the PDF), on both devices`, back(disk, hereList)[index] && back(there, thereList)[index], `here ${fs.readdirSync(profile.vault).filter((file) => file.startsWith(name))}, there ${[...files.keys()].filter((file) => file.startsWith(name))}`)
  }
  if (NOTES) {
  await open('Daneben.md')
  await menu('Daneben.pdf', 'Rechts öffnen')
  await page.locator('.split-pane-head').first().waitFor()
  await sleep(1500)
  await type('Daneben')
  await page.locator('button[aria-label="Teilung schließen"]').click()
  for (const operation of OPERATIONS) { await type(`Tipp${operation}`); await type(`Alt${operation}`) }
  await type('Neuer')
  await open('Andere.md')

  const expected = []
  for (const operation of OPERATIONS) {
    for (const how of ['Tipp', 'Nur']) { await act(operation, `${how}${operation}.md`); expected.push([`${how}${operation}`, `${how}${operation}`, 'the ink stays with the PDF']) }
    const pdfTo = await act(operation, `Pdf${operation}.pdf`)
    expected.push([`Pdf${operation}`, pdfTo, 'the PDF takes its ink along'])
    const oldTo = await act(operation, `Alt${operation}.md`)
    expected.push([`Alt${operation}`, oldTo, 'nobody can say: the note takes it along, a copy stays, and the PDF has it back'])
  }
  // A renamed note is alone with the file: it is its own again, and may have its new title in it.
  const alike = (data, own) => same(data, own) || (strokesIn(data) === INK && data.includes('# Alt'))
  const right = (get, list) => expected.map(([name, to]) => {
    const own = planted.get(`${name}.famd`)
    // Nobody can say: the other device keeps the file for its PDF and sends it back, so both have it, and the note too.
    const placed = name.startsWith('Alt') ? same(get(`${name}.famd`), own) && (to === null || alike(get(`${to}.famd`), own)) : to === null ? !get(`${name}.famd`) : alike(get(`${to}.famd`), own) && (to === name || !get(`${name}.famd`))
    const kept = copies(name, list())
    return placed && (name.startsWith('Alt') ? kept.length === 1 && same(get(kept[0]), own) : kept.length === 0)
  })
  tablet.inkDeleteWaitMs = 4000
  await both(() => right(disk, hereList).every(Boolean) && right(there, thereList).every(Boolean), 'the operations are on both')
  const [here, away] = [right(disk, hereList), right(there, thereList)]
  for (const [index, [name, , what]] of expected.entries()) ok(`${name}: ${what}, on both devices`, here[index] && away[index], `here ${hereList().filter((file) => file.startsWith(name))}, there ${thereList().filter((file) => file.startsWith(name))}`)
  for (const operation of OPERATIONS) ok(`Tipp${operation}, Nur${operation}: the PDF is still there`, Boolean(disk(`Tipp${operation}.pdf`) && there(`Nur${operation}.pdf`)))

  }

  if (PDFS) {
  // Looking at a PDF with turned pages.
  for (const name of ['DrehPdf', 'DrehNotiz', 'DrehAllein', 'DrehInk']) {
    await open(`${name}.pdf`)
    await sleep(2500)
    await open('Andere.md')
    const was = planted.get(`${name}.famd`)
    ok(`${name}: looked at, no file is changed or made`, was ? content(disk(`${name}.famd`)) === content(was) : !disk(`${name}.famd`), `frame ${frameIn(disk(`${name}.famd`))}`)
  }
  for (const [name, before, frame] of [['DrehAllein', 0, 2], ['DrehInk', INK, 1]]) {
    await draw(name)
    await until(() => strokesIn(disk(`${name}.famd`)) === before + 1, 'the stroke', 20_000).catch(() => undefined)
    ok(`${name}: the first stroke is saved, with the frame it was drawn in`, strokesIn(disk(`${name}.famd`)) === before + 1 && frameIn(disk(`${name}.famd`)) === frame, `${strokesIn(disk(`${name}.famd`))} strokes, frame ${frameIn(disk(`${name}.famd`))}`)
    await open('Andere.md')
  }

  // Drawn a moment ago, and then the note of the name goes.
  const wet = []
  for (const operation of OPERATIONS) {
    const name = `Nass${operation}`
    await draw(name)
    await act(operation, `${name}.md`)
    wet.push(name)
  }
  const whole = (get) => wet.map((name) => strokesIn(get(`${name}.famd`)))
  await both(() => [...whole(disk), ...whole(there)].every((count) => count === INK + 1), 'the new strokes')
  for (const [index, name] of wet.entries()) ok(`${name}: a stroke drawn a moment before the note goes stays with the PDF, on both devices`, whole(disk)[index] === INK + 1 && whole(there)[index] === INK + 1, `here ${whole(disk)[index]}, there ${whole(there)[index]} strokes`)

  // Of a later version: every way to write into it, straight at the app.
  const call = (name, ...args) => page.evaluate(async ([method, list]) => { try { return { value: await window.fanotes[method](...list) } } catch (error) { return { error: String(error?.message ?? error) } } }, [name, args])
  const box = { id: 'box', page: 1, x: 0.2, y: 0.3, width: 0.3, fontSize: 16, text: 'Neu', updatedAt: 9 }
  for (const [note, famd] of [['Neuer.md', 'Neuer.famd'], ['NeuerPdf.pdf', 'NeuerPdf.famd']]) {
    const drawing = { schemaVersion: 1, id: 'ink-neu', title: 'Neu', paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [stroke(0.4)] }
    const writes = [
      ['writeNoteTextFields', note, [box]], ['mergeNoteTextFields', note, { upserts: [box], deletes: [], bases: [] }], ['writeNoteAnnotations', note, [], []], ['writeNoteLinks', note, [], []],
      ['setNotePaperStyle', note, 'grid'], ['resolvePdfFrame', note.replace(/\.md$/u, '.pdf'), 'page'], ['saveDrawing', { id: 'ink-neu', title: 'Neu', drawingJson: JSON.stringify(drawing), noteRelativePath: note }], ['writeFile', famd, `${words('Neuer')}Mehr.\n`],
    ]
    const passed = []
    for (const [method, ...args] of writes) { await call(method, ...args); if (!same(disk(famd), Buffer.from(later))) { passed.push(method); put(famd, later) } }
    ok(`${note}: a .famd of a later version keeps every byte`, passed.length === 0, passed.join())
  }
  }
  if (!ARCHIVES) ok('no stroke anywhere is lost', [...planted.keys()].filter((name) => /^(?:Tipp|Nur|Daneben|Dreh)/u.test(name)).every((name) => strokesIn(disk(name)) >= INK))
} catch (error) {
  if (process.env.FAMD_SHOTS && shot) await shot(path.join(process.env.FAMD_SHOTS, `famd-two-${part || 'all'}.png`)).catch(() => undefined)
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  await front.stop?.()
  await site.stop()
  await vite.close()
  profile.dispose()
}
console.log(failed() ? `famd-owner-two-devices: ${failed()} failed` : 'famd-owner-two-devices: ok')
process.exit(failed() ? 1 : 0)
