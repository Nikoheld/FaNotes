// A PDF and a note with one name, in the real app: which of them the handwriting file of that name goes along with when it is
// shared (docs/FANOTE_FORMAT.md 11.6), and that a damaged one is an error for a share, asked over the app's own interface. All cases of the rule are in
// check-share-wrong-note.mjs; here is the part of the main process: names, folders, a file nobody can read, nothing written.
// Real Electron under Xvfb, temp profile, made-up files. Needs `vite build` (dist/), xvfb-run, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, quit, root, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`share-owner-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { payload } = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'famd-owner-cases.json'), 'utf8'))
const { ok, failed } = createReporter()
const profile = createProfile('share-owner-', { experimentalFanoteFormat: false })
const inVault = (name) => path.join(profile.vault, name)
const textOf = (name) => `# ${name}\n\nEin eigener Text.\n`
/** 'pdf': drawn on the PDF; 'note': repeats the text of the note; 'unclear': says nothing. */
const make = (name, whose, pdf = true) => {
  fs.mkdirSync(path.dirname(inVault(name)), { recursive: true })
  fs.writeFileSync(inVault(`${name}.md`), textOf(name))
  if (pdf) fs.writeFileSync(inVault(`${name}.pdf`), '%PDF-1.4 made up')
  const ink = { ...payload.ink, strokes: [payload.stroke], ...(whose === 'pdf' ? { pdfLayout: payload.pdfLayout } : {}) }
  fs.writeFileSync(inVault(`${name}.famd`), serializeFamd(whose === 'note' ? textOf(name) : '', { ...emptyFamdPayload(), ink, ...(whose === 'pdf' ? { pdfFrame: 2 } : {}) }))
}
make('Papier', 'pdf')
make('Fach/Papier', 'pdf')
make('Heft', 'note')
make('Offen', 'unclear')
fs.writeFileSync(inVault('Offen.famd'), serializeFamd('Private draft', {
  ...emptyFamdPayload(), ink: { ...payload.ink, strokes: [payload.stroke] },
  textFields: [{ ...payload.textField, text: 'Geheimfeld' }],
}))
make('Allein', 'note', false)
make('Zu', 'pdf')
// The PDF is an archive already and the note is not: without a sign, the handwriting beside them waits for the PDF (11.3).
const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const converted = async (name, whose, archive) => {
  make(name, whose, false)
  const { bytes } = await store.core.writeFanote({ kind: 'pdf', title: name, created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: store.generatorFor('0.0.0'), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    entries: new Map([['document.pdf', Buffer.from('%PDF-1.4 made up')], ['preview.pdf', store.placeholderPreviewPdf()]]) })
  fs.writeFileSync(inVault(archive), bytes)
}
await converted('Schon', 'unclear', 'Schon.fanote')
await converted('Fach/Schon', 'unclear', 'Fach/Schon (PDF).fanote')
await converted('Eigen', 'note', 'Eigen.fanote')
// A picture pasted on the PDF and nothing drawn: a line in front of the payload is all there is.
await converted('SchonBild', 'unclear', 'SchonBild.fanote')
fs.writeFileSync(inVault('SchonBild.famd'), '<!-- fanotes-worksheet:bild-1 -->\n')
make('PapierBild', 'pdf')
fs.writeFileSync(inVault('PapierBild.famd'), serializeFamd('<!-- fanotes-worksheet:bild-2 -->\n', { ...emptyFamdPayload(), pdfFrame: 2 }))
fs.writeFileSync(inVault('Fremd.fanote'), 'no archive')
make('Fremd', 'unclear', false)
// What a power cut leaves of a file, of a note alone and beside a PDF.
const DAMAGE = { leer: () => Buffer.alloc(0), nullen: (bytes) => Buffer.alloc(bytes.length), gekuerzt: (bytes) => bytes.subarray(0, bytes.length - 40), ohne: (bytes) => bytes.subarray(0, bytes.lastIndexOf('<!-- fanotes-famd:')) }
for (const [kind, break_] of Object.entries(DAMAGE)) for (const pdf of [true, false]) {
  const name = `${kind}${pdf ? '-pdf' : ''}`
  make(name, 'note', pdf)
  fs.writeFileSync(inVault(`${name}.famd`), break_(fs.readFileSync(inVault(`${name}.famd`))))
}
fs.chmodSync(inVault('Zu.famd'), 0o000)
const readable = () => fs.readdirSync(profile.vault, { recursive: true }).filter((name) => /\.(?:md|pdf|famd)$/u.test(name) && name !== 'Zu.famd').sort()
const bytes = () => JSON.stringify(readable().map((name) => [name, fs.readFileSync(inVault(name), 'base64')]))
const before = bytes()

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const ask = (name) => connected.page.evaluate(async (file) => { try { return await window.fanotes.famdOwner(file) } catch (error) { return { error: String(error?.message ?? error) } } }, name)
  const is = async (name, outcome, withFamd) => {
    const info = await ask(name)
    ok(`${name}: ${withFamd ? 'its handwriting goes along' : 'the handwriting of the other file stays'}`, info?.outcome === outcome && info.withFamd === withFamd, JSON.stringify(info))
  }
  for (const name of ['Papier', 'Fach/Papier', 'PapierBild']) { await is(`${name}.md`, 'pdf', false); await is(`${name}.pdf`, 'pdf', true) }
  for (const name of ['Schon', 'Fach/Schon', 'SchonBild']) await is(`${name}.md`, 'pdf-not-here', false)
  ok('Eigen.md: beside a converted PDF, but its own', await ask('Eigen.md') === null)
  ok('Fremd.md: nobody can read the archive beside it, so nothing is sent', (await ask('Fremd.md'))?.outcome === 'unreadable', JSON.stringify(await ask('Fremd.md')))
  await is('Heft.md', 'note', true)
  await is('Heft.pdf', 'note', false)
  const open = await ask('Offen.md')
  ok('Offen.md: nobody can say, so it is not somebody else\'s', open?.outcome === 'unclear', JSON.stringify(open))
  await is('Offen.pdf', 'unclear', false)
  const visible = await connected.page.evaluate(async () => {
    const api = window.fanotes
    const pdf = await api.readNoteCompanion('Offen.pdf', true)
    return {
      text: await api.readFile('Offen.famd'), ink: Boolean(pdf?.ink || await api.readFamdInk('Offen.pdf')),
      boxes: pdf?.textFields?.length ?? 0,
      hits: (await api.search('Geheimfeld')).map((hit) => hit.relativePath),
    }
  })
  ok('the PDF readers return no text, strokes or boxes', !visible.text && !visible.ink && !visible.boxes, JSON.stringify(visible))
  ok('only the note is found by the text box', visible.hits.join() === 'Offen.md', JSON.stringify(visible.hits))
  ok('Allein.md: no question', await ask('Allein.md') === null)
  ok('Fehlt.md: no question about a file that is not there', !(await ask('Fehlt.md'))?.withFamd)
  if (process.getuid?.() !== 0) {
    const closed = await ask('Zu.md')
    ok('Zu.md: a file nobody can read is no answer', Boolean(closed?.error) || closed?.outcome === 'unreadable', JSON.stringify(closed))
  }
  const whole = (name) => connected.page.evaluate(async (file) => { try { return { ink: Boolean((await window.fanotes.readNoteCompanion(file, true))?.ink) } } catch (error) { return { error: String(error?.message ?? error) } } }, name)
  for (const kind of Object.keys(DAMAGE)) for (const name of [kind, `${kind}-pdf`]) {
    const read = await whole(`${name}.md`)
    ok(`${name}.md: damaged handwriting is an error for a share, not "none"`, Boolean(read.error), JSON.stringify(read))
  }
  ok('Heft.md: whole handwriting is read', (await whole('Heft.md')).ink === true)
  ok('Fehlt.md: no handwriting is no error', !(await whole('Fehlt.md')).error)
  ok('asking changes no file', bytes() === before, readable().join())
  await quit(app, connected.page)
} catch (error) {
  ok('the check ran to its end', false, String(error?.stack ?? error))
} finally {
  await stop(app, browser)
  fs.chmodSync(inVault('Zu.famd'), 0o600)
  profile.dispose()
}
console.log(failed() ? `share-owner-electron: ${failed()} failed` : 'share-owner-electron: ok')
process.exit(failed() ? 1 : 0)
