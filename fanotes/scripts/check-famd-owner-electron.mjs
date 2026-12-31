// A PDF and a note with one name (docs/FANOTE_FORMAT.md 11.3 and 11.6) in the real app: whose `X.famd` is, is decided by what
// the files hold, and everything that shows, writes, renames, moves, deletes or searches handwriting keeps to that answer.
//   1. without a window: what each of the two is given to show, what a write is allowed to change, rename, move, delete, undo,
//      history, statistics, search
//   2. with the pen: write in the PDF and in the note, the refused stroke with its sentence and button, rename, delete,
//      the conflict copy before the first stroke where nobody can say whose the file is
//   3. backups and versions of such a note, clicked through: its text comes back, the file of the handwriting keeps every byte
//   4. the PDF and its ink arrive while a stroke or inserted handwriting in the note is not saved yet: it says so, and the button saves it
//      the same for a stroke drawn before a slow page was read, and for a dot whose board closes at once
//   5. a PDF with pasted pictures and nothing drawn: every change by the note or the PDF keeps the file as a copy first
// Real Electron under Xvfb, temp profile, made-up files. Needs `vite build` (dist/), xvfb-run, playwright-core.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'
import { readFamdOwnerCases } from './lib/famd-owner-cases.mjs'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`famd-owner-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { parseFamd, serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const cases = readFamdOwnerCases(root)
const { ok, failed } = createReporter()
const profile = createProfile('famd-owner-', { experimentalFanoteFormat: false, shapeSnapSensitivity: 0, experimentalHandwritingToText: true, experimentalHandwritingToTextSeenVersion: createRequire(import.meta.url)('../package.json').version })
const inVault = (name) => path.join(profile.vault, name)
const AT = '2026-11-01T08:00:00.000Z'
const OLD = 3
const strokes = (name) => Array.from({ length: OLD }, (_, n) => ({
  id: `old-${name}-${n}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 30 }, (_, k) => ({ x: 0.1 + k * 0.01, y: 0.6 + n * 0.04 + Math.sin(k / 3) * 0.004, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
}))
const pdf = await plainPdf()
const textOf = (name) => `# ${name}\n\nEigener Text von ${name}.\n`
/** `whose`: what the `.famd` looks like. 'pdf' was drawn on the PDF, 'note' repeats the text of the note, 'unclear' says nothing. */
const make = (name, whose) => {
  fs.writeFileSync(inVault(`${name}.md`), textOf(name))
  fs.writeFileSync(inVault(`${name}.pdf`), pdf)
  const ink = { schemaVersion: 1, id: `ink-${name.toLowerCase()}`, title: name, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1270, createdAt: AT, updatedAt: AT, strokes: strokes(name), searchTranscript: `zauberwort${name.toLowerCase()}`, ...(whose === 'pdf' ? { pdfLayout: cases.payload.pdfLayout } : {}) }
  const box = { id: `box-${name}`, page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: `Feld von ${name}`, updatedAt: 5 }
  fs.writeFileSync(inVault(`${name}.famd`), serializeFamd(whose === 'note' ? textOf(name) : '', { ...emptyFamdPayload(), updatedAt: AT, ink, textFields: [box], ...(whose === 'pdf' ? { pdfFrame: 2 } : {}) }))
}
// Without a window: one name per question, so no answer is made by the step before.
for (const kind of ['zeigen', 'schreiben', 'umbenennen', 'verschieben', 'loeschen']) for (const whose of ['pdf', 'note', 'unclear']) make(`${kind}-${whose}`, whose)
// Read, but damaged: the text in front still is the note's, the payload is cut off. Or written by a later version (`v3`, a header
// no version knows yet). `kaputt` and `v3`: a PDF is here, else none.
const CLOSED = ['kaputt', 'allein', 'v3', 'v3allein']
const withPdf = (kind) => !kind.endsWith('allein')
for (const kind of CLOSED) for (const what of ['schreiben', 'umbenennen', 'verschieben', 'loeschen', 'doppelt']) {
  const name = `${kind}-${what}`
  make(name, 'note')
  const whole = fs.readFileSync(inVault(`${name}.famd`))
  fs.writeFileSync(inVault(`${name}.famd`), kind.startsWith('v3') ? whole.toString().replace(/fanotes-famd:v\d/u, 'fanotes-famd:v3') : whole.subarray(0, -60))
  if (!withPdf(kind)) fs.rmSync(inVault(`${name}.pdf`))
}
// With the pen.
make('Papier', 'pdf')
make('Heft', 'note')
make('Weg', 'note')
make('Offen', 'unclear')
make('Belegt', 'note')
fs.writeFileSync(inVault('Bilder.pdf'), pdf)
const RESTORED = { VerlaufPdf: 'pdf', VerlaufOffen: 'unclear' }
for (const [name, whose] of Object.entries(RESTORED)) make(name, whose)
for (const whose of ['pdf', 'note', 'unclear']) make(`sichern-${whose}`, whose)
const LATE = Object.fromEntries(['Spaet', 'Druck', 'Punkt', 'Langsam'].map((name) => { make(name, 'pdf'); return [name, Object.fromEntries(['pdf', 'famd'].map((kind) => { const file = inVault(`${name}.${kind}`); const data = fs.readFileSync(file); fs.rmSync(file); return [kind, data] }))] }))
// Their PDF is here, and the ink is the note's until that of the PDF comes. In `Punkt` a double tap calculates, so a dot waits a moment for the second tap.
for (const name of ['Punkt', 'Langsam']) make(name, 'note')
fs.writeFileSync(inVault('Vorn.md'), textOf('Vorn'))
{
  const { markdown, payload } = parseFamd(fs.readFileSync(inVault('Punkt.famd'), 'utf8'))
  fs.writeFileSync(inVault('Punkt.famd'), serializeFamd(markdown, { ...payload, ink: { ...payload.ink, mathSolverEnabled: true } }))
}
fs.mkdirSync(inVault('Ordner'))
// A `.famd` that cannot be read now, with and without a PDF of the name.
for (const name of ['Zu', 'ZuAllein']) { make(name, 'note'); fs.chmodSync(inVault(`${name}.famd`), 0o000) }
fs.rmSync(inVault('ZuAllein.pdf'))

