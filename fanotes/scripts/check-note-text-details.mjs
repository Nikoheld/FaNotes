// A collapsible block in a text box: found like in the note editor, drawn foldable, and the text around it keeps its lines and offsets.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  const { findNoteTextDetails, blankNoteTextDetails } = await server.ssrLoadModule('/src/lib/noteTextDetails.ts')
  const { NoteTextFieldMarkdown } = await server.ssrLoadModule('/src/components/NoteTextFieldMarkdown.tsx')
  const { findDetailsBlocks } = await server.ssrLoadModule('/src/components/MarkdownEditor.tsx')
  // With the Markdown language, as in the app: that is how the editor knows a block inside a code fence is code.
  const stateOf = (doc) => { const state = EditorState.create({ doc, extensions: [markdown()] }); ensureSyntaxTree(state, doc.length, 5000); return state }
  const render = (text) => renderToStaticMarkup(createElement(NoteTextFieldMarkdown, { text, onToggleTask: () => {}, onOpenLink: () => {} }))
  const text = 'Vor\n\n<details open>\n<summary>**Titel**</summary>\n\nInnen **fett**\n\n- [ ] Aufgabe\n\n</details>\n\nNach'
  const texts = [text, '<details><summary>a</summary>b</details>', '<details>\n<summary>offen', '```\n<details>\n<summary>x</summary>\n</details>\n```', '<details>\n<summary>a</summary>\n<details>\n<summary>b</summary>\nx\n</details>\n</details>\nEnde']
  for (const sample of texts) {
    const pick = (block) => ({ startLine: block.startLine, endLine: block.endLine, summary: block.summary, open: block.open, from: block.from, body: block.body.trim() })
    assert.deepEqual(findNoteTextDetails(sample).map(pick), findDetailsBlocks(stateOf(sample)).map(pick), `the same blocks as in the editor: ${JSON.stringify(sample)}`)
    assert.equal(blankNoteTextDetails(sample, findNoteTextDetails(sample)).length, sample.length, 'offsets stay')
  }
  const html = render(text)
  assert.match(html, /<details[^>]*open=""[^>]*><summary>Titel<\/summary>/u, 'the header shows its title, opened as stored')
  assert.match(html, /<strong[^>]*>.*fett.*<\/strong>/u, 'the text inside is rendered')
  assert.doesNotMatch(html, /&lt;details|&lt;summary/u, 'no tag shows as text')
  assert.ok(html.indexOf('Vor') < html.indexOf('<details') && html.indexOf('</details>') < html.indexOf('Nach'), 'it stands where it was written')
  assert.match(html, new RegExp(`data-md-from="${text.indexOf('Nach')}"`, 'u'), 'the text behind it keeps its offset (click to caret)')
  console.log('note text details: ok')
} finally {
  await server.close()
}
