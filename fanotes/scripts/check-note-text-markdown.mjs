// Regression check for Markdown in keyboard text boxes ("Textfeld").
// Part 1: pure logic and the rendered markup (server render, no browser).
// Part 2: real Chromium via playwright-core: rendered while idle, raw while
//         editing, checkbox toggle, and the export clone shows the rendering.
//         Skipped with FANOTES_SKIP_BROWSER=1 or when no browser exists.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { boxWithKeyboard, openBoxText } from './lib/text-box-keyboard.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  // Worktrees share node_modules/.vite; a server of another one can make this page fail to load. FANOTES_VITE_CACHE=<dir> gives a private cache.
  ...(process.env.FANOTES_VITE_CACHE ? { cacheDir: process.env.FANOTES_VITE_CACHE } : {}),
  root,
  appType: 'spa',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 0), fs: { strict: false } },
})
await server.listen()

// ---- Part 1: logic -------------------------------------------------------
const md = await server.ssrLoadModule('/src/lib/noteTextMarkdown.ts')
assert.equal(md.toggleNoteTextTask('- [ ] eins\n- [x] zwei', 1), '- [x] eins\n- [x] zwei')
assert.equal(md.toggleNoteTextTask('- [ ] eins\n- [x] zwei', 2), '- [ ] eins\n- [ ] zwei')
assert.equal(md.toggleNoteTextTask('Text\n  1. [X] tief', 2), 'Text\n  1. [ ] tief')
assert.equal(md.toggleNoteTextTask('> * [ ] zitiert', 1), '> * [x] zitiert')
assert.equal(md.toggleNoteTextTask('kein [ ] Task', 1), 'kein [ ] Task', 'only list task markers flip')
assert.equal(md.toggleNoteTextTask('- [ ] eins', 5), '- [ ] eins', 'a stale line number is a no-op')
assert.equal(md.openableNoteTextLink('https://example.org/a b'), 'https://example.org/a%20b')
assert.equal(md.openableNoteTextLink('mailto:a@example.org'), 'mailto:a@example.org')
assert.equal(md.openableNoteTextLink('javascript:alert(1)'), null)
assert.equal(md.openableNoteTextLink('file:///etc/passwd'), null)
assert.equal(md.openableNoteTextLink('Notiz.md'), null)

const { NoteTextFieldMarkdown } = await server.ssrLoadModule('/src/components/NoteTextFieldMarkdown.tsx')
const renderRaw = (text) => renderToStaticMarkup(createElement(NoteTextFieldMarkdown, { text, onToggleTask: () => {}, onOpenLink: () => {} }))
// The source markers for click-to-caret are checked on their own below.
const MARKER = /<span data-md-from="(\d+)" data-md-to="(\d+)">([^<]*)<\/span>/gu
const render = (text) => renderRaw(text).replace(MARKER, '$3')

const html = render([
  '# Titel',
  '## Unter',
  'Ein **fetter** und *kursiver* Satz mit `code` und [Link](https://example.org).',
  '',
  '- Punkt',
  '- [ ] offen',
  '- [x] erledigt',
  '',
  '1. eins',
  '2. zwei',
].join('\n'))
assert.match(html, /<h1>Titel<\/h1>/u)
assert.match(html, /<h2>Unter<\/h2>/u)
assert.match(html, /<strong>fetter<\/strong>/u)
assert.match(html, /<em>kursiver<\/em>/u)
assert.match(html, /<code>code<\/code>/u)
assert.match(html, /<a href="https:\/\/example.org\/"[^>]*>Link<\/a>/u)
assert.match(html, /<ul[^>]*>[\s\S]*<li>Punkt<\/li>/u)
assert.match(html, /<ol>[\s\S]*<li>eins<\/li>[\s\S]*<li>zwei<\/li>/u)
assert.match(html, /role="checkbox" aria-checked="false"[^>]*>[\s\S]*offen/u)
assert.match(html, /role="checkbox" aria-checked="true"[^>]*>[\s\S]*erledigt/u)
assert.doesNotMatch(html, /<input/u, 'task boxes are toggle buttons, not disabled inputs')