const bytes = (name) => (fs.existsSync(inVault(name)) ? fs.readFileSync(inVault(name)) : null)
const hash = (data) => (data ? createHash('sha256').update(data).digest('hex') : 'no file')
const famdOf = (name) => { const data = bytes(name); return data ? parseFamd(data.toString('utf8')) : null }
const ids = (name) => (famdOf(name)?.payload?.ink?.strokes ?? []).map((stroke) => stroke.id ?? '')
const old = (name, of) => ids(name).filter((id) => id.startsWith(`old-${of}-`)).length
const drawn = (name) => ids(name).filter((id) => !id.startsWith('old-')).length
const copies = (name) => fs.readdirSync(profile.vault).filter((file) => file.startsWith(`${name} (Konflikt`))
const originals = Object.fromEntries(fs.readdirSync(profile.vault).filter((name) => name.endsWith('.famd')).filter((name) => !name.startsWith('Zu')).map((name) => [name, fs.readFileSync(inVault(name))]))
const untouched = (name, at = name) => hash(bytes(at)) === hash(originals[name])

// In this file: what a note keeps beside its text, its ink too, is read at once and reaches the window when the file is gone (electron-test-stub.cjs).
process.env.FANOTES_TEST_INK_WRITES = '1'
const holdReads = (hold) => (hold ? fs.writeFileSync(path.join(profile.configHome, 'ink-writes.json'), '{"companion":true,"of":"Langsam"}') : fs.rmSync(path.join(profile.configHome, 'ink-writes.json'), { force: true }))
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  /** Calls the app's own interface; `{ error }` when it refuses. */
  const call = (name, ...args) => page.evaluate(async ([method, list]) => { try { return { value: await window.fanotes[method](...list) } } catch (error) { return { error: String(error?.message ?? error) } } }, [name, args])
  const strokesShown = async (note) => { const { value } = await call('readFamdInk', note); return value ? JSON.parse(value.drawingJson).strokes?.length ?? 0 : 0 }

  // ---- 1. without a window -------------------------------------------------------------------------------------------
  const FAMD_OF = { pdf: { note: 0, pdf: OLD }, note: { note: OLD, pdf: 0 }, unclear: { note: OLD, pdf: 0 } }
  for (const whose of ['pdf', 'note', 'unclear']) {
    const name = `zeigen-${whose}`
    const shown = { note: await strokesShown(`${name}.md`), pdf: await strokesShown(`${name}.pdf`) }
    ok(`show, ${whose}: the ink is shown with the one it belongs to`, JSON.stringify(shown) === JSON.stringify(FAMD_OF[whose]), JSON.stringify(shown))
    const boxes = {}
    for (const [side, extension] of [['note', 'md'], ['pdf', 'pdf']]) boxes[side] = ((await call('readNoteCompanion', `${name}.${extension}`)).value?.textFields ?? []).length
    ok(`show, ${whose}: the text boxes too`, boxes.note === (whose === 'pdf' ? 0 : 1) && boxes.pdf === (whose === 'pdf' ? 1 : 0), JSON.stringify(boxes))
    const hits = ((await call('search', `zauberwort${name}`)).value ?? []).map((hit) => hit.relativePath).filter((hit) => /\.(?:md|pdf)$/u.test(hit))
    ok(`search, ${whose}: the reading is found in the one it belongs to`, hits.length > 0 && hits.every((hit) => hit === `${name}.${whose === 'pdf' ? 'pdf' : 'md'}`), hits.join())
    ok(`history, ${whose}: looking changes nothing`, !(await call('listNoteHistory', `${name}.famd`)).error && untouched(`${name}.famd`))
  }
  for (const file of ['Zu.md', 'Zu.pdf', 'ZuAllein.md']) ok(`${file} beside handwriting nobody can read: an error, not "none"`, Boolean((await call('readNoteCompanion', file, true)).error))
  const typed = await call('writeFile', 'Zu.md', `${textOf('Zu')}\nMehr.\n`)
  ok('and its text can be saved', !typed.error && bytes('Zu.md').toString().includes('Mehr.'), typed.error)
  for (const [operation, ...args] of [['renameEntry', 'Zu.md', 'Zu-neu.md'], ['trashEntry', 'Zu.md']]) ok(`${operation} waits`, Boolean((await call(operation, ...args)).error) && Boolean(bytes('Zu.md')))
  for (const whose of ['pdf', 'note', 'unclear']) {
    const name = `schreiben-${whose}`
    const box = { id: 'new-box', page: 1, x: 0.2, y: 0.3, width: 0.3, fontSize: 16, text: 'Neu', updatedAt: 9 }
    const [blocked, may] = whose === 'pdf' ? ['md', 'pdf'] : ['pdf', 'md']
    const refused = await call('writeNoteTextFields', `${name}.${blocked}`, [box])
    ok(`write, ${whose}: a box is not put into the file of the other one`, Boolean(refused.error) && untouched(`${name}.famd`), refused.error)
    const saved = await call('writeFile', `${name}.md`, `${textOf(name)}\nMehr.\n`)
    ok(`write, ${whose}: the text is saved`, !saved.error && bytes(`${name}.md`).toString().includes('Mehr.'), saved.error)
    ok(`write, ${whose}: the text goes into the .famd only when it is the note's`, (famdOf(`${name}.famd`).markdown.includes('Mehr.')) === (whose === 'note') && old(`${name}.famd`, name) === OLD, famdOf(`${name}.famd`).markdown.slice(0, 80))
    if (whose !== 'note') ok(`write, ${whose}: a text save leaves every byte of the .famd`, untouched(`${name}.famd`))
    const own = await call('writeNoteTextFields', `${name}.${may}`, [box])
    ok(`write, ${whose}: its own side may write`, !own.error && old(`${name}.famd`, name) === OLD, own.error)
    const kept = copies(name)
    ok(`write, ${whose}: a copy is kept first only where nobody can say`, whose === 'unclear' ? kept.length === 1 && hash(bytes(kept[0])) === hash(originals[`${name}.famd`]) : kept.length === 0, kept.join())
  }
  for (const [operation, target, run] of [
    ['umbenennen', (name) => `${name}-neu`, (file, name) => call('renameEntry', file, `${name}-neu${path.extname(file)}`)],
    ['verschieben', (name) => `Ordner/${name}`, (file) => call('moveEntry', file, 'Ordner')],
    ['loeschen', () => null, (file) => call('trashEntry', file)],
  ]) {
    for (const whose of ['pdf', 'note', 'unclear']) {
      const name = `${operation}-${whose}`
      const done = await run(`${name}.pdf`, name)
      const there = target(name)
      ok(`${operation}, ${whose}: the PDF is gone from its place`, !done.error && !bytes(`${name}.pdf`), done.error)
      if (whose === 'pdf') ok(`${operation}, ${whose}: its ink goes along`, !bytes(`${name}.famd`) && (there === null || old(`${there}.famd`, name) === OLD))
      else ok(`${operation}, ${whose}: the ink stays with the note`, untouched(`${name}.famd`) && (there === null || !bytes(`${there}.famd`)), `${hash(bytes(`${name}.famd`)).slice(0, 8)}`)
      ok(`${operation}, ${whose}: the note is as before`, bytes(`${name}.md`)?.toString() === textOf(name))
      if (whose === 'unclear' && operation !== 'loeschen') ok(`${operation}, ${whose}: a copy was kept first`, copies(name).length === 1 && hash(bytes(copies(name)[0])) === hash(originals[`${name}.famd`]), copies(name).join())
      if (operation === 'loeschen' && typeof done.value === 'string' && done.value) {
        const back = await call('restoreTrashed', done.value)
        ok(`undo, ${whose}: everything is back as it was`, !back.error && Boolean(bytes(`${name}.pdf`)) && untouched(`${name}.famd`), back.error)
      } else if (operation === 'loeschen') ok(`undo, ${whose}: is offered`, false, JSON.stringify(done))
    }
  }

  // A backup is text: it is kept, also where the handwriting of the name is (or may be) the PDF's, and that file is not touched.
  for (const whose of ['pdf', 'note', 'unclear']) {
    const name = `sichern-${whose}`
    const backup = (id) => ({ id, notePath: `${name}.md`, createdAt: AT, content: `${textOf(name)}${id}\n` })
    const first = await call('writeNoteBackups', `${name}.md`, [backup('nb-1')], [])
    const both = await call('writeNoteBackups', `${name}.md`, [backup('nb-1'), backup('nb-2')], [backup('nb-1')])
    const read = async (file) => ((await call('readNoteBackups', file)).value ?? []).map((item) => item.id).join()
    ok(`backup, ${whose}: kept and read again`, !first.error && !both.error && await read(`${name}.md`) === 'nb-1,nb-2' && (await call('readNoteBackupSummary', `${name}.md`)).value?.entries?.length === 2, first.error ?? both.error ?? JSON.stringify((await call('readNoteBackupSummary', `${name}.md`)).value))
    ok(`backup, ${whose}: the PDF shows none of them`, await read(`${name}.pdf`) === '')
    ok(`backup, ${whose}: in the .famd only when it is the note's`, whose === 'note' ? famdOf(`${name}.famd`).payload.noteBackups.length === 2 : untouched(`${name}.famd`) && copies(name).length === 0, copies(name).join())
    const renamed = await call('renameEntry', `${name}.md`, `${name}-neu.md`)
    ok(`backup, ${whose}: they go along with a rename`, !renamed.error && await read(`${name}-neu.md`) === 'nb-1,nb-2' && await read(`${name}.md`) === '', renamed.error)
  }

  // Read, but damaged: it goes along byte for byte, and nobody writes into it.
  for (const kind of CLOSED) {
    const kept = (name) => (withPdf(kind) ? copies(name).length === 1 && hash(bytes(copies(name)[0])) === hash(originals[`${name}.famd`]) : copies(name).length === 0)
    const text = `${kind}-schreiben`
    const saved = await call('writeFile', `${text}.md`, `${textOf(text)}\nMehr.\n`)
    ok(`damaged, ${kind}: the text is saved, the .famd stays`, !saved.error && bytes(`${text}.md`).toString().includes('Mehr.') && untouched(`${text}.famd`), saved.error)
    const boxed = await call('writeNoteTextFields', `${text}.md`, [{ id: 'new-box', page: 1, x: 0.2, y: 0.3, width: 0.3, fontSize: 16, text: 'Neu', updatedAt: 9 }])
    ok(`damaged, ${kind}: nobody writes into it`, Boolean(boxed.error) && untouched(`${text}.famd`), boxed.error)
    const renamed = `${kind}-umbenennen`
    const rename = await call('renameEntry', `${renamed}.md`, `${renamed}-neu.md`)
    ok(`damaged, ${kind}: renamed with its note`, !rename.error && !bytes(`${renamed}.famd`) && untouched(`${renamed}.famd`, `${renamed}-neu.famd`) && kept(renamed), rename.error)
    const moved = `${kind}-verschieben`
    const move = await call('moveEntry', `${moved}.md`, 'Ordner')
    ok(`damaged, ${kind}: moved with its note`, !move.error && !bytes(`${moved}.famd`) && untouched(`${moved}.famd`, `Ordner/${moved}.famd`) && kept(moved), move.error)
    const gone = `${kind}-loeschen`
    const trash = await call('trashEntry', `${gone}.md`)
    ok(`damaged, ${kind}: deleted with its note`, !trash.error && !bytes(`${gone}.famd`) && !bytes(`${gone}.md`) && kept(gone), trash.error)
    const back = await call('restoreTrashed', trash.value)
    ok(`damaged, ${kind}: and back with it`, !back.error && untouched(`${gone}.famd`) && bytes(`${gone}.md`)?.toString() === textOf(gone), back.error)
  }

  // ---- 2. with the pen -----------------------------------------------------------------------------------------------
  const cdp = await page.context().newCDPSession(page)
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  const row = (file) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`).first()
  const shot = async (name) => { if (process.env.INK_SHOTS) await page.screenshot({ path: path.join(process.env.INK_SHOTS, `famd-owner-${name}.png`) }) }
  let lane = 0
  const open = async (file) => {
    await row(file).waitFor({ timeout: 20_000 })
    // One click: the list moves when the first of two opens the file.
    await row(file).click()
    await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent?.includes(title), path.basename(file).replace(/\.[^.]+$/u, ''), { timeout: 20_000 })
    await sleep(1500)
    if (file.endsWith('.pdf')) await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page="1"] canvas')].some((canvas) => canvas.width > 0), null, { timeout: 30_000 })
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('.lw-drawing-board.is-input-active').first().waitFor({ timeout: 20_000 })
    const write = page.locator('button[data-ink-tool="write"]').first()
    if (await write.count()) await write.click()
    await sleep(1500)
  }
  const stroke = async () => {
    // Of the note on the screen: the canvas of a PDF reaches under the list of files.
    const box = await page.locator('.unified-note-view').first().boundingBox()
    const x = box.x + 160 + (lane % 4) * 120
    const y = 330 + Math.floor(lane / 4) * 30
    lane += 1
    await pen('mousePressed', x, y)
    for (let i = 1; i <= 10; i += 1) { await pen('mouseMoved', x + i * 8, y + (i % 2 ? 8 : 0)); await sleep(12) }
    await pen('mouseReleased', x + 80, y)
  }
  const toasts = () => page.evaluate(() => [...document.querySelectorAll('[class*="toast"]')].map((node) => node.textContent).join(' | '))
  /** One stroke that must reach `file`. */
  const writes = async (what, file) => {
    const before = drawn(file)
    await stroke()
    const there = await until(() => drawn(file) === before + 1, what, 20_000).then(() => true, () => false)
    if (!there) await shot(what.replace(/\W+/gu, '-'))
    ok(what, there, `${before} -> ${drawn(file)}; ${(await toasts()).slice(0, 160)}`)
  }
  /** One stroke that must not begin: a sentence instead, and not one byte of `file` changes. */
  const refuses = async (what, file, sentence) => {
    const before = hash(bytes(file))
    await stroke()
    const said = await until(async () => (await toasts()).includes(sentence), what, 6000).then(() => true, () => false)
    const width = await page.evaluate(() => document.querySelector('.toast.is-why > span')?.getBoundingClientRect().width ?? 0)
    ok(`${what}: once, and in lines one can read`, width > 220 && await page.locator('.toast.is-why').count() === 1, `${Math.round(width)} px`)
    await sleep(3000)
    ok(`${what}: says why`, said, (await toasts()).slice(0, 200))
    ok(`${what}: nothing is written`, hash(bytes(file)) === before, `${drawn(file)} new strokes`)
    await shot(what.replace(/\W+/gu, '-'))
  }
  const BUTTON = 'Dem PDF einen eigenen Namen geben'

  // The handwriting is the PDF's.
  await open('Papier.pdf')
  await writes('PDF with its own ink: a stroke is saved with it', 'Papier.famd')
  ok('PDF with its own ink: what was there is still there', old('Papier.famd', 'Papier') === OLD, old('Papier.famd', 'Papier'))
  await open('Papier.md')
  await refuses('the note beside it', 'Papier.famd', 'die Handschrift unter diesem Namen gehört zu ihm')
  await row('Papier.pdf').click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
  await page.locator('.file-tree__rename-input').fill('Blatt')
  await page.locator('.file-tree__rename-input').press('Enter')
  await until(() => bytes('Blatt.pdf'), 'the PDF is renamed').catch(() => {})
  await sleep(1500)
  ok('the PDF renamed: its ink goes along, the note keeps its text', old('Blatt.famd', 'Papier') === OLD && drawn('Blatt.famd') === 1 && bytes('Papier.md')?.toString().includes('Eigener Text von Papier.'), fs.readdirSync(profile.vault).filter((name) => /^(?:Papier|Blatt)/u.test(name)).join())
  await open('Papier.md')
  await stroke()
  await until(() => drawn('Papier.famd') === 1, 'own ink', 20_000).catch(() => {})
  ok('the note may write now, into a file of its own', drawn('Papier.famd') === 1 && old('Papier.famd', 'Papier') === 0 && drawn('Blatt.famd') === 1, `${drawn('Papier.famd')} in the note, ${drawn('Blatt.famd')} on the PDF`)

  // The handwriting is the note's.
  await open('Heft.md')
  await writes('note with its own ink: a stroke is saved with it', 'Heft.famd')
  await open('Heft.pdf')
  await refuses('the PDF beside it', 'Heft.famd', 'Darum lässt sich auf diesem PDF nicht schreiben')
  const button = page.locator('button', { hasText: BUTTON }).first()
  if (await button.count()) await button.click()
  await until(() => bytes('Heft (PDF).pdf'), 'own name', 8000).catch(() => {})
  await sleep(1500)
  ok('the button gives the PDF its own name, and the ink stays with the note', Boolean(bytes('Heft (PDF).pdf')) && !bytes('Heft.pdf') && old('Heft.famd', 'Heft') === OLD && drawn('Heft.famd') === 1 && old('Heft (PDF).famd', 'Heft') === 0, fs.readdirSync(profile.vault).filter((name) => /^Heft/u.test(name)).join())
  if (bytes('Heft (PDF).pdf')) {
    await open('Heft (PDF).pdf')
    await writes('the PDF takes the pen under its own name', 'Heft (PDF).famd')
    ok('the note has none of it', drawn('Heft.famd') === 1 && old('Heft.famd', 'Heft') === OLD, drawn('Heft.famd'))
  } else ok('the PDF takes the pen under its own name', false, 'it has none')

  // The PDF is deleted beside a note with ink.
  await row('Weg.pdf').click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).first().click()
  const confirm = page.locator('[role="alertdialog"] button, [role="dialog"] button').filter({ hasText: /Papierkorb|Löschen|Verschieben/u }).first()
  if (await confirm.waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.click()
  await until(() => !bytes('Weg.pdf'), 'the PDF is deleted').catch(() => {})
  await sleep(1500)
  ok('the PDF deleted: the ink of the note is still there, byte for byte', !bytes('Weg.pdf') && untouched('Weg.famd'), hash(bytes('Weg.famd')).slice(0, 8))
  ok('and the note shows it', await strokesShown('Weg.md') === OLD)

  // Duplicated in the window: the damaged file goes into the copy byte for byte; beside one of a later version nothing is made, with a sentence.
  for (const kind of CLOSED) {
    const name = `${kind}-doppelt`
    await row(`${name}.md`).click()
    await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent?.includes(title), name, { timeout: 20_000 })
    await sleep(1000)
    const before = new Set(fs.readdirSync(profile.vault))
    await page.keyboard.press('Alt+Shift+D')
    const made = () => fs.readdirSync(profile.vault).filter((file) => !before.has(file) && file.endsWith('.famd') && !file.includes('(Konflikt'))
    const later = kind.startsWith('v3')
    const said = later && await until(async () => (await toasts()).includes('neueren Version der App. Darum wird die Notiz nicht dupliziert'), 'the sentence', 15_000).then(() => true, () => false)
    if (!later) await until(() => made().length === 1, 'the duplicate', 15_000).catch(() => {})
    await sleep(1500)
    if (later) ok(`later version, ${kind}: not duplicated, says why, every byte is left alone`, said && fs.readdirSync(profile.vault).every((file) => before.has(file)) && untouched(`${name}.famd`) && copies(name).length === 0, `${made().join()}; ${(await toasts()).slice(0, 160)}`)
    else ok(`damaged, ${kind}: duplicated byte for byte`, made().length === 1 && untouched(`${name}.famd`, made()[0]) && untouched(`${name}.famd`) && copies(name).length === 0, `${made().join()}; ${copies(name).join()}; ${(await toasts()).slice(0, 160)}`)
  }

  // Nobody can say.
  await open('Offen.pdf')
  await refuses('a PDF beside unclear ink', 'Offen.famd', 'Das PDF hat vielleicht Handschrift, die hier nicht angezeigt wird')
  await open('Offen.md')
  await writes('the note beside unclear ink goes on writing', 'Offen.famd')
  await writes('and again', 'Offen.famd')
  const kept = copies('Offen')
  ok('what was there before is kept once, byte for byte', kept.length === 1 && hash(bytes(kept[0])) === hash(originals['Offen.famd']), kept.join())
  ok('no stroke is lost', old('Offen.famd', 'Offen') === OLD && drawn('Offen.famd') === 2, `${old('Offen.famd', 'Offen')}+${drawn('Offen.famd')}`)

  // ---- 3. backup and version, clicked through ------------------------------------------------------------------------
  for (const [name, whose] of Object.entries(RESTORED)) {
    await row(`${name}.md`).click()
    await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent?.includes(title), name, { timeout: 20_000 })
    await sleep(1000)
    if (await page.locator('.lw-drawing-board.is-input-active').count()) await page.keyboard.press('Escape')
    const browse = async () => {
      await page.keyboard.press('Control+Shift+P')
      await page.locator('.command-palette input').first().fill('Versionsverlauf')
      await page.locator('.command-palette .palette-results button', { hasText: 'Versionsverlauf' }).first().click()
      await page.locator('.backup-browser').first().waitFor({ timeout: 10_000 })
      await sleep(800)
    }
    const bring = async (pill, text) => {
      await page.locator('.bb-chip', { hasText: pill === 'Backup' ? 'Backups' : 'Automatisch' }).click()
      for (const entry of await page.locator('.bb-entry').all()) {
        await entry.click()
        if (await page.waitForFunction((wanted) => document.querySelector('.bb-text')?.textContent?.trim() === wanted, text.trim(), { timeout: 3000 }).then(() => true, () => false)) break
      }
      if (whose === 'pdf') ok(`${name}: the ${pill} says nothing of handwriting it cannot bring back`, await page.locator('.bb-ink').count() === 0)
      await page.locator('.bb-actions button', { hasText: 'Wiederherstellen' }).click()
      await page.locator('.backup-inline-confirm button', { hasText: 'Ja, wiederherstellen' }).click()
      const back = await until(() => bytes(`${name}.md`).toString().trim() === text.trim(), 'the text is back', 15_000).then(() => true, () => false)
      await shot(`restore-${name}-${pill}`)
      // Unclear: the note shows the ink as its own, so a version may bring it back; what the file held is kept first (looked at below).
      ok(`${name}: the text of the ${pill} is back, ${whose === 'pdf' ? 'the handwriting keeps every byte' : 'every stroke is there'}`, back && (whose === 'pdf' ? untouched(`${name}.famd`) : old(`${name}.famd`, name) === OLD), `${bytes(`${name}.md`).toString().slice(-60)} | ${await page.locator('.backup-notice.is-error').allTextContents()}`)
      await page.keyboard.press('Escape')
      await page.locator('.backup-browser').first().waitFor({ state: 'detached', timeout: 10_000 })
    }
    const write = async (text) => {
      await page.locator('.cm-content').first().click()
      await page.keyboard.press('Control+End')
      await page.keyboard.insertText(text)
      await until(() => bytes(`${name}.md`).toString().includes(text), `${text} is saved`, 15_000)
    }
    await browse()
    await page.locator('.backup-browser button', { hasText: 'Jetzt sichern' }).click()
    await shot(`backup-${name}`)
    // The window opens on the versions; the new backup stands under its own button.
    await page.locator('.bb-chip', { hasText: 'Backups' }).click()
    await page.locator('.bb-entry').first().waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await write('Erster Zusatz.')
    const second = bytes(`${name}.md`).toString()
    await call('keepNoteHistoryPoint', `${name}.md`)
    await write('Zweiter Zusatz.')
    await browse()
    await bring('Backup', textOf(name))
    await browse()
    await bring('Version', second)
    ok(`${name}: ${whose === 'pdf' ? 'no copy of the handwriting was needed' : 'where the file changed, one copy has what was there'}`, copies(name).length === (untouched(`${name}.famd`) ? 0 : 1) && copies(name).every((copy) => untouched(`${name}.famd`, copy)), copies(name).join())
    ok(`${name}: ${whose === 'pdf' ? 'the PDF' : 'the note'} still shows all of it`, await strokesShown(`${name}.${whose === 'pdf' ? 'pdf' : 'md'}`) === OLD)
  }

  // ---- 4. the PDF arrives before the page is saved ----------------------------------------------------------------------
  const unsaved = 'Was du zuletzt geschrieben hast, ist noch nicht gespeichert'
  for (const [name, what] of [['Spaet', 'a stroke'], ['Druck', 'handwriting made of typed text']]) {
    await open(`${name}.md`)
    if (name === 'Spaet') await stroke()
    else {
      await page.locator('button[title^="Getippten Text"]').first().evaluate((button) => button.click())
      await page.locator('.lw-tth-dialog [data-tth-control="text"]').fill('Hallo Welt')
      await page.waitForFunction(() => document.querySelector('.lw-tth-insert')?.disabled === false, null, { timeout: 20_000 })
      await page.locator('.lw-tth-insert').click()
      await page.locator('.lw-tth-dialog').waitFor({ state: 'detached', timeout: 10_000 })
    }
    for (const kind of ['pdf', 'famd']) fs.writeFileSync(inVault(`${name}.${kind}`), LATE[name][kind])
    ok(`the PDF arrives before ${what} is saved: it says that it is not saved yet, and why`, await until(async () => { const said = await toasts(); return said.includes(unsaved) && said.includes('gehört zu ihm') }, 'the sentence', 15_000).then(() => true, () => false), (await toasts()).slice(0, 300))
    await shot(`unsaved-${name}`)
    await sleep(6000)
    ok(`${what}: and once, not at every new try; the ink of the PDF keeps every byte`, await page.locator('.toast', { hasText: unsaved }).count() === 1 && hash(bytes(`${name}.famd`)) === hash(LATE[name].famd), `${await page.locator('.toast', { hasText: unsaved }).count()} times`)
    await page.locator('.toast', { hasText: unsaved }).locator('button', { hasText: BUTTON }).click()
    await until(() => bytes(`${name} (PDF).pdf`), 'own name', 8000).catch(() => {})
    ok(`${what}: the button gives the PDF its own name with its ink, and what was written is saved with the note`, await until(() => drawn(`${name}.famd`) >= 1 && old(`${name}.famd`, name) === 0, 'the ink', 30_000).then(() => true, () => false) && hash(bytes(`${name} (PDF).famd`)) === hash(LATE[name].famd), `${fs.readdirSync(profile.vault).filter((file) => file.startsWith(name)).join()}; ${drawn(`${name}.famd`)} strokes`)
  }

  // Ink nobody but the user can have made, that reaches the page on another way than a finished stroke: it is refused like any other,
  // never dropped as "nothing changed here".
  const arrives = (name) => { for (const kind of ['pdf', 'famd']) fs.writeFileSync(inVault(`${name}.${kind}`), LATE[name][kind]) }
  /** `sentence`: how it is said. Closing the app asks, and once the PDF has another name the ink is saved. */
  const staysUnsaved = async (name, what, sentence) => {
    const said = await until(() => page.locator('.toast', { hasText: sentence }).filter({ hasText: `„${name}“` }).count(), 'the sentence', 15_000).then(() => true, () => false)
    ok(`${what}: it says that it is not saved yet`, said, (await toasts()).slice(0, 300))
    await shot(`unsaved-${name}`)
    ok(`${what}: the ink of the PDF keeps every byte`, hash(bytes(`${name}.famd`)) === hash(LATE[name].famd))
    // Dropped without a word: the app would close here, and the rest of this check with it.
    if (said) await page.evaluate(() => { void window.fanotes.requestClose() })
    const question = page.locator('.dialog-frame:has(#fanotes-unsaved-title), [aria-labelledby="fanotes-unsaved-title"]').first()
    const asked = await question.waitFor({ timeout: said ? 30_000 : 1 }).then(() => question.innerText(), () => '')
    ok(`${what}: closing the app asks and names the note`, asked.includes(name), asked.replace(/\s+/gu, ' ').slice(0, 200))
    if (asked) await question.getByRole('button', { name: 'Abbrechen', exact: true }).last().click()
    const renamed = await call('renameEntry', `${name}.pdf`, `${name} (PDF).pdf`)
    ok(`${what}: saved with the note once the name is free, beside the ink the note had`, await until(() => drawn(`${name}.famd`) === 1 && old(`${name}.famd`, name) === OLD, 'the ink', 40_000).then(() => true, () => false) && hash(bytes(`${name} (PDF).famd`)) === hash(LATE[name].famd), `${renamed.error ?? ''} ${fs.readdirSync(profile.vault).filter((file) => file.startsWith(name)).join()}; ${drawn(`${name}.famd`)} strokes`)
  }
  // The second pane is left while a dot waits for its second tap: its board closes at once.
  await row('Vorn.md').click()
  await page.waitForFunction(() => document.querySelector('.note-tab.active')?.textContent?.includes('Vorn'), null, { timeout: 20_000 })
  await row('Punkt.md').click({ modifiers: ['Shift'] })
  await page.locator('.split-pane .cm-content').first().click()
  if (!await page.locator('.split-pane .lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('.split-pane .lw-drawing-board.is-input-active').first().waitFor({ timeout: 20_000 })
  await sleep(1500)
  {
    const box = await page.locator('.split-pane').first().boundingBox()
    const front = await page.locator('.note-tab.active .note-tab-main').first().boundingBox()
    arrives('Punkt')
    // The pen asks whose the name is, and has begun before the answer.
    await pen('mousePressed', box.x + 200, box.y + 300)
    await sleep(120)
    await pen('mouseReleased', box.x + 200, box.y + 300)
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: front.x + 20, y: front.y + front.height / 2, button: 'left', clickCount: 1 })
  }
  await staysUnsaved('Punkt', 'a dot in the second pane, which is left at once', 'ist noch nicht gespeichert')
  // Drawn while the page of the note is still not read after ten seconds.
  holdReads(true)
  await row('Langsam.md').click()
  await page.waitForFunction(() => document.querySelector('.note-tab.active')?.textContent?.includes('Langsam'), null, { timeout: 20_000 })
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('.lw-draw-notice', { hasText: 'wird noch geladen' }).first().waitFor({ timeout: 15_000 })
  await stroke()
  await sleep(300)
  arrives('Langsam')
  await sleep(1200)
  await page.evaluate(() => { window.__beautifyTest = true })
  holdReads(false)
  await staysUnsaved('Langsam', 'drawn before the page was read', unsaved)
  ok('drawn before the page was read: it is on the page the whole time', await page.evaluate(() => window.__beautifyStrokes?.().length) === OLD + 1)

  // ---- 5. a PDF with pasted pictures and nothing drawn -------------------------------------------------------------------
  const paste = async (file) => {
    await row(file).click()
    await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent?.includes(title), file.replace(/\.pdf$/u, ''), { timeout: 20_000 })
    await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page="1"] canvas')].some((canvas) => canvas.width > 0), null, { timeout: 30_000 })
    await sleep(1500)
    await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 240, height: 160 })
      const draw = canvas.getContext('2d'); draw.fillStyle = '#c1121f'; draw.fillRect(0, 0, 240, 160)
      const data = new DataTransfer()
      data.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))], 'image.png', { type: 'image/png' }))
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
  }
  const PICTURE = /<!--\s*fanotes-worksheet:[\w-]+\s*-->/u
  await paste('Bilder.pdf')
  await until(() => PICTURE.test(bytes('Bilder.famd')?.toString() ?? ''), 'the picture is stored', 20_000)
  await sleep(1000)
  const pictures = bytes('Bilder.famd')
  ok('the case is the one meant: the picture is a line in front of the payload, and nothing is drawn', !famdOf('Bilder.famd').payload?.ink && !(famdOf('Bilder.famd').payload?.textFields ?? []).length, pictures.toString().slice(0, 200))
  for (const what of ['schreiben', 'umbenennen', 'verschieben', 'loeschen', 'pdfname', 'malen']) {
    fs.writeFileSync(inVault(`Bild-${what}.pdf`), pdf)
    fs.writeFileSync(inVault(`Bild-${what}.famd`), pictures)
    fs.writeFileSync(inVault(`Bild-${what}.md`), textOf(`Bild-${what}`))
  }
  for (const [what, act] of [
    ['schreiben', async (name) => {
      const typedOnly = await call('writeFile', `${name}.md`, `${textOf(name)}\nMehr.\n`)
      ok('pictures only: typing in the note leaves every byte of the PDF\'s file', !typedOnly.error && bytes(`${name}.famd`).equals(pictures) && !copies(name).length, typedOnly.error)
      return call('writeNoteTextFields', `${name}.md`, [{ id: 'new-box', page: 1, x: 0.2, y: 0.3, width: 0.3, fontSize: 16, text: 'Neu', updatedAt: 9 }])
    }],
    ['umbenennen', (name) => call('renameEntry', `${name}.md`, `${name}-neu.md`)],
    ['verschieben', (name) => call('moveEntry', `${name}.md`, 'Ordner')],
    ['loeschen', (name) => call('trashEntry', `${name}.md`)],
    ['pdfname', (name) => call('renameEntry', `${name}.pdf`, `${name}-neu.pdf`)],
    ['malen', async (name) => { await open(`${name}.md`); await stroke(); await until(() => drawn(`${name}.famd`) === 1, 'the stroke', 20_000); return {} }],
  ]) {
    const name = `Bild-${what}`
    const done = await act(name)
    const kept = copies(name)
    ok(`pictures only, ${what}: the file is kept as a copy first, byte for byte`, !done.error && kept.length === 1 && bytes(kept[0]).equals(pictures), `${done.error ?? ''} ${kept.join()}`)
  }
  // The other way round: the name's file is the note's, so the PDF cannot take a picture. It says so, and shows none.
  await paste('Belegt.pdf')
  ok('a picture on a PDF whose name a note has: it says why', await until(async () => (await toasts()).includes('Darum lässt sich auf diesem PDF nicht schreiben'), 'the sentence', 8000).then(() => true, () => false), (await toasts()).slice(0, 300))
  await shot('picture-refused')
  ok('and none stands on the page; the note\'s file keeps every byte', await page.locator('.worksheet-page').count() === 0 && untouched('Belegt.famd'), String(await page.locator('.worksheet-page').count()))

  const before = Object.fromEntries(['Papier.famd', 'Blatt.famd', 'Heft.famd', 'Weg.famd', 'Offen.famd'].map((name) => [name, ids(name).join()]))
  await quit(app, page)
  ok('closing the app changes no ink', Object.entries(before).every(([name, list]) => ids(name).join() === list))
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `famd-owner-electron: ${failed()} failed` : 'famd-owner-electron: ok')
process.exit(failed() ? 1 : 0)
