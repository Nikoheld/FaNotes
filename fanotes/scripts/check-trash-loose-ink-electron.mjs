// Trash of a typed note whose handwriting still sits in a loose `X.famd` beside `X.fanote` (docs/FANOTE_FORMAT.md 11.6),
// in the real app (Electron under Xvfb, temp profile, synthetic vault), with the failures of check-trash-live-electron.mjs:
//   - the trash refuses: archive and loose file stay, the note still shows its ink;
//   - the trash half-fails (the archive is gone, an error is reported): the loose file went along, undo brings both back;
//   - a clean trash and undo: both files back, the ink shows;
//   - a PDF has the same name too, and the rule of 11.3 ("Whose `X.famd` is") decides. The file is the PDF's, or nobody can say
//     whose it is: trashing the typed note leaves it there, byte for byte, and makes no copy. The typed note claims it: it goes
//     along, and undo brings both back;
//   - a kill between the moves of the two files: nothing is lost, the loose file is still a visible note with its ink.
// Needs `npx vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`trash loose ink: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('trash loose ink: skipped (no playwright-core)'); process.exit(77) }
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const { famdOwner, readFamdFacts } = await import('../electron/famdOwner.mjs')
const { ok, failed } = createReporter()
let lastStep = 'start'
const step = (text) => { lastStep = text; console.log(`STEP ${text}`) }
let app = null
let browser = null
setTimeout(async () => { console.error('trash loose ink: timed out; last step:', lastStep); if (app) await stop(app, browser).catch(() => undefined); process.exit(1) }, 360_000).unref()