// Text written before Markdown support keeps its look.
const legacy = render('Zeile eins\nZeile zwei\n    eingerückt\n<b>nicht fett</b> & 3 < 4')
assert.match(legacy, /Zeile eins<br\/>\s*Zeile zwei<br\/>/u, 'a single line break stays a line break')
assert.doesNotMatch(legacy, /<pre/u, 'indentation never makes a code block')
// A box shows the inline HTML tags a note shows (<b> <i> <u> <mark> <sub> <sup> <s>) as styled text; any other tag stays visible text.
assert.match(legacy, /<(strong|b)>nicht fett<\/(strong|b)> &amp; 3 &lt; 4/u, 'a <b> tag is bold, like in a note')
assert.doesNotMatch(render('<script>x</script> <div>y</div>'), /<script|<div/u, 'other raw HTML is never interpreted')
const unsafe = render('[x](javascript:alert(1)) ![bild](https://example.org/a.png)')
assert.doesNotMatch(unsafe, /javascript:/u)
assert.doesNotMatch(unsafe, /<img/u, 'text boxes never load images')

// Click-to-caret: every shown piece of text knows its place in the source.
const caret = await server.ssrLoadModule('/src/lib/noteTextCaret.ts')
/** Source caret for a click in front of `needle[at]`, in the shown piece that holds `needle`. */
const caretIn = (source, needle, at) => {
  for (const [, from, to, shown] of renderRaw(source).matchAll(MARKER)) {
    const text = shown.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
    const index = text.indexOf(needle)
    if (index >= 0) return caret.noteTextSourceCaret(source, Number(from), Number(to), text, index + at)
  }
  assert.fail(`not shown: ${needle}`)
}
const expectCaret = (source, needle, at, before) => {
  const expected = source.indexOf(before)
  assert.ok(expected >= 0, before)
  assert.equal(caretIn(source, needle, at), expected, `caret for ${needle}+${at} in ${JSON.stringify(source)}`)
}
expectCaret('Erste Zeile\nZweite Zeile', 'Zweite', 3, 'ite Z')
expectCaret('Erste Zeile\nZweite Zeile', 'Zweite', 0, 'Zweite')
expectCaret('# Titel\n\nEin **fettes** Wort', 'fettes', 2, 'ttes')
expectCaret('- [ ] offen\n- [x] erledigt', 'erledigt', 2, 'ledigt')
// neither a link address nor an entity name may catch the letters that follow it
assert.equal(caretIn('Ein [Link](https://example.org/Wort) Wort', ' Wort', 3), 'Ein [Link](https://example.org/Wort) Wo'.length)
expectCaret('a\\*b und mehr', 'mehr', 1, 'ehr')
expectCaret('a &lt; b <c> Ende', 'Ende', 2, 'de')
assert.equal(caretIn('x &amp; amp', ' amp', 2), 'x &amp; a'.length)
expectCaret('> eins\n> zwei', 'zwei', 0, 'zwei')
expectCaret('H<sub>2</sub>O ist nass', 'nass', 1, 'ass')
expectCaret('H<sub>23</sub>O', '23', 1, '3</sub>')
expectCaret('Text `code hier` Ende', 'code hier', 5, 'hier')
expectCaret('```js\njs = 1\nzwei\n```', 'zwei', 2, 'ei\n')
expectCaret('> ```\n> eins\n> zwei\n> ```', 'zwei', 0, 'zwei')
assert.match(renderRaw('davor $x^2$ danach'), /<span data-md-from="6" data-md-to="11" data-md-math=""><span class="katex">/u, 'a formula keeps its source range')
assert.match(renderRaw('$$\nx^2\n$$'), /<div data-md-from="0" data-md-to="9" data-md-math="">/u)
console.log('text box markdown logic ok')

// ---- Part 2: browser -----------------------------------------------------
const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('browser part skipped (no chromium / playwright-core)')
  await server.close()
  process.exit(77)
}
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)

