// Trash of a typed note whose handwriting still sits in a loose `X.famd` beside `X.fanote` (docs/FANOTE_FORMAT.md 11.6),
// in the real app (Electron under Xvfb, temp profile, synthetic vault), with the failures of check-trash-live-electron.mjs:
//   - the trash refuses: archive and loose file stay, the note still shows its ink;
//   - the trash half-fails (the archive is gone, an error is reported): the loose file went along, undo brings both back;
//   - a clean trash and undo: both files back, the ink shows;
//   - the loose file belongs to a PDF of the same name: trashing the typed note leaves it with the PDF;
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
const companion = (text) => famd.serializeFamd(text, { updatedAt: AT, ink: { version: 1, id: 'ink-x', title: 'Tinte', paperStyle: 'blank', sourceWidth: 1000, sourceHeight: 1400, createdAt: AT, updatedAt: AT, strokes: [stroke('a', 0.2)] } }, 'v2')
const typed = async (title) => (await store.core.writeFanote({
  kind: 'markdown', title, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1'),
  entries: new Map([['note.md', Buffer.from(body(title))], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
for (const name of ['Lose', 'Halb', 'Fest', 'Mix', 'Kill']) {
  fs.writeFileSync(inVault(`${name}.fanote`), await typed(name))
  fs.writeFileSync(inVault(`${name}.famd`), companion(body(name)))
}
fs.writeFileSync(inVault('Mix.pdf'), makePdf())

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
  await call('trashEntry', 'Mix.md')
  ok('PDF owner: the typed note went, the loose file stays with the PDF', !has('Mix.fanote') && has('Mix.famd') && has('Mix.pdf'), fs.readdirSync(profile.vault).join())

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
