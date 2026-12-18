// Text editing edge cases found in the 2026-12-08 bug hunt (note editor and text boxes):
//   1. Rich HTML pasted INTO code (a fenced block or inline code) lands as plain text; it used to bring its own fences/markers.
//   4. Pasting Google Docs / Word HTML keeps paragraphs apart, nested numbered lists nested and a list written inside a list.
//   3. A <details> shown inside a code block stays code (no collapsible widget).
//   2. Tab / Shift+Tab nest numbered list items (and bullets below a numbered item) by the parent's content column.
// Part 1: pure logic (src/lib/listIndent.ts, noteTextFieldKeys). Part 2: the real editor in Chromium (scripts/word-editor-harness).
// Run: node scripts/check-editor-text-hunt.mjs   (FANOTES_SKIP_BROWSER=1 skips part 2)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root,
  appType: 'spa',
  logLevel: 'error',
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-text-hunt-vite-')),
  server: { host: '127.0.0.1', port: 5300 + Math.floor(Math.random() * 90), strictPort: false, fs: { strict: false }, hmr: false },
  plugins: [noFileWatcher()],
})
await server.listen()

let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
}

try {
  const keys = await server.ssrLoadModule('/src/lib/noteTextFieldKeys.ts')
  const caret = (marked) => { const at = marked.indexOf('|'); return [marked.replace('|', ''), at] }
  const tab = (marked, outdent = false) => {
    const [text, at] = caret(marked)
    const edit = keys.indentInTextField(text, at, at, outdent)
    return edit && `${edit.text.slice(0, edit.start)}|${edit.text.slice(edit.end)}`
  }

  await test('Tab on a numbered item nests it under the item above (three columns, restarts at 1)', () => {
    assert.equal(tab('1. a\n2. b|'), '1. a\n   1. b|')
    assert.equal(tab('10. a\n11. b|'), '10. a\n    1. b|')
    assert.equal(tab('1. a\n   1. b\n2. c|'), '1. a\n   1. b\n   2. c|')
  })
  await test('Tab on a bullet below a numbered item nests it too', () => {
    assert.equal(tab('1. a\n- b|'), '1. a\n   - b|')
    assert.equal(tab('- a\n- b|'), '- a\n  - b|')
  })
  await test('Shift+Tab leaves the nested level and keeps the numbering going', () => {
    assert.equal(tab('1. a\n   1. b|', true), '1. a\n2. b|')
    assert.equal(tab('1. a\n   1. b\n   2. c|', true), '1. a\n   1. b\n2. c|')
    assert.equal(tab('- a\n  - b|', true), '- a\n- b|')
  })
  await test('Tab outside lists is not a list move', () => {
    assert.equal(tab('text|'), null)
  })
  await test('list-looking lines inside a fenced code block are not list items (Tab keeps CodeMirror indent)', () => {
    assert.equal(tab('```\n1. a\n2. b|\n```'), '```\n1. a\n  2. b|\n```')
    // A fenced "item" above is not an anchor for the real item below it.
    assert.equal(tab('- a\n```\n- x\n```\n- b|'), '- a\n```\n- x\n```\n  - b|')
  })
  await test('Tab and Shift+Tab renumber the numbered siblings below the moved item', () => {
    assert.equal(tab('1. a\n2. b|\n3. c'), '1. a\n   1. b|\n2. c')
    assert.equal(tab('1. a\n   1. x|\n2. c\n3. d', true), '1. a\n2. x|\n3. c\n4. d')
    // A list that never counted (1. 1. 1.) stays as written.
    assert.equal(tab('1. a\n1. b|\n1. c'), '1. a\n   1. b|\n1. c')
  })

  const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
  const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
  if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
    console.log('SKIP  browser part (no chromium / playwright-core)')
  } else {
    const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
    const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
    const base = `http://127.0.0.1:${server.httpServer.address().port}/scripts/word-editor-harness/index.html`
    const open = async (content, marks = false) => {
      const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
      const errors = []
      page.on('pageerror', (error) => errors.push(String(error)))
      await page.goto(`${base}?${new URLSearchParams({ content, marks: marks ? '1' : '0' })}`)
      await page.waitForSelector('.cm-content', { timeout: 60000 })
      await page.waitForTimeout(300)
      await page.focus('.cm-content')
      return { page, errors }
    }
    const text = (page) => page.evaluate(() => window.__text())
    const paste = (page, html, plain) => page.evaluate(([htmlData, plainData]) => {
      const data = new DataTransfer()
      data.setData('text/html', htmlData)
      data.setData('text/plain', plainData)
      document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, [html, plain])
    try {
      await test('browser: rich HTML pasted into a fenced code block is inserted as plain text', async () => {
        const { page, errors } = await open('```js\nfoo\n```\n')
        await page.evaluate(() => window.__setSelection(9))
        await paste(page, '<pre><code>let a = 1;\nlet b = 2;</code></pre>', 'let a = 1;\nlet b = 2;')
        assert.equal(await text(page), '```js\nfoolet a = 1;\nlet b = 2;\n```\n')
        assert.deepEqual(errors, [])
        await page.close()
      })
      await test('browser: rich HTML pasted into inline code keeps no Markdown markers', async () => {
        const { page } = await open('Ein `x` hier\n')
        await page.evaluate(() => window.__setSelection(6))
        await paste(page, '<p>a <b>fett</b> b</p>', 'a fett b')
        assert.equal(await text(page), 'Ein `xa fett b` hier\n')
        await page.close()
      })
      await test('browser: rich HTML pasted in ordinary text still becomes Markdown', async () => {
        const { page } = await open('Ein Satz.\n')
        await page.evaluate(() => window.__setSelection(0))
        await paste(page, '<p>a <b>fett</b> b</p>', 'a fett b')
        assert.equal(await text(page), 'a **fett** bEin Satz.\n')
        await page.close()
      })
      await test('browser: <details> inside a fenced or indented code block is shown as code, a real one stays a collapsible', async () => {
        const block = '<details>\n<summary>S</summary>\nkörper\n</details>'
        for (const content of [`\`\`\`html\n${block}\n\`\`\`\n\nEnde`, `${block.replace(/^/gmu, '    ')}\n\nEnde`]) {
          const { page } = await open(content)
          await page.evaluate(() => window.__setSelection(0))
          assert.equal(await page.$$eval('.cm-live-details', (nodes) => nodes.length), 0, content)
          assert.match(await page.$eval('.cm-content', (node) => node.innerText), /<details>/u)
          await page.close()
        }
        const { page } = await open(`${block}\n\nEnde`)
        await page.evaluate((at) => window.__setSelection(at), block.length + 4)
        assert.equal(await page.$$eval('.cm-live-details', (nodes) => nodes.length), 1)
        await page.close()
      })
      await test('browser: pasted HTML from Google Docs, Word and nested lists converts with real DOM parsing', async () => {
        const { page } = await open('x')
        const convert = (html) => page.evaluate(async (source) => (await import('/src/lib/htmlToMarkdown.ts')).htmlToMarkdown(source), html)
        // Google Docs wraps all paragraphs in one <b style="font-weight:normal">.
        assert.equal(
          await convert('<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700;">Titel</span></p><p dir="ltr"><span>Zweiter Absatz</span></p></b>'),
          '**Titel**\n\nZweiter Absatz',
        )
        assert.equal(await convert('<b style="font-weight:normal"><h2>Kopf</h2><ul><li>a</li><li>b</li></ul></b>'), '## Kopf\n\n- a\n- b')
        // A bold or italic wrapper around blocks keeps its formatting on each block (Docs' normal-weight wrapper adds none).
        assert.equal(await convert('<b><p>Eins</p><p>Zwei</p></b>'), '**Eins**\n\n**Zwei**')
        assert.equal(await convert('<i><p>Eins</p><ul><li>a</li><li>b</li></ul></i>'), '*Eins*\n\n- *a*\n- *b*')
        assert.equal(await convert('<span style="font-weight:700"><h2>Kopf</h2><p>Text<br>mehr</p><pre>code</pre></span>'), '## Kopf\n\n**Text**  \n**mehr**\n\n```\ncode\n```')
        assert.equal(await convert('<b><p><b>schon</b> fett</p></b>'), '**schon fett**')
        // Word: a second-level item under a numbered item is indented to the content column (three columns).
        const word = (level, marker, text) => `<p style='mso-list:l0 level${level} lfo1'><span style='mso-list:Ignore'>${marker}</span>${text}</p>`
        assert.equal(await convert(word(1, '1.', 'Eins') + word(2, 'a.', 'Unter') + word(1, '2.', 'Zwei')), '1. Eins\n   1. Unter\n1. Zwei')
        assert.equal(await convert(word(1, '&middot;', 'Punkt') + word(2, 'o', 'Tief') + word(3, '&sect;', 'Tiefer')), '- Punkt\n  - Tief\n    - Tiefer')
        assert.equal(await convert(word(1, '1.', 'A') + word(2, '&middot;', 'B') + word(3, '1.', 'C')), '1. A\n   - B\n     1. C')
        // A list written straight inside a list belongs to the item before it; its text must not vanish.
        assert.equal(await convert('<ul><li>a</li><ul><li>tief</li></ul><li>b</li></ul>'), '- a\n  - tief\n- b')
        assert.equal(await convert('<ol><li>a</li><ul><li>tief</li></ul></ol>'), '1. a\n   - tief')
        await page.close()
      })
      await test('browser: code with backticks in a table cell is written with a longer fence and shown whole', async () => {
        const { page } = await open('x')
        const result = await page.evaluate(async () => {
          const dom = await import('/src/lib/markdownTableDom.ts')
          const md = dom.htmlTableToMarkdown('<table><tr><td><code>a`b</code></td><td><code>x</code></td></tr><tr><td><code>``</code></td><td><code>p|q</code></td></tr></table>')
          const shown = (raw) => { const box = document.createElement('div'); dom.renderInlineMarkdown(raw, box, { math: () => undefined }); return Array.from(box.querySelectorAll('code')).map((node) => node.textContent) }
          return { md, a: shown('`` a`b ``'), b: shown('`x` und `y`'), c: shown('``` `` ```'), d: shown('`` `edge ``') }
        })
        assert.equal(result.md, '| `` a`b `` | `x` |\n| --- | --- |\n| ``` `` ``` | `p\\|q` |')
        assert.deepEqual(result.a, ['a`b'])
        assert.deepEqual(result.b, ['x', 'y'])
        assert.deepEqual(result.c, ['``'])
        assert.deepEqual(result.d, ['`edge'])
        await page.close()
      })
      for (const marks of [false, true]) {
        await test(`browser: Tab nests a numbered item, Shift+Tab undoes it (${marks ? 'Markdown' : 'Word'} mode)`, async () => {
          const { page } = await open('1. a\n2. b', marks)
          await page.evaluate(() => window.__setSelection(9))
          await page.keyboard.press('Tab')
          assert.equal(await text(page), '1. a\n   1. b')
          await page.keyboard.press('Shift+Tab')
          assert.equal(await text(page), '1. a\n2. b')
          await page.close()
        })
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('editor-text-hunt ok')