const buildPdf = () => {
  const objs = []
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objs[2] = '<< /Type /Pages /Kids [4 0 R] /Count 1 >>'
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  const stream = 'BT /F1 24 Tf 60 760 Td (Seite 1) Tj ET'
  objs[4] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>'
  objs[5] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let out = '%PDF-1.4\n'
  const offsets = []
  for (let i = 1; i < objs.length; i += 1) {
    offsets[i] = out.length
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
const pdfPath = join(mkdtempSync(join(tmpdir(), 'fanotes-text-md-')), 'Markdown.pdf')
writeFileSync(pdfPath, buildPdf())

const address = server.httpServer.address()
const base = `http://127.0.0.1:${address.port}/?web`
const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US' })
const page = await context.newPage()
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(String(error)))
const shot = (name) => process.env.FANOTES_SHOT_DIR ? page.screenshot({ path: join(process.env.FANOTES_SHOT_DIR, name) }) : null
const settle = (ms = 350) => page.waitForTimeout(ms)
const TOOL = 'button.toolbar-button[aria-label="Insert text field"]'
const state = () => page.evaluate(() => {
  const area = document.querySelector('[data-note-text-field]')
  const box = area?.closest('.note-text-field')
  const view = box?.querySelector('.note-text-field-render')
  return {
    value: area?.value,
    focused: Boolean(document.activeElement?.closest('.note-text-field-editor')) || document.activeElement === area,
    selected: box?.classList.contains('is-selected') ?? false,
    rendered: box?.classList.contains('is-rendered') ?? false,
    // What edits the box: the note editor (the textarea only mirrors its text then).
    areaVisible: Boolean(box?.querySelector('.note-text-field-editor .cm-content')?.getClientRects().length),
    viewVisible: view ? getComputedStyle(view).display !== 'none' : false,
    h1: view?.querySelector('h1')?.textContent ?? null,
    strong: view?.querySelector('strong')?.textContent ?? null,
    em: view?.querySelector('em')?.textContent ?? null,
    code: view?.querySelector('code')?.textContent ?? null,
    link: view?.querySelector('a[href]')?.getAttribute('href') ?? null,
    bullets: view?.querySelectorAll('ul > li:not(.note-text-md-task)').length ?? 0,
    numbered: view?.querySelectorAll('ol > li').length ?? 0,
    checks: [...(view?.querySelectorAll('.note-text-md-check') ?? [])].map((node) => node.getAttribute('aria-checked')),
  }
})

try {
  // A development server with an empty cache bundles the dependencies first: more than 30 s on a busy computer.
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  const startupSelector = '.first-run-continue, .pdf-import-button'
  await page.waitForSelector(startupSelector, { timeout: 45_000 }).catch(async () => {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector(startupSelector, { timeout: 90_000 })
  })
  for (let step = 0; step < 6 && await page.locator('.first-run-continue').count(); step += 1) {
    await page.locator('.first-run-continue').first().click()
    await settle(900)
  }
  await page.waitForSelector('button.pdf-import-button', { timeout: 90_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button.pdf-import-button').first().click()])
  await chooser.setFiles(pdfPath)
  await page.waitForSelector('[data-pdf-page="1"]', { timeout: 40_000 })
  await settle(2500)
  // A box opened before the editor has loaded is edited in a plain field; on a busy computer the development server is that slow.
  await page.evaluate(async () => { await (await import('/src/lib/noteTextFieldEditors.ts')).loadNoteTextFieldEditor() })

  await page.locator(TOOL).click()
  await page.waitForSelector('[data-pdf-page="1"]', { timeout: 20_000 })
  const rect = await page.evaluate(() => {
    const r = document.querySelector('[data-pdf-page="1"]').getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  })
  await page.mouse.click(rect.x + rect.w * 0.2, rect.y + rect.h * 0.2)
  await settle()
  const source = '# Titel\nEin **fett** und *kursiv* mit `code` und [Web](https://example.org)\n\n- Punkt\n- [ ] Aufgabe\n\n1. eins\n2. zwei'
  // Entered as one text: the Enter key continues a typed list (check-text-field-markdown.mjs), this check is about the rendering.
  await page.keyboard.insertText(source)
  await settle()
  let now = await state()
  assert.equal(now.value, source, 'the box keeps the raw Markdown')
  assert.equal(now.selected && now.areaVisible && !now.viewVisible, true, 'editing shows the note editor, not the rendering')
  await shot('text-md-editing.png')

  await page.keyboard.press('Escape')
  await settle()
  now = await state()
  assert.equal(now.rendered && now.viewVisible && !now.areaVisible, true, 'a finished box shows the rendering')
  assert.equal(now.h1, 'Titel', 'user text is never run through the UI translator')
  assert.equal(now.strong, 'fett')
  assert.equal(now.em, 'kursiv')
  assert.equal(now.code, 'code')
  assert.equal(now.link, 'https://example.org/')
  assert.equal(now.bullets, 1)
  assert.equal(now.numbered, 2)
  assert.deepEqual(now.checks, ['false'])
  await shot('text-md-rendered.png')

  // ticking the task flips the source, without opening the box for typing
  await page.locator('.note-text-md-check').click()
  await settle()
  now = await state()
  assert.ok(now.value.includes('- [x] Aufgabe'), 'the checkbox writes back to the Markdown')
  assert.deepEqual(now.checks, ['true'])
  assert.equal(now.selected, false, 'a tick does not start an edit')

  // the export clone carries the rendering even while the box is being edited
  /** Where the words stand in the box, in px from its corner. */
  const places = (within) => page.evaluate(([within, words]) => {
    const root = document.querySelector(within)
    const corner = root.closest('.note-text-field').getBoundingClientRect()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const found = {}
    while (walker.nextNode()) {
      const word = words.find((item) => walker.currentNode.data.includes(item))
      if (!word || word in found) continue
      const range = document.createRange()
      const at = walker.currentNode.data.indexOf(word)
      range.setStart(walker.currentNode, at)
      range.setEnd(walker.currentNode, at + word.length)
      const rect = range.getBoundingClientRect()
      found[word] = { x: rect.x - corner.x, y: rect.y - corner.y }
    }
    return found
  }, [within, ['Titel', 'fett', 'Punkt', 'Aufgabe', 'eins', 'zwei']])
  const atRest = await places('.note-text-field-render')
  await page.locator('.note-text-field-render h1').click()
  await settle()
  // The caret's own line shows its Markdown signs, as in a note; the others stand exactly where they stood.
  await page.keyboard.press('Control+End')
  await settle()
  const whileOpen = await places('.note-text-field-editor .cm-content')
  for (const [word, place] of Object.entries(atRest)) {
    assert.ok(whileOpen[word], `"${word}" is shown while editing`)
    assert.ok(Math.abs(whileOpen[word].x - place.x) <= 3 && Math.abs(whileOpen[word].y - place.y) <= 3, `"${word}" does not move when the box opens: ${JSON.stringify(place)} -> ${JSON.stringify(whileOpen[word])}`)
  }
  assert.equal(Object.keys(atRest).length, 6, JSON.stringify(atRest))
  now = await state()
  assert.equal(now.selected && now.focused && now.areaVisible, true, 'a click on the text opens the editor')
  const exported = await page.evaluate(async () => {
    const { snapshotCloneForCheck } = await import('/src/lib/canvasSnapshot.ts')
    const clone = snapshotCloneForCheck(document.querySelector('.note-text-field'))
    const view = clone.querySelector('.note-text-field-render')
    return {
      raw: clone.textContent.includes('# Titel'),
      textarea: clone.querySelector('textarea, [data-note-text-field], .cm-editor') !== null,
      view: view?.style.display ?? null,
      h1: clone.querySelector('h1')?.textContent ?? null,
      strong: clone.querySelector('strong')?.style.fontWeight ?? null,
      bullet: clone.querySelector('ul > li:not(.note-text-md-task)')?.style.listStyleType ?? null,
      task: clone.querySelector('li.note-text-md-task')?.style.listStyleType ?? null,
    }
  })
  assert.equal(exported.raw, false, 'the export never shows the raw Markdown')
  assert.equal(exported.view, 'block')
  assert.equal(exported.h1, 'Titel')
  assert.equal(exported.strong, '750', 'bold has the weight of bold in a note')
  assert.equal(exported.bullet, 'disc')
  assert.equal(exported.task, 'none')

  // a click puts the caret where the text was clicked, not at the end
  const clickable = [
    '# Grosser Titel',
    'Ein **fettes** Wort und noch einiges mehr',
    'Zweite Zeile mit [Link](https://example.org) dahinter',
    '',
    '- [x] Aufgabe',
    '',
    '$x^2 + y^2$',
    '',
    'Schluss',
  ].join('\n')
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(clickable)
  assert.equal(await openBoxText(page), clickable, 'the whole text was replaced')
  await page.keyboard.press('Escape')
  await settle()
  /** Viewport point in front of `needle[at]` in the rendered box. */
  const pointOf = (needle, at) => page.evaluate(([needle, at]) => {
    const view = document.querySelector('.note-text-field-render')
    const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.textContent.indexOf(needle)
      if (index < 0) continue
      const range = document.createRange()
      range.setStart(node, index + at)
      range.setEnd(node, index + at + 1)
      const rect = range.getBoundingClientRect()
      return { x: rect.left + 1, y: rect.top + rect.height / 2 }
    }
    return null
  }, [needle, at])
  const clickCaret = async (point) => {
    assert.ok(point, 'the clicked text is shown')
    await page.mouse.click(point.x, point.y)
    await settle()
    const result = await boxWithKeyboard(page)
    assert.equal(result?.where, 'editor', 'the click opens the editor')
    assert.equal(result.from, result.to, 'a plain caret, nothing selected')
    await page.keyboard.press('Escape')
    await settle()
    return result.from
  }
  const checkClicks = async (label) => {
    for (const [needle, at, before] of [
      ['Grosser Titel', 8, 'Titel'],
      ['fettes', 3, 'tes**'],
      ['einiges', 0, 'einiges'],
      ['Zweite', 2, 'eite'],
      ['dahinter', 5, 'ter\n'],
      ['Aufgabe', 3, 'gabe'],
      ['Schluss', 4, 'uss'],
    ]) {
      assert.equal(await clickCaret(await pointOf(needle, at)), clickable.indexOf(before), `${label}: caret in ${needle}`)
    }
  }
  await checkClicks('100 %')
  // beside the end of a line: the caret goes to the end of that line
  const lineEnd = await pointOf('Aufgabe', 6)
  const box = await page.locator('.note-text-field-render').boundingBox()
  assert.equal(await clickCaret({ x: box.x + box.width - 24, y: lineEnd.y }), clickable.indexOf('Aufgabe') + 'Aufgabe'.length, 'blank space right of a line')
  const formula = await page.locator('.note-text-field-render .katex-html').boundingBox()
  assert.equal(await clickCaret({ x: formula.x + 2, y: formula.y + formula.height / 2 }), clickable.indexOf('$x'), 'left half of a formula')
  assert.equal(await clickCaret({ x: formula.x + formula.width - 2, y: formula.y + formula.height / 2 }), clickable.indexOf('2$') + 2, 'right half of a formula')
  // zoomed sheet
  const widthBefore = box.width
  // The middle of the box: its top may have scrolled under the toolbar, and the wheel zooms only over the sheet.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -240)
  await page.keyboard.up('Control')
  // The sheet has grown and stays at one width; on a busy computer that takes longer than any fixed pause.
  await page.waitForFunction((before) => {
    const width = document.querySelector('.note-text-field-render').getBoundingClientRect().width
    const last = window.__zoomWidth
    if (last?.width !== width) { window.__zoomWidth = { width, since: performance.now() }; return false }
    return width > before * 1.05 && performance.now() - last.since > 800
  }, widthBefore, { timeout: 20_000, polling: 100 }).catch(() => undefined)
  const zoomed = await page.locator('.note-text-field-render').boundingBox()
  assert.ok(zoomed.width > widthBefore * 1.05, `the sheet zoomed in (${widthBefore} -> ${zoomed.width})`)
  await page.locator('.note-text-field-render').scrollIntoViewIfNeeded()
  await settle()
  await checkClicks('zoomed')

  // a reload keeps the Markdown and shows it rendered
  await settle(1500)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.file-tree__entry-button', { timeout: 90_000 })
  await page.locator('.file-tree__entry-button', { hasText: 'Markdown' }).first().click()
  await page.waitForSelector('.note-text-field-render h1', { timeout: 60_000 })
  await settle(800)
  now = await state()
  assert.equal(now.rendered, true)
  assert.deepEqual(now.checks, ['true'], 'the ticked task survives a reload')
  assert.deepEqual(pageErrors, [], 'no page errors')
  console.log('text box markdown browser check ok')
} catch (error) {
  await shot('text-md-failure.png')
  throw error
} finally {
  await browser.close()
  await server.close()
}
