// Search and Quick Open without a browser: the order in Quick Open (FN-45), the command palette in another language (FN-46), hits per note (FN-56).
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
try {
  const load = (file) => server.ssrLoadModule(file)

  const nav = await load('/src/lib/workspaceNav.ts')

  // ── FN-45: Quick Open ───────────────────────────────────────────────────
  const first = (paths, query) => nav.rankSwitcherNotes(paths, query)[0].path
  const conflict = 'Fach/Topic 20 (Konflikt 2026-12-20 21-14).md'
  assert.equal(first([conflict, 'Fach/Topic 20.md', 'Fach/Topic 21.md'], 'Topic 21'), 'Fach/Topic 21.md', 'the exact title comes first')
  assert.equal(nav.rankSwitcherNotes([conflict, 'Fach/Topic 20.md'], 'Topic 2').at(-1).path, conflict, 'conflict copies come last')
  assert.equal(first(['A/Topic 20.md', conflict], 'Topic 20 Konflikt'), conflict, 'unless they are asked for')

  // ── FN-46: the palette finds the name on the screen ─────────────────────
  const i18n = await load('/src/i18n.ts')
  const { searchPalette } = await load('/src/lib/paletteSearch.ts')
  await i18n.loadUiTextVariants()
  const commands = ['Lernzeit', 'KI: Karteikarten', 'Karteikarten lernen', 'Einstellungen'].map((label) => ({ label }))
  const search = (query) => searchPalette(commands, query, ({ label }) => ({ group: 'g', names: i18n.uiTextVariants(label), more: '' })).map(({ label }) => label)
  assert.deepEqual(search('Study time'), ['Lernzeit'], 'the English name finds the command')
  assert.deepEqual(search('Einstellungen'), ['Einstellungen'], 'the German one as well')
  assert.deepEqual(search('zzz'), [])

  // ── FN-56: a long note does not fill the results ────────────────────────
  const { searchRows, HITS_PER_NOTE } = await load('/src/lib/searchGroups.ts')
  const hits = [...Array.from({ length: 255 }, () => ({ relativePath: 'Lang.md', title: 'Lang', excerpt: '', matches: 1 })), { relativePath: 'Kurz.md', title: 'Kurz', excerpt: '', matches: 1 }]
  const rows = searchRows(hits, new Set())
  assert.equal(rows.length, HITS_PER_NOTE + 2)
  assert.deepEqual([rows[HITS_PER_NOTE].kind, rows[HITS_PER_NOTE].hidden, rows.at(-1).hit.relativePath], ['more', 255 - HITS_PER_NOTE, 'Kurz.md'])
  assert.equal(searchRows(hits, new Set(['Lang.md'])).length, 256, 'opened: every place')

  const { DocIndex } = await load('/src/lib/docSearch/docIndex.ts')
  const index = new DocIndex()
  const add = (path, pages) => {
    index.setDoc({ path, title: path, kind: 'pdf', fingerprint: '1', modifiedAt: 0, status: 'done', issues: [] })
    for (let page = 1; page <= pages; page += 1) index.addUnit({ id: `${path}#${page}`, path, kind: 'pdf-page', page, source: 'text-layer', text: `${pages > 1 ? 'Kirschbaum '.repeat(5) : 'Ein Kirschbaum und viele andere Dinge '}Seite ${page} von ${path}` })
  }
  add('Dick.pdf', 255); add('Duenn.pdf', 1)
  const found = index.search('kirschbaum')
  assert.ok(found.length === 40 && found.some((hit) => hit.path === 'Duenn.pdf'), 'a long PDF leaves room for the other documents')

  console.log('ui search ok')
} finally {
  await server.close()
}
