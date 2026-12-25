// Handwriting of an old note that is only in its drawing record (`.fanotes/assets/<id>.json`): what an add-on (ink.write)
// and a note shared live by link write into such a note while it is closed is added to that handwriting, never put in its
// place, and a record that cannot be read stops them. Real Electron with the app's own write paths, as md (without a .famd),
// a .famd without a page, and .fanote. Also: the first ink an add-on writes into a note that never had any. Made-up notes. Needs `vite build` (dist/), xvfb-run, playwright-core.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { build } from 'esbuild'
import { connect, createProfile, createReporter, launch, quit, root, stop } from './lib/desktop-flow.mjs'
import { writeArchive } from './lib/note-insert-host.mjs'

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok, failed, count } = createReporter()

const AT = '2026-12-01T10:00:00.000Z'
const line = (y, color) => ({ color, baseWidth: 3, points: [0, 1, 2].map((step) => ({ x: 0.1 + step / 10, y, t: step * 8, pressure: 0.5 })) })
const OWN = '#111827'
const NEW = '#c0392b'
const record = JSON.stringify({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [0.1, 0.2, 0.3].map((y) => line(y, OWN)) })
const DAMAGED = '{"schemaVersion":1,"strokes":[{"poi'

const { outputFiles } = await build({
  stdin: { contents: "import * as addon from './src/lib/addonInk'\nimport * as shared from './src/lib/collab/sharedNotePage'\nwindow.__writers = { ...addon, ...shared }\n", resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'error', define: { 'import.meta.env': '{}' },
})

for (const format of ['md', 'famd', 'fanote']) {
  const profile = createProfile(`library-ink-writers-${format}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote' })
  const at = (...names) => path.join(profile.vault, ...names)
  fs.mkdirSync(at('.fanotes', 'assets'), { recursive: true })
  fs.writeFileSync(at('Start.md'), '# Start\n')
  const names = ['addon', 'shared', 'addon-damaged', 'shared-damaged', 'addon-new']
  for (const name of names) {
    const body = `# Heft\n\nText\n${name === 'addon-new' ? '' : `\n<!-- fanotes-ink:${name} -->\n`}`
    if (name !== 'addon-new') fs.writeFileSync(at('.fanotes', 'assets', `${name}.json`), name.endsWith('damaged') ? DAMAGED : record)
    if (format === 'md') fs.writeFileSync(at(`${name}.md`), body)
    else if (format === 'famd') fs.writeFileSync(at(`${name}.famd`), serializeFamd(body, emptyFamdPayload(AT), 'v1'))
    else await writeArchive(at(`${name}.fanote`), 'markdown', { 'note.md': Buffer.from(body), 'note.famd': Buffer.from(serializeFamd(body, emptyFamdPayload(AT), 'v1')) })
  }
  const own = async (name) => {
    const text = format === 'fanote' ? Buffer.from(await (await store.readFanoteFile(at(`${name}.fanote`))).archive.read('note.famd')).toString('utf8') : fs.existsSync(at(`${name}.famd`)) ? fs.readFileSync(at(`${name}.famd`), 'utf8') : ''
    const strokes = parseFamd(text).payload?.ink?.strokes ?? []
    return `${strokes.filter(({ color }) => color === OWN).length}/${strokes.filter(({ color }) => color === NEW).length}`
  }
  const app = launch(profile)
  let browser = null
  try {
    let page
    ;({ browser, page } = await connect(app))
    await page.evaluate(outputFiles[0].text)
    const answers = await page.evaluate(async ({ names, extension, stroke }) => {
      const { inkDocumentWithStrokes, sanitizeAddonStrokes, readSharedNotePage, writeSharedNotePage } = window.__writers
      const api = window.fanotes
      // The add-on host's write path (App.tsx writeInk).
      const addon = async (path) => {
        const current = await api.readFamdInk(path)
        const drawingJson = inkDocumentWithStrokes(current?.drawingJson ?? null, sanitizeAddonStrokes([stroke]), 'append')
        await api.saveDrawing({ id: current?.id, title: current?.title || 'Handschrift', drawingJson, inkBase: current ? current.inkVersion : '', noteRelativePath: path })
      }
      // publicShareLive.ts: the page is read, a stroke of the other person comes to it, and it is written.
      const shared = async (path) => {
        const { drawing } = await readSharedNotePage(path)
        const base = drawing ?? { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), strokes: [] }
        await writeSharedNotePage(path, { drawing: { ...base, strokes: [...base.strokes, stroke] } })
      }
      const answers = {}
      for (const name of names) answers[name] = await (name.startsWith('addon') ? addon : shared)(`${name}.${extension}`).then(() => 'written', (error) => String(error.message))
      // Once more into the note that had none: the first stroke stays.
      answers.again = await addon(`addon-new.${extension}`).then(() => 'written', (error) => String(error.message))
      return answers
    }, { names, extension: format === 'famd' ? 'famd' : 'md', stroke: line(0.5, NEW) })
    await quit(app, page)
    for (const name of ['addon', 'shared']) {
      const have = await own(name)
      ok(`${format} ${name}: the old strokes and the new one are in the note`, have === '3/1', `want 3/1, have ${have}, ${answers[name]}`)
      const kept = JSON.parse(fs.readFileSync(at('.fanotes', 'assets', `${name}.json`), 'utf8')).strokes.length
      ok(`${format} ${name}: the drawing record keeps them too`, kept >= 3, kept)
      const have2 = await own(`${name}-damaged`)
      ok(`${format} ${name}: a damaged record stops it`, answers[`${name}-damaged`] !== 'written' && have2 === '0/0', `${have2}, ${answers[`${name}-damaged`]}`)
      ok(`${format} ${name}: and stays as it is`, fs.readFileSync(at('.fanotes', 'assets', `${name}-damaged.json`), 'utf8') === DAMAGED)
    }
    const first = await own('addon-new').catch((error) => error.message)
    ok(`${format} addon: the first ink of a new note, and more`, first === '0/2', `want 0/2, have ${first}, ${answers['addon-new']}, ${answers.again}`)
  } catch (error) {
    ok(`${format}: ran to its end`, false, error.stack)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}
console.log(`library ink writers: ${count() - failed()}/${count()} passed`)
process.exit(failed() || !count() ? 1 : 0)
