// The text save of a note with handwriting beside it (X.md + X.famd) writes the `.famd` too, and so does the sync. Each waits for
// the other: another device's strokes that are downloaded while a text save writes stay (they were written away when the
// download landed between the save's last look at the file and its rename). In the real app, over the calls the window makes.
//   the download held in that gap, as the cloud sync (compare and swap) and as a share writes it
//   text is on the disk at once, also while a write of the handwriting hangs
//   a folder is renamed while a text save in it is written: both come to an end
//   the same while the note is open and typed in: the window says nothing of a save that failed, and writes nothing under the old name
//   many text saves, downloads and link changes at once: all end, nothing is missing; how long a text save takes
// Run: node scripts/check-companion-lock-electron.mjs   (COMPANION_LOCK_ROUNDS=200)
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { holdNoteWrite } from './lib/hold-note-write.mjs'

const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !process.env.DISPLAY && !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`companion lock electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('companion lock electron: skipped (no playwright-core)'); process.exit(77) }

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const ROUNDS = Number(process.env.COMPANION_LOCK_ROUNDS) || 200
const AT = '2026-11-01T00:00:00.000Z'

const line = (y) => ({ color: '#202333', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 12 }, (_, k) => ({ x: 0.1 + k / 100, y: y / 10_000, t: k * 8, pressure: 0.5 })) })
const link = (name) => ({ id: `nl-${name}`, sourcePath: `${name}.md`, targetPath: 'Anfang.md', page: 1, x: 0.7, y: 0.4, style: 'text', label: 'Anfang' })
const textOf = (name) => `# ${name}\n\nText\n`
const profile = createProfile('companion-lock-', {})
const file = (name) => path.join(profile.vault, name)
fs.writeFileSync(file('Anfang.md'), '# Anfang\n\nText\n')
for (const folder of ['Alt', 'Heft', 'Mappe']) fs.mkdirSync(file(folder))
for (const name of ['Wolke', 'Freigabe', 'Haengt', 'Alt/Ordner', 'Heft/Selbst', 'Mappe/Fremd', 'Viele', 'Allein']) {
  const stem = path.basename(name)
  fs.writeFileSync(file(`${name}.md`), textOf(stem))
  fs.writeFileSync(file(`${name}.famd`), serializeFamd(textOf(stem), { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [line(1000), line(2000)] }, noteLinks: [link(name)] }))
}
const strokes = (name) => parseFamd(fs.readFileSync(file(`${name}.famd`), 'utf8')).payload.ink.strokes.map((stroke) => Math.round(stroke.points[0].y * 10_000))
const held = holdNoteWrite(profile)
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page: view } = connected
  await dismissNotices(view)
  /** Started in the window; `done` says whether it has ended, `end` waits for it (`null`: still running after `ms`). */
  const call = (run) => {
    const state = { done: false }
    state.promise = run().then((value) => ({ value }), (error) => ({ error: String(error?.message ?? error) })).then((result) => { state.done = true; return result })
    state.end = (ms) => Promise.race([state.promise, sleep(ms).then(() => null)])
    return state
  }
  const saveText = (name, text) => call(() => view.evaluate(([target, content]) => window.fanotes.writeFile(target, content), [`${name}.md`, text]))
  /** Another device's page as the sync downloads it: what the file holds and one stroke more. `swap`: only over the bytes it was made from. */
  const download = async (name, y, swap) => {
    for (;;) {
      const raw = fs.readFileSync(file(`${name}.famd`))
      const { markdown, payload } = parseFamd(raw.toString('utf8'))
      payload.ink.strokes.push(line(y))
      const expect = swap ? { sha256: createHash('sha256').update(raw).digest('hex') } : null
      try {
        return await view.evaluate(([target, text, guard]) => window.fanotes.sync.write(target, new TextEncoder().encode(text), Date.now(), undefined, ...(guard ? [guard] : [])), [`${name}.famd`, serializeFamd(markdown, payload), expect])
      } catch (error) {
        // The file changed since it was read: the sync reads it again and puts both together.
        if (!/SYNC_STALE/u.test(String(error))) throw error
      }
    }
  }

  for (const [name, swap, who] of [['Wolke', true, 'the cloud sync'], ['Freigabe', false, 'a share']]) {
    held.arm(`${name}.famd`, 'gap')
    const save = saveText(name, `${textOf(name)}\nmehr Text\n`)
    await held.reached()
    const other = call(() => download(name, 3000, swap))
    // On the disk now, it would be under the rename that is held.
    await other.end(1500)
    const early = other.done
    held.release()
    const ends = [await save.end(15_000), await other.end(15_000)]
    ok(`${who} downloads another device's stroke while a text save writes the handwriting file: the stroke stays`, ends.every((end) => end && !end.error) && strokes(name).includes(3000), `${JSON.stringify(strokes(name))}, download ${early ? 'did not wait' : 'waited'} ${JSON.stringify(ends.map((end) => end?.error ?? (end ? 'ended' : 'still running')))}`)
    ok(`${who}: and the text of that save is in the note`, fs.readFileSync(file(`${name}.md`), 'utf8').includes('mehr Text') && strokes(name).length === 3)
  }

  // A write of the handwriting hangs (a drive that does not answer). The text does not wait for it.
  held.arm('Haengt.famd', 'gap')
  const hanging = call(() => view.evaluate((mark) => window.fanotes.writeNoteLinks('Haengt.md', [{ ...mark, x: 0.5 }], [mark]), link('Haengt')))
  await held.reached()
  const typed = saveText('Haengt', `${textOf('Haengt')}\ngetippt\n`)
  const there = await until(() => fs.readFileSync(file('Haengt.md'), 'utf8').includes('getippt'), 'the text is on the disk', 5000, 20).catch(() => false)
  ok('typed text is on the disk while a write of the handwriting hangs', there && !hanging.done)
  held.release()
  const after = [await hanging.end(15_000), await typed.end(15_000)]
  ok('and both end once it goes on', after.every((end) => end && !end.error), JSON.stringify(after))

  // The rename of a folder waits for the saves in it. A save that then asked for its second file waited for the rename.
  held.arm('Ordner.md', 'gap')
  const inside = saveText('Alt/Ordner', `${textOf('Ordner')}\nvor dem Umbenennen\n`)
  await held.reached()
  const renamed = call(() => view.evaluate(() => window.fanotes.renameEntry('Alt', 'Neu')))
  await sleep(500)
  held.release()
  const [folder, saved] = [await renamed.end(15_000), await inside.end(5000)]
  const texts = ['Alt', 'Neu'].map((name) => { try { return fs.readdirSync(file(name)).filter((entry) => !entry.startsWith('.')).sort().join(' ') } catch { return null } })
  ok('a folder renamed while a text save in it is written: both come to an end, and the save has not failed', Boolean(folder && saved && !folder.error && !saved.error), JSON.stringify([folder ?? 'still running', saved ?? 'still running']))
  if (folder && saved) ok('and the note is there once, with that text and its handwriting', texts[0] === null && texts[1] === 'Ordner.famd Ordner.md' && fs.readFileSync(file('Neu/Ordner.md'), 'utf8').includes('vor dem Umbenennen') && strokes('Neu/Ordner').length === 2, JSON.stringify(texts))

  // What the window makes of it: the note is open, its save is under way, and the folder gets another name. In the window itself, and
  // over the bare call (another window: this one hears of it from the disk only).
  await view.evaluate(() => {
    window.__said = []
    new MutationObserver((changes) => { for (const change of changes) for (const node of change.addedNodes) if (node.nodeType === 1) for (const hit of [node, ...node.querySelectorAll('*')]) if (hit.matches('.toast, [role=dialog], [role=alertdialog]')) window.__said.push(hit.textContent) }).observe(document.body, { childList: true, subtree: true })
  })
  const typeAtEnd = async (words) => {
    await view.evaluate(() => {
      const editor = document.querySelector('.cm-content')
      editor.focus()
      document.getSelection().selectAllChildren(editor.lastElementChild)
      document.getSelection().collapseToEnd()
    })
    await view.keyboard.insertText(words)
  }
  for (const [who, from, name, to, rename] of [
    ['renamed in the window', 'Heft', 'Selbst', 'Heft neu', async () => {
      await view.locator('.file-tree__entry-button[data-path="Heft"]').first().click({ button: 'right' })
      await view.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
      await view.locator('.file-tree__rename-input').fill('Heft neu')
      await view.locator('.file-tree__rename-input').press('Enter')
    }],
    ['renamed by another window', 'Mappe', 'Fremd', 'Mappe neu', () => { void view.evaluate(() => window.fanotes.renameEntry('Mappe', 'Mappe neu')).catch(() => undefined) }],
  ]) {
    await openFile(view, name, from)
    await view.locator('.note-tab.active').filter({ hasText: name }).first().waitFor({ timeout: 10_000 })
    await sleep(1500)
    await view.evaluate(() => { window.__said.length = 0 })
    held.arm(`${name}.md`, 'gap')
    await typeAtEnd(' Vorher.')
    await held.reached()
    await rename()
    await sleep(500)
    await typeAtEnd(' Nachher.')
    held.release()
    const text = () => { try { return fs.readFileSync(file(`${to}/${name}.md`), 'utf8') } catch { return '' } }
    // A window that did not rename keeps what is typed after it in the tab and asks (the file it knows is gone).
    const own = from === 'Heft'
    const words = own ? 'Vorher. Nachher.' : 'Vorher.'
    const kept = await until(() => text().includes(words), 'the words at the new place', 15_000).catch(() => false)
    await sleep(2500)
    const said = await view.evaluate(() => window.__said.splice(0))
    const shown = await view.locator('.cm-content').first().innerText()
    ok(`the folder of an open note ${who} during its save: what was typed is at the new place, once, and in the window`, kept && text().split(words).length === 2 && shown.includes('Vorher. Nachher.') && strokes(`${to}/${name}`).length === 2, JSON.stringify([text(), shown]))
    ok(`${who}: nothing is written under the old name`, !fs.existsSync(file(from)), fs.existsSync(file(from)) ? fs.readdirSync(file(from)).join(' ') : '')
    ok(`${who}: and the window speaks of no save that failed`, !said.some((message) => /während des Speicherns|nicht (?:vollständig )?gespeichert|fehlgeschlagen|konnte/iu.test(message)) && (!own || !said.some((message) => /ausserhalb/iu.test(message))), said.join(' | '))
  }

  const timed = async (name, rounds) => view.evaluate(async ([target, times]) => {
    const took = []
    for (let round = 1; round <= times; round += 1) { const from = performance.now(); await window.fanotes.writeFile(target, `# T\n\nRunde ${round}\n`); took.push(performance.now() - from) }
    return took.sort((a, b) => a - b)
  }, [`${name}.md`, rounds])
  const show = (took) => `median ${took[took.length >> 1].toFixed(1)} ms, 95 % ${took[Math.floor(took.length * 0.95)].toFixed(1)} ms, longest ${took.at(-1).toFixed(1)} ms`
  const alone = await timed('Allein', 60)
  console.log(`a text save alone: ${show(alone)}`)

  const started = Date.now()
  let taken = 0
  const all = call(() => Promise.all([
    timed('Viele', ROUNDS),
    (async () => { for (let round = 1; round <= ROUNDS; round += 1) { await download('Viele', 3000 + round, true); taken = round } })(),
    view.evaluate(async ([mark, times]) => { let base = mark; for (let round = 1; round <= times; round += 1) { const next = { ...mark, x: 0.2 + round / 1000 }; await window.fanotes.writeNoteLinks('Viele.md', [next], [base]); base = next } }, [link('Viele'), ROUNDS]),
  ]))
  const end = await all.end(240_000)
  ok(`${ROUNDS} text saves, ${ROUNDS} downloads and ${ROUNDS} link changes of one note at once: all end`, Boolean(end && !end.error), end ? end.error ?? `${((Date.now() - started) / 1000).toFixed(1)} s, a text save ${show(end.value[0])}` : `still running, ${taken} downloads`)
  const now = new Set(strokes('Viele'))
  const missing = Array.from({ length: taken }, (_, round) => 3001 + round).filter((y) => !now.has(y))
  ok('and no downloaded stroke is missing, the last text is in the note', !missing.length && now.size === 2 + ROUNDS && fs.readFileSync(file('Viele.md'), 'utf8').includes(`Runde ${ROUNDS}\n`), missing.length ? `${missing.length} missing: ${missing.slice(0, 5).join(' ')}` : `${now.size} strokes`)
  await quit(app, view)
} finally { await stop(app, browser); profile.dispose() }
console.log(`companion lock electron: ${count() - failed()}/${count()} checks passed`)
process.exit(failed() ? 1 : 0)
