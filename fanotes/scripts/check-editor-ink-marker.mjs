// The hidden ink anchor (`<!-- fanotes-ink:<id> -->`) never shows up in the note text and never breaks (src/lib/inkMarkers.ts).
// Part 1: editor-state checks for every trigger (typing around the marker, Enter, Backspace/Delete, undo/redo, paste,
//         the caret inside it, list continuation, headings, repair of damaged anchors, .famd round trip) and a
//         randomized run of typing, Enter, Backspace, Delete, paste, undo and redo around markers.
// Part 2: the real editor in Chromium (scripts/word-editor-harness): the visible text never holds "fanotes-ink", also
//         in Markdown mode and after typing; and in pen mode the active-line, caret and selection highlights are gone.
// Run: node scripts/check-editor-ink-marker.mjs   (INK_FUZZ_SEED / INK_FUZZ_ROUNDS; FANOTES_SKIP_BROWSER=1; FANOTES_SHOT_DIR=...)
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { EditorSelection, EditorState } from '@codemirror/state'
import { markdown, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { history, undo, redo, insertNewlineAndIndent, deleteCharBackward, deleteCharForward } from '@codemirror/commands'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

// A stuck step fails within minutes with a message, never sits until CI cancels the job: every check and every
// cleanup step has a time limit, and a watchdog ends the whole run after printing what it was doing and what still
// keeps the process alive. A healthy run takes about 10 s; the watchdog (INK_MARKER_WATCHDOG_MS, default 150 s) fires
// before the CI step limit (3 min, .github/workflows/word-editor.yml) so its message reaches the log.
const TEST_MS = Number(process.env.INK_MARKER_TEST_MS) || 75_000
const CLOSE_MS = 20_000
const WATCHDOG_MS = Number(process.env.INK_MARKER_WATCHDOG_MS) || 150_000
let phase = 'starting the Vite server'
const aliveReport = () => process.getActiveResourcesInfo().filter((kind) => kind !== 'TTYWrap').join(', ') || 'nothing'
const watchdog = setTimeout(() => {
  console.log(`\nFAIL  watchdog: the check still runs after ${WATCHDOG_MS / 1000} s, stuck in: ${phase}`)
  console.log(`      still open: ${aliveReport()}`)
  process.exit(1)
}, WATCHDOG_MS)
watchdog.unref()
/** Resolves like `promise`, or rejects after `ms` with a message that names the step. */
const bounded = (promise, ms, label) => {
  let timer
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}: no result after ${ms / 1000} s`)), ms) })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root,
  appType: 'spa',
  logLevel: 'error',
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-inkmarker-vite-')),
  // strictPort off: vite.config.ts pins 5174 strictly, and a second copy of this check must not fail on it.
  server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { strict: false }, hmr: false },
  plugins: [noFileWatcher()],
})
await server.listen()

let failed = 0
const test = async (name, body) => {
  phase = name
  try { await bounded(Promise.resolve().then(body), TEST_MS, name); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
  phase = `after the check "${name}"`
}

const ID = '75289cee-2231-40b9-aa47-57841f94db52'
const MARK = `<!-- fanotes-ink:${ID} -->`

try {
  const im = await server.ssrLoadModule('/src/lib/inkMarkers.ts')
  const famd = await server.ssrLoadModule('/src/lib/famd.ts')

  /** A tiny editor: state plus the commands CodeMirror binds to the keys. `‸` marks the caret. */
  const make = (spec, extra = []) => {
    const caret = spec.indexOf('‸')
    const doc = spec.replace('‸', '')
    let state = EditorState.create({
      doc,
      selection: caret >= 0 ? EditorSelection.cursor(caret) : undefined,
      extensions: [history(), markdown(), im.inkMarkerExtension(), ...extra],
    })
    const target = {
      get state() { return state },
      dispatch: (...args) => { state = state.update(...args).state },
    }
    return {
      target,
      get state() { return state },
      get doc() { return state.doc.toString() },
      get head() { return state.selection.main.head },
      type(text) { target.dispatch(state.replaceSelection(text), { userEvent: 'input.type' }) },
      paste(text) { target.dispatch(state.update(state.replaceSelection(text), { userEvent: 'input.paste' })) },
      set(anchor, head = anchor) { target.dispatch({ selection: { anchor, head } }) },
      run(command) { return command(target) },
    }
  }
  const ids = (doc) => [...doc.matchAll(/fanotes-ink:([a-zA-Z0-9_-]+)/gu)].map((match) => match[1])
  /** The invariants after every step: no visible marker text, every marker whole, each link once, none lost. */
  const healthy = (editor, expectedIds = [ID], where = '') => {
    const doc = editor.doc
    assert.ok(!im.visibleNoteText(doc).includes('fanotes-'), `a marker is visible ${where}: ${JSON.stringify(doc)}`)
    assert.deepEqual(ids(doc).sort(), [...expectedIds].sort(), `links changed ${where}: ${JSON.stringify(doc)}`)
    const covered = im.inkMarkersIn(editor.state)
    assert.equal(covered.length, expectedIds.length, `markers not tracked ${where}`)
    for (const marker of covered) {
      assert.equal(doc.slice(marker.from, marker.to).startsWith('<!--'), true, `a marker range is off ${where}`)
      const head = editor.state.selection.main.head
      assert.ok(!(head > marker.from && head < marker.to), `the caret is inside a marker ${where}`)
    }
  }

  await test('typing right after the marker keeps it hidden and whole', () => {
    const e = make(`# Titel\n\n${MARK}‸\n`)
    e.type('a'); e.type('bc')
    assert.equal(e.doc, `# Titel\n\n${MARK}abc\n`)
    healthy(e)
  })
  await test('typing right before the marker', () => {
    const e = make(`‸${MARK}\nText\n`)
    e.type('x')
    assert.equal(e.doc, `x${MARK}\nText\n`)
    healthy(e)
  })
  await test('Enter at both boundaries of the marker', () => {
    const a = make(`Text\n${MARK}‸\n`)
    a.run(insertNewlineAndIndent); a.type('neu')
    assert.equal(a.doc, `Text\n${MARK}\nneu\n`)
    healthy(a)
    const b = make(`Text\n‸${MARK}\n`)
    b.run(insertNewlineAndIndent)
    assert.equal(b.doc, `Text\n\n${MARK}\n`)
    healthy(b)
  })
  await test('Backspace right behind the marker removes the character before it, not the marker', () => {
    const e = make(`ab${MARK}‸cd`)
    e.run(deleteCharBackward)
    assert.equal(e.doc, `a${MARK}cd`)
    healthy(e)
    for (let i = 0; i < 4; i += 1) e.run(deleteCharBackward)
    assert.ok(e.doc.includes(MARK))
    healthy(e)
  })
  await test('Delete right before the marker removes the character behind it, not the marker', () => {
    const e = make(`ab‸${MARK}cd`)
    e.run(deleteCharForward)
    assert.equal(e.doc, `ab${MARK}d`)
    healthy(e)
  })
  await test('Backspace on the empty line behind a marker line', () => {
    const e = make(`${MARK}\n‸\nrest`)
    e.run(deleteCharBackward)
    assert.equal(e.doc, `${MARK}\nrest`)
    e.run(deleteCharBackward)
    healthy(e)
    e.run(deleteCharBackward)
    healthy(e)
  })
  await test('undo and redo around the marker', () => {
    const e = make(`${MARK}‸\n`)
    e.type('hallo'); e.run(insertNewlineAndIndent); e.type('welt')
    const typed = e.doc
    e.run(deleteCharBackward); e.run(deleteCharBackward)
    const afterBackspace = e.doc
    while (e.run(undo)) healthy(e, [ID], 'undo')
    assert.equal(e.doc, `${MARK}\n`)
    while (e.run(redo)) healthy(e, [ID], 'redo')
    assert.equal(e.doc, afterBackspace)
    assert.notEqual(afterBackspace, typed)
    healthy(e)
  })
  await test('paste: a copied marker is not duplicated, a replaced selection keeps the link', () => {
    const e = make(`Text\n${MARK}\n‸`)
    e.paste(`Kopie\n${MARK}\n`)
    assert.equal(ids(e.doc).length, 1, e.doc)
    healthy(e)
    e.set(0, e.doc.length)
    e.paste('alles neu')
    assert.equal(e.doc, `alles neu${MARK}`)
    healthy(e)
    const other = make('‸Text')
    other.paste('<!-- fanotes-ink:neu1 -->\n')
    assert.deepEqual(ids(other.doc), ['neu1'])
    other.paste('<!-- fanotes-ink:neu1 -->')
    assert.deepEqual(ids(other.doc), ['neu1'])
    healthy(other, ['neu1'])
  })
  await test('a remembered caret inside a marker snaps to its nearer edge', () => {
    const doc = `Vor\n${MARK}\nNach`
    const from = doc.indexOf('<!--')
    const to = from + MARK.length
    assert.equal(im.snapOutOfInkMarkers(doc, from + 3), from)
    assert.equal(im.snapOutOfInkMarkers(doc, to - 3), to)
    assert.equal(im.snapOutOfInkMarkers(doc, from), from)
    assert.equal(im.snapOutOfInkMarkers(doc, to), to)
    assert.equal(im.snapOutOfInkMarkers(doc, 2), 2)
    assert.equal(im.snapOutOfInkMarkers('kein Marker <!-- Kommentar --> hier', 15), 15)
  })
  await test('a damaged piece pasted next to the marker is dropped', () => {
    const e = make(`‸${MARK}`)
    e.paste('x <!-- fanotes-ink:abc')
    healthy(e)
  })
  await test('cut or delete across a marker spares it', () => {
    const e = make(`ab${MARK}cd`)
    e.set(1, 3 + MARK.length - 2 + 2)
    e.target.dispatch({ changes: { from: e.state.selection.main.from, to: e.state.selection.main.to }, userEvent: 'delete.cut' })
    assert.equal(e.doc, `a${MARK}d`)
    healthy(e)
    const partial = make(`ab${MARK}cd`)
    partial.target.dispatch({ changes: { from: 4, to: 8 }, userEvent: 'delete.selection' })
    assert.ok(partial.doc.includes(MARK), partial.doc)
    healthy(partial)
  })
  await test('the caret never rests inside the marker; an insertion inside lands behind it', () => {
    const e = make(`a${MARK}b`)
    e.set(10)
    healthy(e)
    assert.ok([1, 1 + MARK.length].includes(e.head), `caret at ${e.head}`)
    const f = make(`a${MARK}b`)
    f.target.dispatch({ changes: { from: 10, insert: 'ZZ' }, userEvent: 'input.type' })
    assert.equal(f.doc, `a${MARK}ZZb`)
    healthy(f)
  })
  await test('list continuation and headings next to the marker', () => {
    const e = make(`- Punkt${MARK}‸`)
    e.run(insertNewlineContinueMarkup); e.type('zwei')
    assert.equal(e.doc, `- Punkt${MARK}\n- zwei`)
    healthy(e)
    const h = make(`# Kopf${MARK}‸`)
    h.run(insertNewlineContinueMarkup); h.type('Absatz')
    healthy(h)
    h.set(0); h.type('#')
    healthy(h)
  })
  await test('toolbar-style commands rewriting a line that holds the marker keep it', () => {
    const e = make(`Satz${MARK}\n`)
    e.target.dispatch({ changes: { from: 0, to: e.doc.indexOf('\n'), insert: '## Satz' } })
    assert.ok(e.doc.includes(MARK), e.doc)
    assert.equal(ids(e.doc).length, 1)
    healthy(e)
  })
  await test('text from outside (sync merge, live peer) is applied as it is, and may drop the link', () => {
    const e = make(`Alt\n${MARK}\n`)
    e.target.dispatch({ changes: { from: 0, to: e.doc.length, insert: 'Neu\n' }, annotations: im.inkMarkerBypass.of(true) })
    assert.equal(e.doc, 'Neu\n')
    assert.equal(im.inkMarkersIn(e.state).length, 0)
    const live = make(`Alt\n${MARK}\n`, [im.inkMarkerBypassFacet.of((tr) => tr.isUserEvent('remote'))])
    live.target.dispatch({ changes: { from: 0, to: 3, insert: 'Peer' }, userEvent: 'remote' })
    assert.equal(live.doc, `Peer\n${MARK}\n`)
    healthy(live)
  })

  await test('repair: damaged anchors come back as one canonical marker, ink stays linked', () => {
    const cases = [
      [`Text\n<!-- fanotes-ink:${ID}\n`, `Text\n${MARK}\n`],
      [`Text\n<!-- fanotes-ink:${ID} --\n`, `Text\n${MARK}\n`],
      [`Text\n<!-- fanotes-ink:${ID} ->\n`, `Text\n${MARK}\n`],
      [`Text\n<!-- fanotes-ink:${ID}-->\n`, `Text\n<!-- fanotes-ink:${ID}-->\n`],
      [`Text\n<!-fanotes-ink:${ID} -->\n`, `Text\n${MARK}\n`],
      [`Text\nfanotes-ink:${ID} -->\n`, `Text\n${MARK}\n`],
      [`Text\n${MARK}\n${MARK}\n`, `Text\n${MARK}\n`],
      [`Text\n${MARK}\nmehr <!-- fanotes-ink:75289cee-2231\n`, `Text\n${MARK}\nmehr \n`],
      [`Text\n${MARK}\n<!-- fanotes-ink:\n`, `Text\n${MARK}\n`],
      [`Text\n${MARK}\n<!-- fanotes-ink:${ID}\n`, `Text\n${MARK}\n`],
      [`Text ${MARK}x\n`, `Text ${MARK}x\n`],
      ['Wir sprechen über fanotes-ink: das Format.\n', 'Wir sprechen über fanotes-ink: das Format.\n'],
    ]
    for (const [input, expected] of cases) {
      const out = im.repairInkMarkers(input)
      assert.equal(out, expected, `repair of ${JSON.stringify(input)}`)
      assert.equal(im.repairInkMarkers(out), out, 'idempotent')
      if (input.includes(ID)) assert.ok(out.includes(ID), 'the link survives')
      assert.ok((out.match(/fanotes-ink:75289cee-2231-40b9/gu) ?? []).length <= 1, 'never doubled')
    }
  })
  await test('repair: the editor repairs on open, nothing else in the note changes', () => {
    const damaged = `# A\n\nText\n<!-- fanotes-ink:${ID}\nEnde\n`
    const repaired = im.repairInkMarkers(damaged)
    assert.equal(repaired, `# A\n\nText\n${MARK}\nEnde\n`)
    healthy(make(repaired))
  })
  await test('.famd round trip keeps the marker and the repair is a no-op on a healthy note', () => {
    const md = `# Skizze\n\nText\n\n${MARK}\n`
    const payload = famd.emptyFamdPayload('2026-12-07T00:00:00.000Z')
    const stored = famd.serializeFamd(md, payload)
    const parsed = famd.parseFamd(stored)
    assert.equal(parsed.markdown.trimEnd(), md.trimEnd())
    assert.equal(im.repairInkMarkers(parsed.markdown), parsed.markdown)
    assert.equal(im.visibleNoteText(parsed.markdown).includes('fanotes-ink'), false)
  })

  await test('randomized typing, Enter, Backspace, Delete, paste, undo and redo around markers', () => {
    const seed0 = Number(process.env.INK_FUZZ_SEED ?? 7)
    const rounds = Number(process.env.INK_FUZZ_ROUNDS ?? 120)
    const alphabet = ['a', 'b', ' ', '-', '#', '>', '!', '<', '*', '1', '.', '\n', 'ü']
    for (let r = 0; r < rounds; r += 1) {
      let s = (seed0 * 7919 + r * 104729) >>> 0
      const rnd = (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s % n }
      const two = rnd(3) === 0
      const expected = two ? [ID, 'zweiter-Anker_2'] : [ID]
      const lines = ['# Titel', 'Zeile eins', '- Punkt', '']
      const at = rnd(lines.length + 1)
      lines.splice(at, 0, MARK)
      if (two) lines.splice(rnd(lines.length + 1), 0, '<!-- fanotes-ink:zweiter-Anker_2 -->')
      const e = make(lines.join('\n'))
      e.set(rnd(e.doc.length + 1))
      healthy(e, expected, `start seed ${seed0}/${r}`)
      for (let step = 0; step < 60; step += 1) {
        const op = rnd(11)
        const label = `seed ${seed0} round ${r} step ${step} op ${op}`
        if (op < 3) e.type(alphabet[rnd(alphabet.length)])
        else if (op === 3) e.run(insertNewlineAndIndent)
        else if (op === 4) e.run(insertNewlineContinueMarkup)
        else if (op === 5) e.run(deleteCharBackward)
        else if (op === 6) e.run(deleteCharForward)
        else if (op === 7) e.set(rnd(e.doc.length + 1), rnd(e.doc.length + 1))
        else if (op === 8) e.paste(rnd(2) || !two ? `p ${MARK}\n` : 'wort <!-- fanotes-ink:zweiter-Anker_2 --> ')
        else if (op === 9) e.run(undo)
        else e.run(redo)
        healthy(e, expected, label)
      }
      // Everything undone: still one link each.
      while (e.run(undo)) healthy(e, expected, `undo-all ${r}`)
    }
  })

  // ---- Part 2: the real editor in Chromium ---------------------------------
  const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
  const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
  if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
    console.log('SKIP  browser part (no chromium / playwright-core)')
  } else {
    const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
    phase = 'launching Chromium'
    const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
    const shots = process.env.FANOTES_SHOT_DIR
    if (shots) mkdirSync(shots, { recursive: true })
    const base = `http://127.0.0.1:${server.httpServer.address().port}/scripts/word-editor-harness/index.html`
    const note = `# Handschrift\n\nErster Absatz.\n\n${MARK}\n\n- Punkt\n`
    const open = async (options = {}) => {
      const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
      const errors = []
      page.on('pageerror', (error) => errors.push(String(error)))
      const query = new URLSearchParams({ content: options.content ?? note, theme: options.theme ?? 'light', marks: options.marks ? '1' : '0' })
      await page.goto(`${base}?${query}`)
      await page.waitForSelector('.cm-content', { timeout: 60000 }).catch((error) => { throw new Error(`${error.message}\n${errors.join('\n')}`) })
      await page.waitForTimeout(300)
      return { page, errors }
    }
    const visible = (page) => page.$eval('.cm-content', (node) => node.innerText)
    try {
      for (const marks of [false, true]) {
        await test(`browser: typing, Enter and Backspace around the marker never show it (${marks ? 'Markdown' : 'Word'} mode)`, async () => {
          const { page, errors } = await open({ marks })
          const text = async () => page.evaluate(() => window.__text())
          const at = (await text()).indexOf(MARK)
          await page.evaluate((position) => window.__setSelection(position), at + MARK.length)
          await page.focus('.cm-content')
          await page.keyboard.type('hallo')
          assert.doesNotMatch(await visible(page), /fanotes-ink|<!--/u)
          await page.keyboard.press('Enter')
          await page.keyboard.type('zwei')
          for (let i = 0; i < 12; i += 1) await page.keyboard.press('Backspace')
          assert.doesNotMatch(await visible(page), /fanotes-ink|<!--/u)
          await page.evaluate((position) => window.__setSelection(position), (await text()).indexOf(MARK))
          await page.keyboard.type('x')
          await page.keyboard.press('Enter')
          await page.keyboard.press('Delete')
          await page.keyboard.press('Control+z')
          await page.keyboard.press('Control+Shift+z')
          assert.doesNotMatch(await visible(page), /fanotes-ink|<!--/u)
          const doc = await text()
          assert.equal((doc.match(/fanotes-ink:/gu) ?? []).length, 1, doc)
          assert.ok(doc.includes(MARK), doc)
          if (shots && !marks) await page.screenshot({ path: join(shots, 'typing-after-marker.png') })
          assert.deepEqual(errors, [])
          await page.close()
        })
      }
      await test('browser: a caret remembered inside the anchor is restored outside it', async () => {
        const at = note.indexOf(MARK) + 10
        const path = 'Test/Handschrift.md'
        const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
        await page.addInitScript(([key, value]) => window.localStorage.setItem(key, value), ['fanotes.noteCaret.v1', JSON.stringify({ [path]: { anchor: at, head: at + 20 } })])
        await page.goto(`${base}?${new URLSearchParams({ content: note, path, marks: '0' })}`)
        await page.waitForSelector('.cm-content', { timeout: 60000 })
        await page.waitForTimeout(300)
        const from = note.indexOf(MARK)
        const selection = await page.evaluate(() => window.__selection())
        for (const position of selection) assert.ok(position <= from || position >= from + MARK.length, `caret inside the anchor at ${position}`)
        await page.close()
      })
      await test('browser: a note with a damaged anchor opens repaired, never shows it', async () => {
        const { page } = await open({ content: `# Titel\n\nText\n<!-- fanotes-ink:${ID}\nEnde\n` })
        const doc = await page.evaluate(() => window.__text())
        assert.ok(doc.includes(MARK), doc)
        assert.doesNotMatch(await visible(page), /fanotes-ink|<!--/u)
        await page.close()
      })
      await test('browser: pen mode hides the active line, caret and selection highlight; keyboard mode shows them again', async () => {
        const { page } = await open({ content: 'Erste Zeile\nZweite Zeile\nDritte Zeile\n' })
        await page.focus('.cm-content')
        await page.keyboard.type('x')
        await page.evaluate(() => window.__setSelection(2, 9))
        const state = () => page.evaluate(() => {
          const line = document.querySelector('.cm-activeLine')
          const layer = document.querySelector('.cm-selectionLayer')
          const cursor = document.querySelector('.cm-cursorLayer')
          const bg = line ? getComputedStyle(line).backgroundColor : 'none'
          return {
            line: bg,
            selection: layer ? getComputedStyle(layer).visibility : 'none',
            cursor: cursor ? getComputedStyle(cursor).visibility : 'none',
            piece: (() => { const piece = document.querySelector('.cm-selectionBackground'); return piece ? getComputedStyle(piece).backgroundColor : 'none' })(),
          }
        })
        const typing = await state()
        assert.notEqual(typing.line, 'rgba(0, 0, 0, 0)', JSON.stringify(typing))
        assert.equal(typing.selection, 'visible')
        if (shots) await page.screenshot({ path: join(shots, 'keyboard-mode-highlight.png') })
        await page.evaluate(() => window.__setInking(true))
        await page.waitForSelector('.unified-note-view.is-inking')
        await page.waitForTimeout(150)
        const pen = await state()
        assert.equal(pen.line, 'rgba(0, 0, 0, 0)', JSON.stringify(pen))
        assert.equal(pen.selection, 'hidden', JSON.stringify(pen))
        assert.equal(pen.cursor, 'hidden', JSON.stringify(pen))
        assert.ok(pen.piece === 'none' || pen.piece === 'rgba(0, 0, 0, 0)', JSON.stringify(pen))
        if (shots) await page.screenshot({ path: join(shots, 'pen-mode-no-highlight.png') })
        await page.evaluate(() => window.__setInking(false))
        await page.waitForSelector('.unified-note-view:not(.is-inking)')
        await page.waitForTimeout(150)
        const back = await state()
        assert.notEqual(back.line, 'rgba(0, 0, 0, 0)', JSON.stringify(back))
        assert.equal(back.selection, 'visible')
        await page.close()
      })
    } finally {
      phase = 'closing the browser'
      await bounded(browser.close(), CLOSE_MS, 'closing the browser').catch((error) => { failed += 1; console.log(`FAIL  ${error.message}`) })
    }
  }
} finally {
  phase = 'closing the Vite server'
  await bounded(server.close(), CLOSE_MS, 'closing the Vite server').catch((error) => { failed += 1; console.log(`FAIL  ${error.message}`) })
}
phase = 'exiting'
if (failed) console.log(`\n${failed} check(s) failed`)
else console.log('\nAll ink marker checks passed')
// Everything is closed, so the process should end by itself now. If a handle still keeps it alive (the Vite watcher
// race in scripts/lib/vite-no-watch.mjs), say what it is and exit with the checks' result instead of hanging.
setTimeout(() => {
  console.log(`note: the process did not end by itself after the checks; still open: ${aliveReport()}`)
  process.exit(failed ? 1 : 0)
}, 3000).unref()
process.exitCode = failed ? 1 : 0
