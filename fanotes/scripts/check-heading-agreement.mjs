// The outline, the heading folds and the handwriting-section order read one heading parser (src/lib/markdownHeadings.ts)
// that must match the headings the editor itself sees (its CodeMirror Markdown syntax tree). An ink section N pairs with
// the Nth heading, so a heading the outline skipped (indented, setext, empty) shifted every later section by one.
// Run: node scripts/check-heading-agreement.mjs
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false }, plugins: [noFileWatcher()] })
try {
  const { parseNoteOutline } = await server.ssrLoadModule('/src/lib/noteOutline.ts')
  const { listHeadings, foldKeysForLines, linesForFoldKeys } = await server.ssrLoadModule('/src/lib/headingFolds.ts')
  const { headingLineForSection, sectionIndexForHeading } = await server.ssrLoadModule('/src/lib/inkSectionMarkdown.ts')
  const { noteMarkdownExtensions } = await server.ssrLoadModule('/src/lib/wordFormat.ts')

  /** The headings of the editor: every heading node of its syntax tree, as [line, level]. */
  const editorHeadings = (text) => {
    const state = EditorState.create({ doc: text, extensions: [markdown({ extensions: noteMarkdownExtensions })] })
    const out = []
    ensureSyntaxTree(state, state.doc.length, 5000).iterate({
      enter(node) {
        const match = /^(?:ATX|Setext)Heading([1-6])$/u.exec(node.name)
        if (match) { out.push([state.doc.lineAt(node.from).number, Number(match[1])]); return false }
        return undefined
      },
    })
    return out
  }

  const docs = {
    plain: '# Eins\n\ntext\n\n## Zwei\n\n### Drei\n',
    indented: '# Eins\n\n  ## Eingerückt\n\n   ### Drei Leerzeichen\n\n    # vier ist Code\n\n## Ende\n',
    setext: 'Titel\n=====\n\ntext\n\nUntertitel\n-----\n\n# ATX\n\nLanger\nTitel\n===\n',
    empty: '# Erste\n\n#\n\n## \n\n# Letzte\n',
    mixed: '# A\n\n```md\n# im code\n```\n\n~~~\n# auch code\n~~~\n\n# C#\n\n## Fertig ##\n\n> # im Zitat\n\n- # in Liste\n\n---\n\n#kein Titel\n',
    crlf: '# A\r\n\r\nText\r\n\r\n  ## B\r\n\r\nC\r\n===\r\n',
  }
  for (const [name, text] of Object.entries(docs)) {
    const expected = editorHeadings(text)
    const outline = parseNoteOutline(text).map((heading) => [heading.line, heading.level])
    const folds = listHeadings(text).map((heading) => [heading.line, heading.level])
    // Same lines for CRLF text: the editor normalises line breaks to one per line.
    assert.deepEqual(outline, expected, `outline vs editor (${name})`)
    assert.deepEqual(folds, expected, `heading folds vs editor (${name})`)
    // Section N of the sheet pairs with the Nth heading, both ways.
    expected.forEach(([line], index) => {
      assert.equal(headingLineForSection(text, index), line, `section ${index} -> heading line (${name})`)
      assert.equal(sectionIndexForHeading(text, line), index, `heading line -> section index (${name})`)
    })
    assert.equal(headingLineForSection(text, expected.length), null)
    const lines = expected.map(([line]) => line)
    assert.deepEqual(linesForFoldKeys(text, foldKeysForLines(text, lines)), lines, `fold keys round trip (${name})`)
  }
  // The shift the old parsers had: an indented / setext / empty heading above makes every later section land on the next heading.
  const shifted = '  ## Eingerückt\n\nText\n\nTitel\n===\n\n#\n\n# Letzte\n'
  assert.equal(headingLineForSection(shifted, 3), 10, 'the 4th section is the 4th heading')
  assert.equal(parseNoteOutline('# a\n\n#\n\n# b')[1].title, '', 'an empty heading keeps its place')
  assert.equal(parseNoteOutline('Titel\n===')[0].title, 'Titel')
  console.log('heading-agreement ok')
} finally {
  await server.close()
}
