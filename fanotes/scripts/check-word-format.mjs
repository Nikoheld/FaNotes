// Word-like editing of Markdown notes (src/lib/wordFormat.ts, src/lib/wordEditing.ts).
// Part 1: pure editor-state checks: super/subscript and the other formats toggle with and without
//         a selection, the typing mode, hidden markers that move and delete as one piece, no nesting,
//         unchanged round trips, undo, clipboard flavours and HTML paste, plus a randomized run that
//         checks every edit keeps the visible text and its formatting exactly as intended.
// Part 2: the real editor in Chromium (scripts/word-editor-harness): the visible text shows no
//         Markdown markers in Word mode and shows them with "show formatting marks".
//         Skipped with FANOTES_SKIP_BROWSER=1 or without chromium / playwright-core.
// Run: node scripts/check-word-format.mjs   (FANOTES_SHOT_DIR=... writes screenshots)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'
import { EditorSelection, EditorState } from '@codemirror/state'
import { markdown, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { history, undo, redo, insertNewlineAndIndent } from '@codemirror/commands'


// Subscript, superscript and the ¶ toggle live in the toolbar's "…" menu.
const MORE_BUTTON = '.formatting-toolbar button[aria-label="Mehr"][aria-haspopup="menu"]'
async function openMore(page) {
  if (await page.$eval(MORE_BUTTON, (node) => node.getAttribute('aria-expanded')) !== 'true') await page.click(MORE_BUTTON)
  await page.waitForSelector('.ftb-popover')
}
async function moreRowAttr(page, label, attr) {
  await openMore(page)
  const value = await page.$eval(`.ftb-popover button[aria-label="${label}"]`, (node, name) => node.getAttribute(name), attr)
  await page.keyboard.press('Escape')
  // Back into the note without moving the caret, so an armed typing mode keeps going.
  await page.focus('.cm-content')
  return value
}
async function clickMoreRow(page, label) {
  await openMore(page)
  await page.click(`.ftb-popover button[aria-label="${label}"]`)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const server = await createServer({
  root,
  appType: 'spa',
  logLevel: 'error',
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-word-vite-')),
  server: { host: '127.0.0.1', port: 0, fs: { strict: false }, hmr: false },
  plugins: [noFileWatcher()],
})
await server.listen()

let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
}

try {
  const wf = await server.ssrLoadModule('/src/lib/wordFormat.ts')
  const we = await server.ssrLoadModule('/src/lib/wordEditing.ts')

  // Doc notation: ‸ is the caret, «…» a selection (anchor « , head »).
  const make = (spec, { marks = false, undoable = false } = {}) => {
    let doc = spec
    let anchor = null
    let head = null
    const caret = doc.indexOf('‸')
    if (caret >= 0) { doc = doc.replace('‸', ''); anchor = head = caret }
    const open = doc.indexOf('«')
    if (open >= 0) {
      doc = doc.replace('«', '')
      const close = doc.indexOf('»')
      doc = doc.replace('»', '')
      anchor = open
      head = close
    }
    return EditorState.create({
      doc,
      selection: anchor === null ? undefined : EditorSelection.single(anchor, head),
      extensions: [markdown({ extensions: wf.noteMarkdownExtensions }), we.showMarksFacet.of(marks), we.wordEditingState(), undoable ? history() : []],
    })
  }
  const show = (state) => {
    const { from, to, empty, head } = state.selection.main
    const doc = state.doc.toString()
    return empty ? `${doc.slice(0, head)}‸${doc.slice(head)}` : `${doc.slice(0, from)}«${doc.slice(from, to)}»${doc.slice(to)}`
  }
  const run = (state, command) => {
    let next = state
    const handled = command({ state, dispatch: (transaction) => { next = transaction.state } })
    return { state: next, handled }
  }
  const apply = (state, command) => run(state, command).state
  const type = (state, text, userEvent = 'input.type') => {
    let current = state
    for (const char of text) {
      const { from, to } = current.selection.main
      current = current.update({ changes: { from, to, insert: char }, selection: EditorSelection.cursor(from + char.length), userEvent }).state
    }
    return current
  }
  const paste = (state, text, rich = false) => {
    const { from, to } = state.selection.main
    return state.update({ changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + text.length), userEvent: 'input.paste', annotations: rich ? we.richPasteAnnotation.of(true) : [] }).state
  }
  const select = (state, anchor, head = anchor) => state.update({ selection: EditorSelection.single(anchor, head), userEvent: 'select' }).state
  /** Visible characters with their formats, line by line. */
  const visible = (state) => {
    const out = []
    for (let number = 1; number <= state.doc.lines; number += 1) {
      const line = state.doc.line(number)
      const info = wf.analyzeLine(state, line)
      const start = info.prefix ? info.prefix.to : line.from
      const units = info.raw ? [...line.text].map((text) => ({ text, fmt: {} })) : wf.unitsOf(info, start, line.to)
      assert.ok(units, `line ${number} reads as units: ${line.text}`)
      out.push(`${info.prefix ? `${info.prefix.kind}:` : ''}${units.map((unit) => `${unit.text}${wf.fmtKey(unit.fmt) ? `{${wf.fmtKey(unit.fmt)}}` : ''}`).join('')}`)
    }
    return out.join('\n')
  }
  const plainVisible = (state) => {
    const out = []
    for (let number = 1; number <= state.doc.lines; number += 1) {
      const line = state.doc.line(number)
      const info = wf.analyzeLine(state, line)
      const units = info.raw ? [{ text: line.text }] : wf.unitsOf(info, info.prefix ? info.prefix.to : line.from, line.to)
      assert.ok(units, `line reads as units: ${JSON.stringify(line.text)}`)
      out.push(units.map((unit) => (unit.atom === 'escape' ? unit.text.slice(1) : unit.text)).join(''))
    }
    return out.join('\n')
  }
  const enter = (target) => insertNewlineContinueMarkup(target) || insertNewlineAndIndent(target)
  const sup = we.toggleFormat('sup')
  const sub = we.toggleFormat('sub')
  const bold = we.toggleFormat('strong')
  const italic = we.toggleFormat('emphasis')
  const underline = we.toggleFormat('underline')
  const code = we.toggleFormat('code')

  await test('the line analysis finds spans, atoms and prefixes', () => {
    const state = make('- **b** *i* ~~s~~ `c` <sup>2</sup> <sub>3</sub> <u>u</u> <mark>m</mark> [l](https://x.y) \\* $x^2$ [[N|L]]')
    const info = wf.analyzeLine(state, state.doc.line(1))
    assert.equal(info.prefix.kind, 'bullet')
    assert.deepEqual(info.spans.map((span) => span.kind), ['strong', 'emphasis', 'strike', 'code', 'sup', 'sub', 'underline', 'mark', 'link'])
    assert.deepEqual(info.atoms.map((atom) => atom.kind), ['escape', 'math', 'wiki'])
    assert.ok(info.spans.every((span) => !span.loose))
  })

  await test('superscript with a selection toggles on and off', () => {
    let state = make('x«2»')
    state = apply(state, sup)
    assert.equal(show(state), 'x<sup>«2»</sup>')
    state = apply(state, sup)
    assert.equal(show(state), 'x«2»')
  })

  await test('superscript on subscript text switches it; subscript on superscript too', () => {
    let state = apply(make('H<sub>«2»</sub>O'), sup)
    assert.equal(show(state), 'H<sup>«2»</sup>O')
    state = apply(state, sub)
    assert.equal(show(state), 'H<sub>«2»</sub>O')
  })

  await test('removing superscript from the middle of a run splits it; adding never nests', () => {
    assert.equal(show(apply(make('<sup>a«b»c</sup>'), sup)), '<sup>a</sup>«b»<sup>c</sup>')
    assert.equal(show(apply(make('<sup>a«b</sup>c»'), sup)), '<sup>a«bc»</sup>')
    assert.equal(show(apply(make('«a<sup>b</sup>c»'), sup)), '<sup>«abc»</sup>')
    assert.equal(apply(make('«x<sup>2</sup>»'), sup).doc.toString(), '<sup>x2</sup>')
  })

  await test('typing mode: superscript without a selection applies to the next typed text', () => {
    let state = apply(make('x‸'), sup)
    assert.equal(state.doc.toString(), 'x', 'arming changes no text')
    assert.equal(we.activeActions(state), 'superscript')
    state = type(state, '2')
    assert.equal(show(state), 'x<sup>2‸</sup>')
    state = type(state, '3')
    assert.equal(show(state), 'x<sup>23‸</sup>')
    assert.equal(we.activeActions(state), 'superscript')
    state = apply(state, sup)
    assert.equal(we.activeActions(state), '')
    state = type(state, 'y')
    assert.equal(show(state), 'x<sup>23</sup>y‸')
  })

  await test('typing mode ends when the caret leaves; arming twice disarms', () => {
    let state = apply(make('ab‸'), sup)
    state = select(state, 1)
    state = type(state, 'z')
    assert.equal(state.doc.toString(), 'azb')
    state = apply(apply(make('ab‸'), sup), sup)
    state = type(state, 'c')
    assert.equal(state.doc.toString(), 'abc')
  })

  await test('typing at the end of a superscript run continues it, Enter ends it', () => {
    let state = make('x<sup>2</sup>')
    state = select(state, state.doc.length)
    assert.equal(show(state), 'x<sup>2‸</sup>', 'the caret rests inside the run')
    state = type(state, '3')
    assert.equal(state.doc.toString(), 'x<sup>23</sup>')
    state = apply(state, enter)
    state = type(state, 'y')
    assert.equal(state.doc.toString(), 'x<sup>23</sup>\ny')
  })

  await test('Enter inside a run splits it on both lines', () => {
    let state = apply(make('- **bo‸ld**'), insertNewlineContinueMarkup)
    assert.equal(show(state), '- **bo**\n- **‸ld**')
    state = type(state, 'x')
    assert.equal(state.doc.toString(), '- **bo**\n- **xld**')
  })

  await test('Backspace and Delete remove a whole run with its last character', () => {
    let state = make('x<sup>2</sup>')
    state = select(state, state.doc.length)
    state = apply(state, we.wordBackspace)
    assert.equal(show(state), 'x‸')
    state = apply(select(make('x<sup>2</sup>y'), 1), we.wordDelete)
    assert.equal(show(state), 'x‸y')
    state = apply(select(make('a `c` b'), 3), we.wordDelete)
    assert.equal(state.doc.toString(), 'a  b')
    state = apply(select(make('a\\*b'), 3), we.wordBackspace)
    assert.equal(show(state), 'a‸b')
  })

  await test('Backspace inside a run deletes characters, never markers', () => {
    let state = select(make('**bold**'), 6)
    for (let index = 0; index < 3; index += 1) state = apply(state, we.wordBackspace)
    assert.equal(show(state), '**b‸**')
    state = apply(state, we.wordBackspace)
    assert.equal(show(state), '‸')
  })

  await test('a selection that cuts a run deletes text and keeps the rest formatted', () => {
    let state = make('**bo«ld** pl»ain')
    state = state.update({ changes: { from: state.selection.main.from, to: state.selection.main.to }, userEvent: 'delete.selection' }).state
    assert.equal(state.doc.toString(), '**bo**ain')
    state = make('a <sup>x«yz</sup> b»c')
    state = type(state, 'Q')
    assert.equal(state.doc.toString(), 'a <sup>xQ</sup>c')
  })

  await test('arrow keys move one visible character; markers never cost a key press', () => {
    let state = select(make('a**b**<sup>c</sup>d'), 0)
    const stops = [state.selection.main.head]
    for (let index = 0; index < 4; index += 1) { state = apply(state, we.wordCharRight); stops.push(state.selection.main.head) }
    assert.deepEqual(stops, [0, 1, 4, 12, 19])
    for (let index = 0; index < 4; index += 1) state = apply(state, we.wordCharLeft)
    assert.equal(state.selection.main.head, 0)
    // Heading and list prefixes are skipped too.
    state = select(make('x\n# Head'), 1)
    state = apply(state, we.wordCharRight)
    assert.equal(show(state), 'x\n# ‸Head')
    state = apply(state, we.wordCharLeft)
    assert.equal(show(state), 'x‸\n# Head')
  })

  await test('word-wise motion ignores markers inside a word', () => {
    let state = select(make('one **tw**o three'), 0)
    state = apply(state, we.wordGroupRight)
    assert.equal(state.selection.main.head, 3)
    state = apply(state, we.wordGroupRight)
    assert.equal(show(state), 'one **tw**o‸ three')
  })

  await test('a click among hidden markers rests where Word would', () => {
    assert.equal(show(select(make('**bold**'), 8)), '**bold‸**')
    assert.equal(show(select(make('**bold**'), 0)), '**‸bold**')
    assert.equal(show(select(make('- **a**'), 0)), '- **‸a**')
  })

  await test('Ctrl+B without a selection: typing mode, spaces stay outside until the next word', () => {
    let state = apply(make('‸'), bold)
    state = type(state, 'bold word')
    assert.equal(show(state), '**bold word‸**')
    state = type(state, ' ')
    assert.equal(state.doc.toString(), '**bold word** ')
    state = select(state, 0)
    assert.equal(state.doc.toString(), '**bold word** ')
  })

  await test('Backspace at the start of a list item or heading removes its prefix; Delete joins without it', () => {
    assert.equal(show(apply(select(make('# Title'), 2), we.wordBackspace)), '‸Title')
    assert.equal(show(apply(select(make('- [ ] task'), 6), we.wordBackspace)), '‸task')
    assert.equal(show(apply(make('a‸\n- b'), we.wordDelete)), 'a‸b')
    assert.equal(show(apply(make('a‸\n## b'), we.wordDelete)), 'a‸b')
  })

  await test('show formatting marks: edits stay raw Markdown', () => {
    let state = make('**bo«ld**» x', { marks: true })
    state = state.update({ changes: { from: state.selection.main.from, to: state.selection.main.to }, userEvent: 'delete.selection' }).state
    assert.equal(state.doc.toString(), '**bo x')
    state = apply(make('a«b»', { marks: true }), sup)
    assert.equal(state.doc.toString(), 'a<sup>b</sup>')
  })

  await test('undo restores the exact text after every kind of edit', () => {
    const original = 'Text **bold** x<sup>2</sup> und *kursiv*'
    let state = make(original, { undoable: true })
    state = select(state, 12)
    state = type(state, ' more')
    state = apply(state, we.wordBackspace)
    state = select(state, 0, 4)
    state = apply(state, sup)
    state = select(state, state.doc.length)
    state = apply(state, underline)
    state = type(state, 'u')
    state = apply(state, enter)
    const edited = state.doc.toString()
    assert.notEqual(edited, original)
    for (let index = 0; index < 20; index += 1) state = apply(state, undo)
    assert.equal(state.doc.toString(), original)
    for (let index = 0; index < 20; index += 1) state = apply(state, redo)
    assert.equal(state.doc.toString(), edited)
  })

  await test('reading a note never changes it; units write back byte-identical', () => {
    const lines = ['# Titel', '- **fett** und *kursiv* und __fett__ und _kursiv_', 'H<sub>2</sub>O und x<sup>2</sup> und <u>u</u> und <mark>m</mark>', '[Link](https://example.org "t") `code` \\* $x^2$', '> Zitat ~~weg~~', '1. eins', '```', '**kein** Code', '```']
    const state = make(lines.join('\n'))
    for (let number = 1; number <= state.doc.lines; number += 1) {
      const line = state.doc.line(number)
      const info = wf.analyzeLine(state, line)
      if (info.raw) continue
      const start = info.prefix ? info.prefix.to : line.from
      const units = wf.unitsOf(info, start, line.to)
      const written = wf.serializeUnits(units, { emphasis: '*', escape: false, reuse: true }, info.spans).text
      assert.equal(state.sliceDoc(line.from, start) + written, line.text)
    }
    assert.equal(state.doc.toString(), lines.join('\n'))
  })

  await test('inline code, underline and italic toggle like bold', () => {
    assert.equal(apply(make('a «b» c'), code).doc.toString(), 'a `b` c')
    assert.equal(apply(make('a `«b»` c'), code).doc.toString(), 'a b c')
    assert.equal(apply(make('«text»'), underline).doc.toString(), '<u>text</u>')
    assert.equal(apply(make('**«bold»**'), italic).doc.toString(), '***bold***')
    assert.equal(apply(make('***«bold»***'), bold).doc.toString(), '*bold*')
  })

  await test('clipboard: balanced Markdown, plain text and HTML of a partial selection', () => {
    const state = make('- **bo«ld** and <sup>x</sup>»y')
    const { from, to } = state.selection.main
    assert.equal(we.selectionMarkdown(state, from, to), '**ld** and <sup>x</sup>')
    assert.equal(we.selectionPlainText(state, from, to), 'ld and x')
    assert.equal(we.selectionHtml(state, from, to), '<p><strong>ld</strong> and <sup>x</sup></p>')
    const whole = make('# T\n- a\n- **b**')
    assert.equal(we.selectionHtml(whole, 0, whole.doc.length), '<h1>T</h1><ul><li>a</li><li><strong>b</strong></li></ul>')
    assert.equal(we.selectionPlainText(whole, 0, whole.doc.length), 'T\n- a\n- b')
  })

  await test('pasting Markdown inside a run keeps both formats', () => {
    let state = paste(make('**ab‸cd**'), '<sup>x</sup>', true)
    assert.equal(visible(state), 'a{strong=}b{strong=}x{sup=}c{strong=}d{strong=}')
    state = paste(make('**ab‸cd**'), 'x\ny')
    assert.equal(state.doc.toString(), '**ab**x\ny**cd**')
    state = paste(make('**ab‸cd**'), 'plain')
    assert.equal(state.doc.toString(), '**abplaincd**', 'plain text takes the formatting where it lands')
  })

  await test('HTML from Word, LibreOffice and the web keeps super/subscript, underline, highlight', async () => {
    const { DOMParser: XmlDomParser } = require('@xmldom/xmldom')
    globalThis.DOMParser = class {
      parseFromString(html) {
        const doc = new XmlDomParser({ onError() {} }).parseFromString(`<html><body>${html}</body></html>`, 'text/html')
        doc.body = doc.documentElement.getElementsByTagName('body')[0]
        return doc
      }
    }
    const proto = Object.getPrototypeOf(new XmlDomParser().parseFromString('<a/>', 'text/xml').documentElement)
    proto.append ??= function append(...nodes) { for (const node of nodes) this.appendChild(node) }
    proto.querySelectorAll ??= function querySelectorAll(tag) { return Array.from(this.getElementsByTagName(tag)) }
    proto.querySelector ??= function querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null }
    Object.defineProperty(proto, 'children', { configurable: true, get() { return Array.from(this.childNodes).filter((node) => node.nodeType === 1) } })
    const { htmlToMarkdown } = await server.ssrLoadModule('/src/lib/htmlToMarkdown.ts')
    assert.equal(htmlToMarkdown('<p>H<sub>2</sub>O und x<sup>2</sup></p>'), 'H<sub>2</sub>O und x<sup>2</sup>')
    assert.equal(htmlToMarkdown('<p>a<span style="vertical-align:super">2</span> b<span style="vertical-align: sub">3</span></p>'), 'a<sup>2</sup> b<sub>3</sub>')
    assert.equal(htmlToMarkdown('<p><u>unter</u> <span style="text-decoration:underline">strich</span></p>'), '<u>unter</u> <u>strich</u>')
    assert.equal(htmlToMarkdown("<p><span style='background:yellow;mso-highlight:yellow'>gelb</span> <mark>m</mark></p>"), '<mark>gelb</mark> <mark>m</mark>')
    assert.equal(htmlToMarkdown('<h2>T</h2><ol><li><b>a</b></li><li><s>b</s></li></ol><p><a href="https://x.y/">L</a></p>'), '## T\n\n1. **a**\n2. ~~b~~\n\n[L](https://x.y/)')
  })

  // Random edits: the visible text and formats change exactly as the user asked; no half markers.
  await test('randomized edits keep markers whole and visible text exact', () => {
    let seed = Number(process.env.WORD_FUZZ_SEED || 7)
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = (list) => list[Math.floor(random() * list.length)]
    const docs = [
      'Ein **fettes Wort** und x<sup>2</sup> sowie H<sub>2</sub>O.',
      '- Punkt mit *kursiv* und `code`\n- **zwei** <u>unter</u> <mark>hell</mark>',
      '# Titel **fett**\nText ~~alt~~ neu [Link](https://example.org) ende',
      'a<sup>b</sup>c<sub>d</sub>e **f** g',
    ]
    const halfTag = (state) => {
      for (let number = 1; number <= state.doc.lines; number += 1) {
        const info = wf.analyzeLine(state, state.doc.line(number))
        for (const atom of info.atoms) if (atom.kind === 'html' && /^<\/?(?:sup|sub|u|mark)>$/u.test(state.sliceDoc(atom.from, atom.to))) return state.sliceDoc(atom.from, atom.to)
      }
      return null
    }
    const rawTags = (state) => {
      for (let number = 1; number <= state.doc.lines; number += 1) {
        const line = state.doc.line(number)
        if (wf.analyzeLine(state, line).raw && /<\/?(?:sup|sub|u|mark)>/u.test(line.text)) return true
      }
      return false
    }
    const loose = (state) => {
      for (let number = 1; number <= state.doc.lines; number += 1) {
        const info = wf.analyzeLine(state, state.doc.line(number))
        if (info.spans.some((span) => span.loose)) return state.doc.line(number).text
      }
      return null
    }
    let operations = 0
    for (let round = 0; round < Number(process.env.WORD_FUZZ_ROUNDS || 80); round += 1) {
      let state = make(pick(docs), { undoable: true })
      const start = state.doc.toString()
      for (let step = 0; step < 25; step += 1) {
        const length = state.doc.length
        const choice = random()
        const at = Math.floor(random() * (length + 1))
        state = select(state, at)
        const previous = state
        const before = plainVisible(state)
        let op = ''
        if (choice < 0.25) {
          op = 'backspace'
          state = apply(state, we.wordBackspace)
          assert.ok(plainVisible(state).length <= before.length, `backspace never adds text: ${show(previous)} -> ${show(state)}`)
        } else if (choice < 0.45) {
          op = 'delete'
          state = apply(state, we.wordDelete)
          assert.ok(plainVisible(state).length <= before.length, `delete never adds text: ${show(previous)} -> ${show(state)}`)
        } else if (choice < 0.65) {
          const char = pick(['x', ' ', 'Q', 'ä'])
          op = `type ${JSON.stringify(char)}`
          state = type(state, char)
          // Either the letter went in as typed (plain Markdown typing next to ambiguous markers) or it
          // added exactly one visible character. A typed space may complete Markdown (`- ` starts a list).
          const caret = previous.selection.main.head
          const asTyped = state.doc.toString() === `${previous.doc.toString().slice(0, caret)}${char}${previous.doc.toString().slice(caret)}`
          if (char !== ' ' && !asTyped) assert.equal(plainVisible(state).length, before.length + 1, `typing adds one visible character: ${show(previous)} -> ${show(state)}`)
        } else if (choice < 0.8) {
          const end = Math.min(state.doc.length, at + 1 + Math.floor(random() * 8))
          state = select(state, at, end)
          const index = Math.floor(random() * 5)
          op = `format ${['sup', 'sub', 'bold', 'italic', 'underline'][index]} ${show(state)}`
          state = apply(state, [sup, sub, bold, italic, underline][index])
          assert.equal(plainVisible(state), before, 'formatting never changes the visible text')
        } else if (choice < 0.9) {
          const end = Math.min(state.doc.length, at + 1 + Math.floor(random() * 10))
          state = select(state, at, end)
          op = `delete selection ${show(state)}`
          const { from, to } = state.selection.main
          state = state.update({ changes: { from, to }, userEvent: 'delete.selection' }).state
          assert.ok(plainVisible(state).length <= before.length, `deleting never adds text: ${show(previous)} -> ${show(state)}`)
        } else if (choice < 0.94) {
          op = 'enter'
          state = apply(state, enter)
        } else if (choice < 0.97) {
          const index = Math.floor(random() * 4)
          op = `arm ${['sup', 'sub', 'bold', 'underline'][index]} and type`
          state = apply(state, [sup, sub, bold, underline][index])
          state = type(state, pick(['ab', 'a b', ' x', '2']))
        } else {
          op = 'paste'
          state = paste(state, pick(['**p**', '<sup>q</sup>', 'r\ns', 'plain']), random() < 0.5)
        }
        operations += 1
        const context = `${op} on ${JSON.stringify(show(previous))} gave ${JSON.stringify(state.doc.toString())}`
        if (!loose(previous)) assert.equal(loose(state), null, `no tangled markers: ${context}`)
        if (!halfTag(previous) && !rawTags(previous)) assert.equal(halfTag(state), null, `no half tag: ${context}`)
        assert.ok(!/<(sup|sub|u|mark)><\/\1>/u.test(state.doc.toString()), `no empty pair: ${context}`)
      }
      for (let index = 0; index < 120; index += 1) state = apply(state, undo)
      assert.equal(state.doc.toString(), start, 'undo restores the start text')
    }
    assert.ok(operations >= 1000)
  })

  // ---- Part 2: the real editor in Chromium ---------------------------------
  const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
  const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
  if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
    console.log('SKIP  browser part (no chromium / playwright-core)')
  } else {
    const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
    const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
    const shots = process.env.FANOTES_SHOT_DIR
    const base = `http://127.0.0.1:${server.httpServer.address().port}/scripts/word-editor-harness/index.html`
    const note = [
      '# Chemie',
      '',
      'Wasser ist H<sub>2</sub>O und die Fläche ist a<sup>2</sup>. Das ist **wichtig** und *betont*,',
      'auch <u>unterstrichen</u>, <mark>markiert</mark>, ~~alt~~, `code` und [ein Link](https://example.org).',
      '',
      '- erster Punkt',
      '- zweiter **Punkt**',
      '',
      '1. eins',
      '2. zwei',
    ].join('\n')
    const open = async (options = {}) => {
      const page = await browser.newPage({ viewport: { width: 960, height: 620 } })
      const errors = []
      page.on('pageerror', (error) => errors.push(String(error)))
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
      const query = new URLSearchParams({ content: options.content ?? note, theme: options.theme ?? 'light', marks: options.marks ? '1' : '0' })
      await page.goto(`${base}?${query}`)
      await page.waitForSelector('.cm-content', { timeout: 60000 }).catch((error) => { throw new Error(`${error.message}\n${errors.join('\n')}`) })
      await page.waitForTimeout(300)
      return { page, errors }
    }
    const visibleText = (page) => page.$eval('.cm-content', (node) => node.innerText)
    /** The heading under the caret keeps a dimmed "# " in Word mode; drop it before looking for hidden markers. */
    const activeHash = (text) => text.replace(/^#{1,6} /gmu, '')
    const MARKERS = /<\/?(?:sup|sub|u|mark)>|\*\*|~~|`|^#|\]\(/mu
    try {
      await test('browser: Word mode shows no Markdown markers, also on the caret line', async () => {
        const { page, errors } = await open()
        let text = await visibleText(page)
        // The heading the caret is on shows its dimmed "#"; every other marker stays hidden.
        const headingLines = text.split('\n').filter((line) => /^#{1,6} /u.test(line))
        assert.ok(headingLines.length <= 1, `at most the caret heading shows its #: ${text}`)
        assert.doesNotMatch(activeHash(text), MARKERS, text)
        assert.match(text, /H2O/u)
        assert.match(text, /• erster Punkt/u, 'bullets are drawn')
        assert.match(text, /1\. eins/u, 'numbers are drawn')
        // Caret into the formatted line: the markers stay hidden.
        await page.click('.cm-content')
        await page.evaluate(() => window.__setSelection(window.__text().indexOf('2</sub>')))
        await page.waitForTimeout(100)
        text = await visibleText(page)
        assert.doesNotMatch(activeHash(text), MARKERS, text)
        const sub = await page.$eval('.cm-live-sub', (node) => getComputedStyle(node).verticalAlign)
        assert.equal(sub, 'sub')
        const sup = await page.$eval('.cm-live-sup', (node) => getComputedStyle(node).verticalAlign)
        assert.equal(sup, 'super')
        assert.equal(await moreRowAttr(page, 'Text tiefgestellt', 'aria-pressed'), 'true', 'the subscript button is pressed in subscript text')
        assert.equal(await moreRowAttr(page, 'Text hochgestellt', 'aria-pressed'), 'false')
        if (shots) await page.screenshot({ path: join(shots, 'word-mode.png') })
        assert.deepEqual(errors, [])
        await page.close()
      })

      await test('browser: Ctrl+Shift+Plus and Ctrl+# raise and lower typed text', async () => {
        const { page, errors } = await open({ content: 'E = mc' })
        await page.click('.cm-content')
        await page.keyboard.press('End')
        await page.keyboard.press('Control+Shift+Equal')
        assert.equal(await moreRowAttr(page, 'Text hochgestellt', 'aria-pressed'), 'true', 'the armed typing mode shows as pressed')
        await page.keyboard.type('2')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc<sup>2</sup>')
        await page.keyboard.type('3')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc<sup>23</sup>', 'typing at the end of the run continues it')
        await page.keyboard.press('Control+Shift+Equal')
        await page.keyboard.type(' und H')
        await page.keyboard.press('Control+#')
        await page.keyboard.type('2')
        await page.keyboard.press('Control+#')
        await page.keyboard.type('O')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc<sup>23</sup> und H<sub>2</sub>O')
        assert.equal(await visibleText(page), 'E = mc23 und H2O')
        // Select "23" and switch it to subscript with the button.
        await page.evaluate(() => window.__setSelection(11, 13))
        await clickMoreRow(page, 'Text tiefgestellt')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc<sub>23</sub> und H<sub>2</sub>O')
        // The menu has exactly one x² and one x₂ row, and none of them lives in the formula section.
        await openMore(page)
        assert.equal(await page.locator('.ftb-popover [aria-label="Text hochgestellt"]').count(), 1)
        assert.equal(await page.locator('.ftb-popover [aria-label="Text tiefgestellt"]').count(), 1)
        assert.equal(await page.locator('.ftb-popover .simple-latex-tools [aria-label="Hochgestellt"], .ftb-popover .simple-latex-tools [aria-label="Tiefgestellt"]').count(), 0)
        await clickMoreRow(page, 'Text hochgestellt')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc<sup>23</sup> und H<sub>2</sub>O')
        await clickMoreRow(page, 'Text tiefgestellt')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc<sub>23</sub> und H<sub>2</sub>O')
        // Arrows step over the hidden tags: from the end of "mc" one press lands behind "2".
        await page.evaluate(() => window.__setSelection(6))
        await page.keyboard.press('ArrowRight')
        assert.equal(await page.evaluate(() => window.__head()), 12, 'one arrow press moves one visible character')
        // Backspace removes the whole run's last letter and never leaves half a tag.
        await page.evaluate(() => window.__setSelection(13))
        await page.keyboard.press('Backspace')
        await page.keyboard.press('Backspace')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc und H<sub>2</sub>O')
        // Both Backspaces are one undo step (as for plain typing).
        await page.keyboard.press('Control+z')
        assert.equal(await page.evaluate(() => window.__text()), 'E = mc<sub>23</sub> und H<sub>2</sub>O', 'undo restores the run exactly')
        assert.deepEqual(errors, [])
        await page.close()
      })

      await test('browser: the ¶ toggle shows the raw Markdown and hides it again', async () => {
        const { page, errors } = await open()
        await clickMoreRow(page, 'Formatierungszeichen anzeigen')
        await page.waitForTimeout(150)
        let text = await visibleText(page)
        for (const marker of ['<sup>', '<sub>', '**', '# Chemie', '- erster', '<u>', '<mark>']) assert.ok(text.includes(marker), `${marker} shows: ${text}`)
        assert.equal(await moreRowAttr(page, 'Formatierungszeichen anzeigen', 'aria-checked'), 'true')
        if (shots) await page.screenshot({ path: join(shots, 'show-formatting-marks.png') })
        await clickMoreRow(page, 'Formatierungszeichen anzeigen')
        await page.waitForTimeout(150)
        text = await visibleText(page)
        assert.doesNotMatch(activeHash(text), MARKERS, text)
        assert.deepEqual(errors, [])
        await page.close()
      })

      await test('browser: Ctrl+B with nothing selected formats the next word; dark theme renders', async () => {
        const { page, errors } = await open({ content: 'Ein Satz', theme: 'dark' })
        await page.click('.cm-content')
        await page.keyboard.press('End')
        await page.keyboard.type(' mit ')
        await page.keyboard.press('Control+b')
        await page.keyboard.type('fettem')
        await page.keyboard.press('Control+b')
        await page.keyboard.type(' Ende')
        assert.equal(await page.evaluate(() => window.__text()), 'Ein Satz mit **fettem** Ende')
        assert.equal(await visibleText(page), 'Ein Satz mit fettem Ende')
        await page.keyboard.press('Control+a')
        await page.keyboard.press('Control+u')
        assert.equal(await page.evaluate(() => window.__text()), '<u>Ein Satz mit **fettem** Ende</u>')
        await page.evaluate(() => window.__setSelection(20))
        await page.waitForTimeout(100)
        if (shots) await page.screenshot({ path: join(shots, 'word-mode-dark-pressed.png') })
        assert.deepEqual(errors, [])
        await page.close()
      })
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
if (failed) process.exit(1)
console.log('word format checks ok')
