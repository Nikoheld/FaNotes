// Text that reaches an open note from outside its editor (sync, file reload, share, ink marker) while the user writes in
// it: the caret, the selection and the undo steps stay with the text around them, no key is lost or moved, and nothing
// happens when the text is the one the editor has. Also the app's own echo: it hands every report of the editor back, and
// under load an older one after a newer one was made (the caret jumped back one key during a sync, 2026-12-12).
//   1. lib/outsideText.ts alone, with random texts (OUTSIDE_FUZZ_ROUNDS, OUTSIDE_FUZZ_SEED)
//   2. the real MarkdownEditor in headless Chromium with real keys and IME compositions
// Run: node scripts/check-editor-outside-text.mjs   (FANOTES_SKIP_BROWSER=1 skips part 2)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root, appType: 'spa', logLevel: 'error',
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-outside-vite-')),
  server: { host: '127.0.0.1', port: 5300 + Math.floor(Math.random() * 90), strictPort: false, fs: { strict: false }, hmr: false },
  plugins: [noFileWatcher()],
})
let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 10).join('\n      ')}`) }
}

// ── 1. The changes themselves ──
const { outsideUpdate, textChanges } = await server.ssrLoadModule('/src/lib/outsideText.ts')
const { ChangeSet, EditorSelection, EditorState } = await import('@codemirror/state')
let seed = Number(process.env.OUTSIDE_FUZZ_SEED) || 7
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const pick = (list) => list[Math.floor(random() * list.length)]
const applied = (text, changes) => EditorState.create({ doc: text }).update({ changes }).state.doc.toString()
/** Brings `next` into a note that holds `text` with a caret or selection at `[` and `]` (or `|`). Returns it marked the same way. */
const take = (marked, next) => {
  const caret = marked.indexOf('|')
  const [anchor, head] = caret >= 0 ? [caret, caret] : [marked.indexOf('['), marked.indexOf(']') - 1]
  const text = marked.replace(/[[\]|]/gu, '')
  const state = EditorState.create({ doc: text, selection: { anchor, head } })
  const after = state.update(outsideUpdate(state, text, null, next)).state
  assert.equal(after.doc.toString(), next)
  const { from, to } = after.selection.main
  return from === to ? `${next.slice(0, from)}|${next.slice(from)}` : `${next.slice(0, from)}[${next.slice(from, to)}]${next.slice(to)}`
}
await test('the caret stays with the text around it', () => {
  assert.equal(take('eins\nzw|ei\ndrei', 'EINS neu\nzwei\ndrei und vier'), 'EINS neu\nzw|ei\ndrei und vier', 'changes above and below')
  assert.equal(take('eins\nzwei|\ndrei', 'eins\nneu\nzwei\nneu\ndrei'), 'eins\nneu\nzwei|\nneu\ndrei', 'new lines above and below')
  assert.equal(take('eins\nzwei|\ndrei', 'eins\nzwei mehr\ndrei'), 'eins\nzwei| mehr\ndrei', 'text added behind it')
  assert.equal(take('eins\n|zwei', 'eins\nneu\nzwei'), 'eins\nneu\n|zwei', 'a line added above, caret at the start of the line')
  assert.equal(take('eins\n|\ndrei', 'eins\nneu\n\ndrei'), 'eins\nneu\n|\ndrei', 'a line added above an empty line')
  assert.equal(take('eins zwei| drei vier', 'EINS zwei drei VIER'), 'EINS zwei| drei VIER', 'changes on both sides in its line')
  assert.equal(take('eins\nzwei|', 'eins\nzwei\ndrei'), 'eins\nzwei|\ndrei', 'a line added at the end of the note')
  assert.equal(take('b|\nc', 'bc\nb\nc'), 'bc\nb|\nc', 'a line added that begins like this one')
})
await test('a selection keeps its text', () => {
  assert.equal(take('eins\n[zwei\ndrei]\nvier', 'neu\neins\nzwei\ndrei\nVIER'), 'neu\neins\n[zwei\ndrei]\nVIER')
  assert.equal(take('a [bb] c', 'AA bb CC'), 'AA [bb] CC')
  assert.equal(take('a [bb] c', 'a xbbx c'.replace('xbbx', 'bb')), 'a [bb] c')
})
await test('random texts: the result is the outside text, the same text changes nothing', () => {
  const words = ['eins', 'zwei', ' ', ' ', '\n', '\n', '\n\n', '- ', 'ä', '😀', '🙂', '**fett**', '.', 'x']
  const write = (length) => Array.from({ length: Math.floor(random() * length) }, () => pick(words)).join('')
  const edit = (text) => {
    const at = Math.floor(random() * (text.length + 1))
    const from = at > 0 && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff ? at - 1 : at
    let to = Math.min(text.length, from + Math.floor(random() * 4))
    if (text.charCodeAt(to) >= 0xdc00 && text.charCodeAt(to) <= 0xdfff) to += 1
    return { from, to, insert: write(3) }
  }
  for (let round = 0; round < (Number(process.env.OUTSIDE_FUZZ_ROUNDS) || 4000); round += 1) {
    const base = write(30)
    let next = base
    for (let count = Math.floor(random() * 4); count > 0; count -= 1) next = applied(next, edit(next))
    const context = `${JSON.stringify(base)} -> ${JSON.stringify(next)}`
    assert.equal(applied(base, textChanges(base, next)), next, context)
    assert.equal(textChanges(next, next).length, 0)
    // Typed meanwhile: numbered keys, one behind the other as a hand types them. All are there in their order, and
    // everything the outside text brought is there as well.
    const at = edit(base).from
    const keys = '①②③'
    const state = EditorState.create({ doc: applied(base, { from: at, insert: keys }), selection: EditorSelection.single(at + keys.length) })
    const unsent = ChangeSet.of({ from: at, insert: keys }, base.length)
    const update = outsideUpdate(state, base, unsent, next)
    const after = state.update(update).state
    const text = after.doc.toString()
    assert.ok(text.includes(keys), `${context}, typed at ${at}: ${JSON.stringify(text)}`)
    assert.equal(text.replace(keys, ''), next, `${context}, typed at ${at}`)
    assert.equal(after.selection.main.head, text.indexOf(keys) + keys.length, `${context}, typed at ${at}: caret`)
    assert.ok(outsideUpdate(state, base, unsent, base).changes.empty)
  }
})

// ── 2. The real editor ──
const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) console.log('SKIP  no chromium / playwright-core')
else {
  await server.listen()
  const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
  const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
  const NOTE = '# Titel\n\nZeile eins\n\nZeile zwei\n\nZeile drei\n'
  const MARK = '<!-- fanotes-ink:75289cee-2231-40b9-aa47-57841f94db52 -->'
  const open = async (content, caret) => {
    const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/word-editor-harness/index.html?${new URLSearchParams({ content, app: '1' })}`)
    await page.waitForSelector('.cm-content', { timeout: 60_000 })
    await page.waitForTimeout(300)
    await page.focus('.cm-content')
    await page.evaluate((at) => window.__setSelection(at), caret)
    const cdp = await page.context().newCDPSession(page)
    const marked = () => page.evaluate(() => { const text = window.__text(); const [anchor, head] = window.__selection(); return anchor === head ? `${text.slice(0, head)}|${text.slice(head)}` : `${text.slice(0, Math.min(anchor, head))}[${text.slice(Math.min(anchor, head), Math.max(anchor, head))}]${text.slice(Math.max(anchor, head))}` })
    const give = (text) => page.evaluate((value) => window.__give(value), text)
    const reports = () => page.evaluate(() => window.__reports)
    const close = async () => { assert.deepEqual(errors, []); await page.close() }
    return { page, cdp, marked, give, reports, close }
  }
  const END = NOTE.indexOf('zwei') + 4
  const typedInto = (text, typed) => `${text.slice(0, text.indexOf('zwei') + 4)}${typed}|${text.slice(text.indexOf('zwei') + 4)}`
  try {
    await test('an older report handed back after a newer one was made moves nothing', async () => {
      const { page, marked, give, reports, close } = await open(NOTE, END)
      let typed = ''
      for (const key of 'abcdef') {
        await page.keyboard.type(key)
        typed += key
        await page.waitForFunction((count) => window.__reports.length === count, typed.length)
        // The app is one report behind the whole time.
        if (typed.length > 1) await give((await reports()).at(-2))
        assert.equal(await marked(), typedInto(NOTE, typed))
      }
      await give((await reports()).at(-1))
      assert.equal(await marked(), typedInto(NOTE, 'abcdef'))
      // Reported twice before the app rendered once: the skipped report is outside text if it ever comes from there.
      await page.keyboard.press('Backspace')
      await page.waitForFunction(() => window.__reports.length === 7)
      await give((await reports()).at(-1))
      await give((await reports()).at(-2))
      assert.equal(await marked(), typedInto(NOTE, 'abcde').replace('|', '|f'))
      await close()
    })
    await test('changes before and after the caret leave it in its place, undo takes back only what was typed', async () => {
      const { page, marked, give, reports, close } = await open(NOTE, END)
      await page.keyboard.type(' ab')
      await page.waitForFunction(() => window.__reports.length > 0 && window.__reports.at(-1) === window.__text())
      const mine = (await reports()).at(-1)
      await give(mine)
      const before = (await reports()).length
      const outside = mine.replace('# Titel', '# Titel vom Tablet\n\nNeue Zeile').replace('Zeile drei', 'Zeile DREI\nund vier')
      await give(outside)
      assert.equal(await marked(), typedInto(outside, '').replace('zwei| ab', 'zwei ab|'))
      await page.waitForTimeout(250)
      assert.equal((await reports()).length, before, 'an outside text taken over as it is reports nothing')
      await page.keyboard.type('c')
      assert.equal(await page.evaluate(() => window.__text()), outside.replace('zwei ab', 'zwei abc'))
      for (let step = 0; step < 5; step += 1) await page.evaluate(() => window.__undo())
      assert.equal(await page.evaluate(() => window.__text()), outside.replace('zwei ab', 'zwei'))
      for (let step = 0; step < 5; step += 1) await page.evaluate(() => window.__redo())
      assert.equal(await page.evaluate(() => window.__text()), outside.replace('zwei ab', 'zwei abc'))
      await close()
    })
    await test('a selection keeps its text and its direction', async () => {
      const { page, marked, give, close } = await open(NOTE, END)
      await page.evaluate((at) => window.__setSelection(at + 4, at), NOTE.indexOf('zwei'))
      await give(NOTE.replace('Zeile eins', 'Zeile eins und mehr').replace('Zeile drei', 'drei'))
      assert.equal(await marked(), NOTE.replace('Zeile eins', 'Zeile eins und mehr').replace('Zeile drei', 'drei').replace('zwei', '[zwei]'))
      assert.ok(await page.evaluate(() => window.__selection()[0] > window.__selection()[1]), 'the head stays in front')
      await page.keyboard.type('x')
      assert.ok((await marked()).includes('Zeile x|\n'))
      await close()
    })
    await test('a text equal to the editor\'s changes nothing, with any line endings', async () => {
      for (const start of [NOTE, NOTE.replaceAll('\n', '\r\n')]) {
        const { page, marked, give, reports, close } = await open(start, END)
        await page.evaluate(() => { window.__before = window.__state() })
        await give(NOTE.replaceAll('\n', '\r\n'))
        await give(NOTE)
        assert.ok(await page.evaluate(() => window.__before === window.__state()), 'no transaction')
        await page.waitForTimeout(200)
        assert.deepEqual(await reports(), [])
        assert.equal(await marked(), typedInto(NOTE, ''))
        await close()
      }
    })
    await test('keys the app has not seen yet and an outside text: both are kept and the app gets both', async () => {
      for (const [outside, name] of [
        [NOTE.replace('Zeile eins', 'Zeile EINS').replace('Zeile drei', 'Zeile DREI'), 'other lines'],
        [NOTE.replace('Zeile zwei', 'Die Zeile zwei vom Tablet'), 'the same line'],
        [NOTE.replace('Zeile zwei', `Zeile zwei\n\n${MARK}`), 'the ink marker'],
      ]) {
        const { page, marked, reports, close } = await open(NOTE, END)
        // In one task, so that no report comes in between (the editor reads a key from the DOM in a microtask).
        await page.evaluate(async (text) => { for (const key of ['q', 'w']) { document.execCommand('insertText', false, key); await null } window.__give(text) }, outside)
        assert.equal(await marked(), typedInto(outside, 'qw'), name)
        assert.equal((await reports()).at(-1), typedInto(outside, 'qw').replace('|', ''), `${name}: reported`)
        await page.keyboard.type('e')
        assert.equal(await marked(), typedInto(outside, 'qwe'), name)
        await close()
      }
    })
    await test('the ink marker the app writes at the end of the note while someone types there', async () => {
      // App.tsx attachNoteInk: the first save of the handwriting page adds the marker line to the text the app has.
      const attach = (text) => `${text}${text && !text.endsWith('\n') ? '\n' : ''}${MARK}\n`
      const bare = (text) => text.replace(new RegExp(`\\n?${MARK}\\n?`, 'u'), '\n').trimEnd()
      for (const [start, caret, name] of [
        [NOTE, END, 'in the middle'],
        ['eins\n\nzwei', 10, 'behind the last word'],
        ['eins\n\nzwei\n', 10, 'behind the last word, with a last line break'],
        ['eins\n\nzwei\n', 11, 'on the empty last line'],
      ]) for (const unseen of ['', 'qw']) {
        const where = `${name}, ${unseen ? 'with' : 'without'} keys the app has not seen`
        const { page, reports, close } = await open(start, caret)
        const state = () => page.evaluate(() => ({ text: window.__text(), head: window.__selection()[1] }))
        await page.keyboard.type('ab')
        await page.waitForFunction(() => window.__reports.at(-1) === window.__text())
        const known = (await reports()).at(-1)
        await page.evaluate((text) => window.__give(text), known)
        await page.evaluate(async ([keys, text]) => { for (const key of keys) { document.execCommand('insertText', false, key); await null } window.__give(text) }, [unseen, attach(known)])
        const word = `ab${unseen}`
        const wanted = `${start.slice(0, caret)}${word}`
        let now = await state()
        assert.equal(now.text.split(MARK).length, 2, `${where}: one marker`)
        assert.ok(now.text.slice(0, now.head).endsWith(word), `${where}: the caret is behind the word: ${JSON.stringify(now)}`)
        await page.keyboard.type('cd')
        now = await state()
        assert.equal(bare(now.text), `${wanted}cd${start.slice(caret)}`.trimEnd(), `${where}: the text`)
        assert.ok(now.text.slice(0, now.head).endsWith(`${word}cd`), `${where}: the caret after more keys`)
        assert.ok(now.text.endsWith(`\n${MARK}\n`), `${where}: the marker is the last line: ${JSON.stringify(now.text)}`)
        for (let step = 0; step < 6; step += 1) await page.evaluate(() => window.__undo())
        now = await state()
        assert.equal(bare(now.text), start.trimEnd(), `${where}: undo takes back what was typed`)
        assert.equal(now.text.split(MARK).length, 2, `${where}: undo leaves the marker`)
        for (let step = 0; step < 6; step += 1) await page.evaluate(() => window.__redo())
        assert.equal(bare((await state()).text), `${wanted}cd${start.slice(caret)}`.trimEnd(), `${where}: redo brings it back`)
        await close()
      }
    })
    await test('an IME composition goes on while outside texts arrive', async () => {
      const { page, cdp, marked, give, close } = await open(NOTE, END)
      const compose = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await compose('k')
      await give(NOTE.replace('Zeile eins', 'Zeile EINS\n\nneu'))
      await compose('かn')
      await give(NOTE.replace('Zeile eins', 'Zeile EINS\n\nneu').replace('drei', 'DREI'))
      await compose('かんじ')
      await cdp.send('Input.insertText', { text: '漢字' })
      await page.keyboard.type('x')
      assert.equal(await marked(), typedInto(NOTE.replace('Zeile eins', 'Zeile EINS\n\nneu').replace('drei', 'DREI'), '漢字x'))
      await close()
    })
    await test('an IME composition in the very line that changes outside', async () => {
      const { page, cdp, give, close } = await open(NOTE, END)
      const compose = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await compose('k')
      await give(NOTE.replace('Zeile zwei', 'Die Zeile zwei vom Tablet'))
      await compose('かn')
      await cdp.send('Input.insertText', { text: '漢字' })
      await page.keyboard.type('x')
      assert.equal(await page.evaluate(() => window.__text()), NOTE.replace('Zeile zwei', 'Die Zeile zwei漢字x vom Tablet'))
      await close()
    })
    await test('an outside text while the caret waits on the empty last line', async () => {
      const { page, marked, give, reports, close } = await open('eins\n\nzwei', 10)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => window.__reports.at(-1) === 'eins\n\nzwei\n\n')
      await give((await reports()).at(-1))
      // The file has no blank lines at its end, so the other device's version has none either.
      await give('EINS\n\nzwei')
      assert.equal(await marked(), 'EINS\n\nzwei\n\n|')
      // Once more with a first key the app has not seen yet.
      await page.waitForFunction(() => window.__reports.at(-1) === window.__text())
      await give((await reports()).at(-1))
      await page.evaluate(async () => { document.execCommand('insertText', false, 'd'); await null; window.__give('Eins\n\nzwei') })
      await page.keyboard.type('rei')
      assert.equal(await marked(), 'Eins\n\nzwei\n\ndrei|')
      await page.evaluate(() => window.__setSelection(0))
      await page.waitForFunction(() => window.__reports.at(-1) === window.__text())
      await give((await reports()).at(-1))
      await close()
    })
    await test('typing through a burst of outside texts and late echoes', async () => {
      const { page, marked, close } = await open(NOTE, END)
      // The app of this test: every report comes back late, and the other device changes a line every 70 ms.
      await page.evaluate(() => {
        let text = window.__text()
        let seen = 0
        let turn = 0
        window.__timer = setInterval(() => {
          turn += 1
          if (window.__reports.length > seen) { text = window.__reports[seen]; seen += 1; window.__give(text); return }
          if (turn % 3) return
          text = text.replace(/^Zeile eins.*$/mu, `Zeile eins${'.'.repeat(turn % 5)}`).replace(/^Zeile drei.*$/mu, `Zeile drei${'!'.repeat(turn % 4)}`)
          window.__give(text)
        }, 35)
      })
      const typed = ' das ist ein ganzer Satz mit 12345 Zeichen und noch mehr'
      for (const key of typed) { await page.keyboard.press(key === ' ' ? 'Space' : key); await page.waitForTimeout(20 + Math.floor(random() * 130)) }
      await page.waitForTimeout(600)
      await page.evaluate(() => clearInterval(window.__timer))
      assert.ok((await marked()).includes(`\nZeile zwei${typed}|\n`), JSON.stringify(await marked()))
      await close()
    })
  } finally {
    await browser.close()
  }
}
await server.close()
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('editor outside text: ok')
process.exit(0)