const profile = createProfile('trash-loose-', { experimentalFanoteFormat: false })
const rule = path.join(profile.temporary, 'trash-rule.json')
process.env.FANOTES_TEST_TRASH = rule
const trashFiles = path.join(profile.home, '.local', 'share', 'Trash', 'files')
const inVault = (name) => path.join(profile.vault, name)
const AT = '2026-12-04T10:00:00.000Z'
const body = (name) => `# ${name}\n\nText ${name}\n\n<!-- fanotes-ink:ink-x -->\n`
const stroke = (id, y) => ({ id, tool: 'pen', color: '#111111', width: 4, points: Array.from({ length: 20 }, (_, index) => ({ x: 0.15 + index * 0.02, y: y + (index % 4) * 0.004, pressure: 0.6 })) })
const ON_PAGES = { pdfLayout: { column: 700, top: 24, gap: 18, border: 1 } }
const companion = (text, id = 'ink-x', more = {}) => famd.serializeFamd(text, { updatedAt: AT, ink: { version: 1, id, ...more, title: 'Tinte', paperStyle: 'blank', sourceWidth: 1000, sourceHeight: 1400, createdAt: AT, updatedAt: AT, strokes: [stroke('a', 0.2)] } }, 'v2')
const typed = async (title) => (await store.core.writeFanote({
  kind: 'markdown', title, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1'),
  entries: new Map([['note.md', Buffer.from(body(title))], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
for (const name of ['Lose', 'Halb', 'Fest', 'Kill']) {
  fs.writeFileSync(inVault(`${name}.fanote`), await typed(name))
  fs.writeFileSync(inVault(`${name}.famd`), companion(body(name)))
}
/** A typed note, a PDF and one loose file of their name. `owner`: what 11.3 says, asked of the rule itself so that the files stay what their case is about. */
const SHARED = [
  { name: 'Mix', owner: 'pdf', famd: companion('', 'ink-pdf', ON_PAGES), why: 'drawn on the pages, and the note has typed text (step 9)' },
  { name: 'Streit', owner: 'unclear', famd: companion(body('Streit'), 'ink-x', ON_PAGES), why: 'the note claims it, but it was drawn on the pages (step 3)' },
  { name: 'Offen', owner: 'unclear', famd: companion('', 'ink-pdf'), why: 'it says nothing of a PDF, and no note claims it (step 10)' },
  { name: 'Meins', owner: 'note', famd: companion(body('Meins')), why: 'its text and its ink line are the note\'s (step 3)' },
]
for (const { name, owner, famd: source } of SHARED) {
  fs.writeFileSync(inVault(`${name}.fanote`), await typed(name))
  fs.writeFileSync(inVault(`${name}.famd`), source)
  fs.writeFileSync(inVault(`${name}.pdf`), makePdf())
  const answer = famdOwner({ notes: [{ file: `${name}.fanote`, text: body(name) }], pdf: `${name}.pdf`, famd: readFamdFacts(source, famd) })
  ok(`the rule says of ${name}.famd: ${owner}`, answer.owner === owner, JSON.stringify(answer))
}

const yes = (promise) => promise.then(() => true, () => false)
const call = (name, ...values) => page.evaluate(([method, args]) => window.fanotes[method](...args), [name, values])
let page = null
const inkOf = async (note) => { const ink = await call('readFamdInk', note).catch(() => null); return ink ? (typeof ink.drawingJson === 'string' ? JSON.parse(ink.drawingJson) : ink).strokes.length : 0 }
const rowCount = (name) => page.locator('.file-tree__row', { hasText: name }).count()
const has = (name) => fs.existsSync(inVault(name))
const both = (stem) => has(`${stem}.fanote`) && has(`${stem}.famd`)
const neither = (stem) => !has(`${stem}.fanote`) && !has(`${stem}.famd`)

try {
  step('launch')
  app = launch(profile)
  const connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await dismissNotices(page)
  ok('the app shows the ink of a typed note from the loose file', await inkOf('Lose.md') === 1)

  step('refused')
  fs.writeFileSync(rule, JSON.stringify({ mode: 'reject', match: 'Fest.fanote' }))
  await call('trashEntry', 'Fest.md').then(() => ok('refused: the call fails', false), () => ok('refused: the call fails', true))
  ok('refused: archive and loose file stay, the row stays, the ink shows', both('Fest') && (await rowCount('Fest')) >= 1 && await inkOf('Fest.md') === 1)

  step('half-failed')
  fs.writeFileSync(rule, JSON.stringify({ mode: 'half', match: 'Halb.fanote' }))
  const halfToken = await call('trashEntry', 'Halb.md')
  ok('half-failed: the call still answers with an undo', typeof halfToken === 'string' && halfToken.length > 0)
  ok('half-failed: archive and loose file are both gone from the vault', neither('Halb'), fs.readdirSync(profile.vault).join())
  ok('half-failed: both are in the system trash', fs.existsSync(path.join(trashFiles, 'Halb.fanote')) && fs.existsSync(path.join(trashFiles, 'Halb.famd')), fs.existsSync(trashFiles) ? fs.readdirSync(trashFiles).join() : 'no trash')
  fs.writeFileSync(rule, '{}')
  await call('restoreTrashed', halfToken)
  ok('half-failed: undo brings both back and the ink shows', both('Halb') && await inkOf('Halb.md') === 1, fs.readdirSync(profile.vault).join())

  step('clean trash and undo')
  const token = await call('trashEntry', 'Lose.md')
  ok('clean: both files left the vault', neither('Lose'))
  await call('restoreTrashed', token)
  ok('clean: undo brings both back and the ink shows', both('Lose') && await inkOf('Lose.md') === 1)

  step('loose file of a PDF of the same name')
  for (const { name, owner, famd: source, why } of SHARED) {
    const label = owner === 'pdf' ? 'PDF owner' : owner === 'note' ? 'note owner' : `unclear owner (${name})`
    const inkBefore = owner === 'note' ? await inkOf(`${name}.md`) : 0
    const undo = await call('trashEntry', `${name}.md`)
    const files = () => fs.readdirSync(profile.vault).filter((file) => file.startsWith(name)).sort()
    const went = files()
    if (owner === 'note') {
      ok(`${label}: archive and loose file went, the PDF stays (${why})`, went.join() === `${name}.pdf`, went.join())
      ok(`${label}: the handwriting is in the system trash`, fs.existsSync(path.join(trashFiles, `${name}.famd`)) && fs.readFileSync(path.join(trashFiles, `${name}.famd`), 'utf8') === source)
    } else ok(`${label}: the typed note went, the loose file stays with the PDF, without a copy (${why})`, went.join() === `${name}.famd,${name}.pdf` && fs.readFileSync(inVault(`${name}.famd`), 'utf8') === source, went.join())
    await call('restoreTrashed', undo)
    ok(`${label}: undo brings the note back, the handwriting is there unchanged`, files().join() === `${name}.famd,${name}.fanote,${name}.pdf` && fs.readFileSync(inVault(`${name}.famd`), 'utf8') === source, files().join())
    if (owner === 'note') ok(`${label}: the note shows its ink, before and after`, inkBefore === 1 && await inkOf(`${name}.md`) === 1)
  }

  step('kill between the moves')
  fs.writeFileSync(rule, JSON.stringify({ mode: 'kill-after', match: 'Kill.fanote' }))
  await call('trashEntry', 'Kill.md').catch(() => undefined)
  await until(() => app.child.exitCode !== null || app.exit, 'the app is killed', 20_000).catch(() => undefined)
  fs.writeFileSync(rule, '{}')
  await stop(app, browser).catch(() => undefined)
  ok('kill: the archive went, the loose file is still there (nothing lost)', !has('Kill.fanote') && has('Kill.famd'), fs.readdirSync(profile.vault).join())
  app = launch(profile)
  const again = await connect(app)
  browser = again.browser
  page = again.page
  await dismissNotices(page)
  ok('kill: after the restart the loose file is a visible note with its ink', (await rowCount('Kill')) >= 1 && await inkOf('Kill.famd') === 1)
} catch (error) {
  ok('script ran to the end', false, error?.stack ?? error)
} finally {
  if (app) await stop(app, browser).catch(() => undefined)
  profile.dispose()
}
process.exit(failed() ? 1 : 0)
