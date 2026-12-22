// A .fanote with rich content (table, nested lists, checklist, details section, ink anchor and strokes, code, math,
// links, sub/superscript) survives open, edit, pack, quit and reopen in the desktop app: the Markdown stays
// byte-identical apart from the one typed character, the ink strokes stay intact, and a visit without an edit
// rewrites nothing. Electron under Xvfb, temp profile, synthetic vault. Needs `npx vite build` first.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const store = require(path.join(root, 'electron', 'fanote-store.cjs'))
const famd = require(path.join(root, 'electron', 'famd.cjs'))
const { connect, createProfile, createReporter, describeApp, launch, openFile, quit, sleep, stop, until } = await import('./lib/desktop-flow.mjs')
const { archiveDiff } = await import('./lib/archive-diff.mjs')

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 1_000, previewRetryMs: 2_000, closeCleanAfterMs: 600_000 })
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-rich-', { experimentalFanoteFormat: true })
const text = (value) => new TextEncoder().encode(value)
const INK_ID = '75289cee-2231-40b9-aa47-57841f94db52'
const markdown = [
  '# Reich', '',
  '| Name | Wert |', '| --- | :---: |', '| `a\\|b` | **fett** |', '| ``x`y`` | [[Mathe/Algebra]] |', '',
  '1. eins', '   1. unter', '   - [ ] Aufgabe', '2. zwei', '',
  '<details open>', '<summary>Abschnitt</summary>', '', 'Körper mit *Kursiv* und ~~durch~~', '', `<!-- fanotes-ink:${INK_ID} -->`, '', '</details>', '',
  '```js', 'const a = `x`; // ä ö ü', '```', '',
  '$$\\int_0^1 x^2\\,dx = \\tfrac13$$', '', 'Inline $E=mc^2$, H<sub>2</sub>O, x<sup>2</sup>, [Link](https://example.com/a_(b)) und <u>unterstrichen</u>.', '',
  'Letzte Zeile ohne Umbruch',
].join('\n')
const strokes = [0, 1, 2].map((index) => ({ id: `s${index}`, points: [{ x: 10 + index, y: 10, p: 0.5 }, { x: 40 + index, y: 50 + index * 7, p: 0.6 }, { x: 90, y: 80, p: 0.4 }], color: '#112233', width: 2 + index, tool: 'pen' }))
const ink = { strokes, sourceWidth: 800, sourceHeight: 1000 }
const target = path.join(profile.vault, 'Kurs', 'Reich.fanote')
const { bytes } = await store.core.writeFanote({
  kind: 'famd', title: 'Reich', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
  entries: { 'note.famd': text(famd.serializeFamd(markdown, { ink, updatedAt: '2026-12-01T08:00:00.000Z' })), 'preview.pdf': store.placeholderPreviewPdf() },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.writeFileSync(target, bytes)

const readNote = async () => {
  const read = await store.readFanoteFile(target)
  const parsed = famd.parseFamd(new TextDecoder().decode(await read.archive.read('note.famd')))
  const payloadInk = typeof parsed.payload?.ink === 'string' ? JSON.parse(parsed.payload.ink) : parsed.payload?.ink
  return { markdown: parsed.markdown, strokes: payloadInk?.strokes ?? [], sha: read.sha256 }
}
const sameInk = (list) => JSON.stringify(list.map((stroke) => ({ id: stroke.id, points: stroke.points, color: stroke.color, width: stroke.width, tool: stroke.tool }))) === JSON.stringify(strokes)

let app = null
let browser = null
let page = null
const relaunch = async () => { app = launch(profile); ;({ browser, page } = await connect(app)) }
const openRich = async () => {
  await openFile(page, 'Reich', 'Kurs')
  await page.locator('.cm-content').first().waitFor({ timeout: 30_000 })
  await sleep(2_500)
}
try {
  const first = await readNote()
  ok('fixture: the archive holds the rich Markdown and 3 strokes', first.markdown === markdown && sameInk(first.strokes))

  // 1. A visit without an edit rewrites nothing.
  await relaunch()
  await openRich()
  const shownText = await page.evaluate(() => document.querySelector('.cm-content')?.innerText ?? '')
  // The statistics of a visit are saved from 3 s on. A shorter one says nothing: this check was green by luck then.
  await sleep(3_000)
  ok('the editor shows no raw ink anchor', !/fanotes-ink|<!--/u.test(shownText), shownText.slice(0, 200))
  await quit(app, page)
  await stop(app, browser)
  app = null
  const visited = await readNote()
  ok('a visit without an edit leaves the archive byte-identical', visited.sha === first.sha, await archiveDiff(bytes, fs.readFileSync(target)))

  // 2. One typed character at the end: everything else is byte-stable, the ink is intact.
  await relaunch()
  await openRich()
  await page.locator('.cm-content').first().focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('X', { delay: 20 })
  const saved = await until(async () => { const note = await readNote(); return note.markdown.endsWith('ohne UmbruchX') ? note : null }, 'edit packed', 30_000, 400).catch(() => null)
  ok('the typed character is packed into the archive', Boolean(saved), describeApp(app))
  if (saved) {
    ok('the Markdown is byte-stable apart from the typed character', saved.markdown === `${markdown}X`, JSON.stringify(saved.markdown.slice(0, 300)))
    ok('the ink strokes are intact after the edit', sameInk(saved.strokes), `${saved.strokes.length} strokes`)
    ok('the ink anchor is still there once', (saved.markdown.match(/fanotes-ink:/gu) ?? []).length === 1 && saved.markdown.includes(`<!-- fanotes-ink:${INK_ID} -->`))
  }
  await quit(app, page)
  await stop(app, browser)
  app = null

  // 3. Reopen: the same text again, nothing more written.
  const afterEdit = await readNote()
  await relaunch()
  await openRich()
  const reread = await page.evaluate(() => window.fanotes.readFile('Kurs/Reich.famd').catch(() => window.fanotes.readFile('Kurs/Reich.md')))
  ok('the app reads the Markdown back unchanged', typeof reread === 'string' && reread.includes('Letzte Zeile ohne UmbruchX') && reread.includes('``x`y``') && reread.includes('H<sub>2</sub>O'), String(reread).slice(0, 120))
  await quit(app, page)
  await stop(app, browser)
  app = null
  const final = await readNote()
  ok('the reopen leaves Markdown and ink as they were', final.markdown === afterEdit.markdown && sameInk(final.strokes))
} catch (error) {
  ok('check ran', false, error?.stack || error)
} finally {
  if (app) await stop(app, browser).catch(() => {})
  profile.dispose()
}
assert.equal(failed(), 0, `${failed()} check(s) failed`)
console.log('check-fanote-rich-roundtrip-app: ok')
