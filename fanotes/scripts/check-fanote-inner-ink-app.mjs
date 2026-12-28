// A `.fanote` whose handwriting is only in the copy it took along (`assets/<id>.json`): its own page is empty or missing.
// A file passed on alone comes without the vault's drawing library, so nothing else shows the strokes. The real app opens such
// a note, types or draws in it, and closes. The strokes are shown and go into the note's own page with the next save; the copy
// in the archive stays as it is, always. With a record in the vault as well the one with all strokes of the other counts, else
// the newer one, and nothing of the other is lost. A page that was emptied on purpose stays empty, a note somebody drew in
// already is not touched, and a record that cannot be read makes the page read-only.
// Electron under Xvfb, temp profile, made-up notes. Needs `npx vite build` first.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { build } from 'esbuild'
import { connect, createProfile, createReporter, dismissNotices, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { writeArchive } from './lib/note-insert-host.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 800, previewIdleMs: 600_000 })
const { ok, failed, count } = createReporter()

const AT = '2026-12-01T10:00:00.000Z'
const OWN = '#c0392b'
const LATER = '2026-12-02T10:00:00.000Z'
const line = (n, color = OWN) => ({ color, baseWidth: 6, points: Array.from({ length: 12 }, (_, step) => ({ x: 0.15 + step / 20, y: 0.2 + n / 20, t: n * 1000 + step * 8 + 1, pressure: 0.5 })) })
const sheet = (strokes, updatedAt = AT, more = {}) => ({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt, strokes, ...more })
const THREE = [line(0), line(1), line(2)]
const OLD = JSON.stringify(sheet(THREE))
const DAMAGED = '{"schemaVersion":1,"strokes":[{"poi'

const profile = createProfile('inner-ink-', { diagnosticsNoticeSeen: true, experimentalFanoteFormat: true })
const at = (...names) => path.join(profile.vault, ...names)
const library = (name) => at('.fanotes', 'assets', `${name}-ink.json`)
fs.mkdirSync(at('.fanotes', 'assets'), { recursive: true })
fs.writeFileSync(at('Start.md'), '# Start\n')
/**
 * `page`: the ink of the archive's own page (undefined: no page); `inner`, `vault`: the two records; `shows`: how many of the
 * red strokes the board has; `act`: what the person does; `loose`: a plain .md without an archive.
 */
const EMPTY = sheet([])
const cases = [
  { name: 'LeerStrich', page: EMPTY, inner: OLD, act: 'draw', shows: 3 }, { name: 'LeerText', page: EMPTY, inner: OLD, act: 'type', shows: 3 },
  { name: 'OhneStrich', inner: OLD, act: 'draw', shows: 3 }, { name: 'OhneText', inner: OLD, act: 'type', shows: 3 },
  { name: 'NurSehen', page: EMPTY, inner: OLD, act: 'look', shows: 3 },
  { name: 'BeideGleich', page: EMPTY, inner: OLD, vault: OLD, act: 'draw', shows: 3 },
  { name: 'VaultMehr', inner: OLD, vault: JSON.stringify(sheet([...THREE, line(3)])), act: 'draw', shows: 4 },
  { name: 'InnenMehr', inner: JSON.stringify(sheet([...THREE, line(3)])), vault: JSON.stringify(sheet(THREE, LATER)), act: 'draw', shows: 4 },
  { name: 'InnenNeuer', inner: JSON.stringify(sheet([line(0), line(1)], LATER)), vault: JSON.stringify(sheet([line(0), line(4), line(5)])), act: 'draw', shows: 2, history: 3 },
  { name: 'VaultNeuer', inner: OLD, vault: JSON.stringify(sheet([line(0), line(4)], LATER)), act: 'draw', shows: 2 },
  { name: 'Geleert', page: sheet([], AT, { inkHistory: { undo: [{ strokes: THREE }], redo: [] } }), inner: OLD, act: 'type', shows: 0 },
  { name: 'SchonGezeichnet', page: sheet([line(6, '#111827')]), inner: OLD, act: 'draw', shows: 0 },
  { name: 'InnenKaputt', page: EMPTY, inner: DAMAGED, act: 'draw', shows: 0, locked: true },
  { name: 'VaultKaputt', inner: OLD, vault: DAMAGED, act: 'draw', shows: 0, locked: true },
  { name: 'TeilenKaputt', inner: DAMAGED, vault: JSON.stringify(EMPTY), act: 'draw', shows: 0, locked: true },
  { name: 'LoseKaputt', loose: true, vault: DAMAGED, act: 'draw', shows: 0, locked: true },
]
const bodyOf = (name) => `# ${name}\n\nText\n\n<!-- fanotes-ink:${name}-ink -->\n`
for (const { name, page, inner, vault, loose } of cases) {
  if (loose) fs.writeFileSync(at(`${name}.md`), bodyOf(name))
  else await writeArchive(at(`${name}.fanote`), 'markdown', {
    'note.md': Buffer.from(bodyOf(name)), [`assets/${name}-ink.json`]: Buffer.from(inner),
    ...(page ? { 'note.famd': Buffer.from(serializeFamd(bodyOf(name), { ...emptyFamdPayload(AT), ink: page }, 'v1')) } : {}),
  })
  if (vault) fs.writeFileSync(library(name), vault)
}
const before = new Map(cases.map(({ name, loose }) => [name, fs.readFileSync(at(`${name}.${loose ? 'md' : 'fanote'}`)).toString('base64')]))
const own = (strokes) => strokes?.filter(({ color }) => color === OWN).length ?? null
/** What the note has now: `page`: red strokes and all of its own page (null: no page), `inner`: the copy in the archive. */
const inside = async ({ name, loose }) => {
  const entries = loose ? new Map() : await (await store.readFanoteFile(at(`${name}.fanote`))).archive.readAll()
  if (loose) for (const [entry, file] of [['note.md', `${name}.md`], ['note.famd', `${name}.famd`]]) if (fs.existsSync(at(file))) entries.set(entry, fs.readFileSync(at(file)))
  const text = (entry) => (entries.has(entry) ? Buffer.from(entries.get(entry)).toString('utf8') : null)
  const strokes = text('note.famd') === null ? null : parseFamd(text('note.famd')).payload?.ink?.strokes ?? []
  return { page: own(strokes) ?? 0, all: strokes?.length ?? 0, inner: text(`assets/${name}-ink.json`), text: text('note.md') }
}
/** The most red strokes a history entry of the note has. */
const inHistory = (name) => {
  let most = 0
  const root = at('.fanotes', 'history')
  for (const file of fs.existsSync(root) ? vaultFiles(root, { hidden: true }) : []) {
    if (!file.endsWith('.famd')) continue
    const parsed = parseFamd(fs.readFileSync(path.join(root, file), 'utf8'))
    if (parsed.markdown.includes(`${name}-ink`)) most = Math.max(most, own(parsed.payload?.ink?.strokes) ?? 0)
  }
  return most
}

const sharing = (await build({
  stdin: { contents: "import * as share from './src/lib/sync/share'\nwindow.__share = share\n", resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'error', define: { 'import.meta.env': '{}' },
})).outputFiles[0].text
const app = launch(profile)
let browser = null
try {
  let page
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
  /** How many red lines are on the sheet, counted down one column of pixels through all of them. */
  const red = () => page.evaluate(() => {
    let most = 0
    for (const canvas of document.querySelectorAll('.lw-drawing-board canvas')) {
      if (!canvas.width || !canvas.height) continue
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      for (let x = 0; x < canvas.width; x += 20) {
        let lines = 0
        let on = false
        for (let y = 0; y < canvas.height; y += 1) {
          const index = (y * canvas.width + x) * 4
          const here = data[index + 3] > 100 && data[index] > 150 && data[index + 1] < 90
          if (here && !on) lines += 1
          on = here
        }
        most = Math.max(most, lines)
      }
    }
    return most
  })
  const shown = {}
  for (const { name, act, shows } of cases) {
    await openFile(page, name)
    await page.locator('.cm-content', { hasText: name }).first().waitFor({ timeout: 30_000 })
    if (shows) await until(async () => (await red()) === shows, 'the strokes', 6_000, 200).catch(() => {})
    else await sleep(1_200)
    shown[name] = await red()
    if (process.env.FANOTES_SHOTS) await page.screenshot({ path: path.join(process.env.FANOTES_SHOTS, `${name}.png`) })
    if (act === 'type') {
      await page.locator('.cm-content').first().click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(' Mehr', { delay: 12 })
    } else if (act === 'draw') {
      await page.locator('button[aria-label="Stift"]').first().click()
      await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
      await sleep(400)
      const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
      await page.mouse.move(box.x + 150, box.y + 620)
      await page.mouse.down()
      for (let step = 1; step <= 20; step += 1) await page.mouse.move(box.x + 150 + step * 9, box.y + 620 + Math.sin(step / 2) * 12)
      await page.mouse.up()
      await sleep(400)
      if (process.env.FANOTES_SHOTS) await page.screenshot({ path: path.join(process.env.FANOTES_SHOTS, `${name}-2.png`) })
      await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click().catch(() => {})
    }
    await sleep(1_800)
  }
  // What a share of these notes would send (share.ts): the strokes, or an error; never a note without its handwriting.
  await page.evaluate(sharing)
  const shared = await page.evaluate((notes) => Promise.all(notes.map(([path, text]) => window.__share.readWholeCompanion(path, text).then((whole) => {
    const ink = whole?.ink
    return ink ? JSON.parse(ink.drawingJson).strokes.length : 'none'
  }, () => 'stopped'))), cases.map(({ name }) => [`${name}.md`, bodyOf(name)]))
  await quit(app, page)
  for (const [index, item] of cases.entries()) {
    const { name, page: ownPage, inner, vault, act, shows, locked, history, loose } = item
    const have = await inside(item)
    const record = fs.existsSync(library(name)) ? fs.readFileSync(library(name), 'utf8') : null
    const detail = `shown ${shown[name]}, page ${have.page} of ${have.all}, vault ${record === null ? 'none' : record === vault ? 'as it was' : own(JSON.parse(record).strokes)}`
    ok(`${name}: ${shows} strokes on the screen`, shown[name] === shows, detail)
    if (!loose) ok(`${name}: the copy in the archive is as it was`, have.inner === inner, String(have.inner).slice(0, 80))
    if (act === 'type') ok(`${name}: the text is there`, have.text.includes('Mehr'), have.text)
    if (act === 'look') ok(`${name}: reading writes nothing`, fs.readFileSync(at(`${name}.fanote`)).toString('base64') === before.get(name) && record === null, detail)
    if (locked) ok(`${name}: nothing was written over it`, have.all === 0 && record === (vault ?? null), detail)
    else if (act === 'draw') {
      ok(`${name}: the page has them and the new one`, have.page === shows && have.all === shows + (ownPage?.strokes.length ?? 0) + 1, detail)
      ok(`${name}: so has the record in the vault`, own(JSON.parse(record ?? '{}').strokes) === shows, detail)
    } else ok(`${name}: the page is as it was`, have.all === 0, detail)
    if (locked) ok(`${name}: a share stops`, shared[index] === 'stopped', shared[index])
    else if (shows) ok(`${name}: a share has the strokes`, shared[index] >= shows, shared[index])
    if (history) ok(`${name}: the strokes of the other record are in the history`, inHistory(name) === history, inHistory(name))
  }
} catch (error) {
  ok('ran to its end', false, error.stack)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`ink inside an archive: ${count() - failed()}/${count()} passed`)
process.exit(failed() || !count() ? 1 : 0)
