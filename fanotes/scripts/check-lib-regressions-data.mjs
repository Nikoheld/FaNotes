// Regression checks for the old-code review of lib (chunk 2): section titles, homework titles, add-on versions,
// outline parsing, the personal ink store cap and the PDF painter's failure path. Synthetic data only.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const unhandled = []
process.on('unhandledRejection', (reason) => unhandled.push(reason))
try {
  // --- inkSections: a title cut at 120 UTF-16 units must not end in half an emoji ---
  const sections = await server.ssrLoadModule('/src/lib/inkSections.ts')
  const emojiTitle = `${'a'.repeat(119)}\u{1F600}`
  assert.ok(sections.readSectionTitle(emojiTitle).isWellFormed(), 'readSectionTitle keeps surrogate pairs whole')
  const band = {
    id: 's1', parentId: null, left: 0, width: 1, top: sections.sectionPoint(0, 0.1), bodyTop: sections.sectionPoint(0, 0.2),
    collapsed: false, title: emojiTitle, hidden: null,
  }
  const saved = sections.serializeSections([band])
  assert.ok(saved[0].title.isWellFormed(), 'serialized title is well-formed UTF-16')
  assert.ok(JSON.stringify(saved).length > 0)

  // --- homeworkStore: an over-long title is cut, never dropped (the next save used to erase the task) ---
  const hw = await server.ssrLoadModule('/src/lib/homeworkStore.ts')
  const task = hw.createHomeworkTask({ title: 'Mathe', id: 't1' })
  const text = hw.serializeHomeworkMarkdown({ version: 1, tasks: [task] }).replace('"Mathe"', JSON.stringify('x'.repeat(300)))
  const loaded = hw.loadHomeworkMarkdown(text)
  assert.equal(loaded.ok, true)
  assert.equal(loaded.document.tasks.length, 1, 'task with a 300 character title survives a load')
  assert.equal(loaded.document.tasks[0].title.length, 240)
  const kept = hw.serializeHomeworkMarkdown({ version: 1, tasks: [{ ...task, title: 'y'.repeat(500) }] })
  assert.equal(hw.parseHomeworkMarkdown(kept).tasks.length, 1, 'serialize keeps a task with an over-long title')
  assert.equal(hw.parseHomeworkMarkdown(kept).tasks[0].title, 'y'.repeat(240))
  assert.equal(hw.loadHomeworkMarkdown(hw.serializeHomeworkMarkdown({ version: 1, tasks: [{ ...task, title: '   ' }] })).document.tasks.length, 0, 'a blank title is still no task')

  // --- add-on manifest: pre-release order and silent truncation ---
  const manifest = await server.ssrLoadModule('/src/lib/addons/manifest.ts')
  const cmp = manifest.compareAddonVersions
  assert.equal(cmp('1.0.0-beta.2', '1.0.0-beta.1'), 1, 'beta.2 is newer than beta.1')
  assert.equal(cmp('1.0.0-rc.10', '1.0.0-rc.2'), 1, 'numeric identifiers compare as numbers')
  assert.equal(cmp('1.0.0-alpha', '1.0.0-beta'), -1, 'alpha before beta')
  assert.equal(cmp('1.0.0-beta', '1.0.0-beta.1'), -1, 'a shorter pre-release sorts first')
  assert.equal(cmp('1.0.0-beta.1', '1.0.0-beta.1'), 0)
  assert.equal(cmp('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(cmp('1.2', '1.2.0'), 0)
  assert.equal(cmp('1.10.0', '1.9.0'), 1)
  const good = { id: 'demo', name: 'Demo', version: '1.0.0', description: 'd', author: 'a', permissions: [] }
  assert.deepEqual(manifest.parseAddonManifest(good).errors, [])
  assert.ok(manifest.parseAddonManifest({ ...good, id: 'a'.repeat(70) }).errors.length > 0, 'a 70 character id is rejected, not cut to 64')

  // --- noteOutline: no quadratic backtracking, no blank headings ---
  const outline = await server.ssrLoadModule('/src/lib/noteOutline.ts')
  assert.deepEqual(outline.parseNoteOutline('# Title ##\n## C# intro #\n#### a b  \n#  \n#\n# #\n#hash\n```\n# no\n```'), [
    { level: 1, title: 'Title', line: 1 },
    { level: 2, title: 'C# intro', line: 2 },
    { level: 4, title: 'a b', line: 3 },
    { level: 1, title: '#', line: 6 },
  ], 'outline titles; a heading with a blank title is not listed')
  const started = performance.now()
  outline.parseNoteOutline(`# a${' '.repeat(40_000)}b`)
  assert.ok(performance.now() - started < 400, `a heading with a long run of spaces parses in linear time (${(performance.now() - started).toFixed(0)} ms)`)

  // --- inkPersonalStore: re-saving known ids must not push out older samples ---
  const store = await server.ssrLoadModule('/src/lib/inkPersonalStore.ts')
  const sample = (id, createdAt) => ({ id, createdAt })
  const existing = Array.from({ length: store.MAX_INK_LINE_SAMPLES }, (_, index) => sample(`line-${String(index).padStart(5, '0')}`, `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.${String(index).padStart(4, '0')}Z`))
  existing.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  assert.deepEqual(store.inkLineSamplesToDrop(existing, [sample(existing[5].id, '2026-02-01T00:00:00Z')]), [], 'an update of a stored line frees no room')
  assert.deepEqual(store.inkLineSamplesToDrop(existing, [sample('new-line-1', '2026-02-01T00:00:00Z')]), [existing[0].id], 'one new line drops the oldest one')
  assert.deepEqual(store.inkLineSamplesToDrop(existing, [sample('new-line-1', 'x'), sample('new-line-1', 'y')]), [existing[0].id], 'the same new id twice counts once')
  assert.deepEqual(store.inkLineSamplesToDrop(existing.slice(0, 10), [sample('new-line-1', 'x')]), [], 'below the cap nothing is dropped')

  // --- pdfPagePainter: a throwing paint job must neither leak an unhandled rejection nor block the next paint ---
  globalThis.window = { devicePixelRatio: 1 }
  const painterModule = await server.ssrLoadModule('/src/lib/pdfPagePainter.ts')
  const makeCanvas = () => {
    const context = { setTransform() {}, fillRect() {}, putImageData() {}, imageSmoothingEnabled: true, imageSmoothingQuality: 'low' }
    return { style: {}, width: 0, height: 0, getContext: () => context }
  }
  const host = { clientWidth: 600, closest: () => null, style: {}, classList: { contains: () => false }, parentElement: null }
  let viewportCalls = 0
  let renders = 0
  const page = {
    rotate: 0,
    getViewport: ({ scale }) => {
      viewportCalls += 1
      // Call 1 is the natural size of paint #1, call 2 is inside its job: the page object died there.
      if (viewportCalls === 2) throw new Error('page destroyed')
      return { width: 600 * scale, height: 800 * scale }
    },
    render: () => { renders += 1; return { promise: Promise.resolve(), cancel() {} } },
  }
  const painter = painterModule.createPdfPagePainter({
    host, label: 'check', base: [makeCanvas(), makeCanvas()], detail: [makeCanvas(), makeCanvas()],
  })
  const originalError = console.error
  console.error = () => {}
  try {
    painter.setPage(page, 0)
    await painter.paint()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(unhandled.length, 0, 'a failing paint job is handled')
    assert.equal(renders, 0)
    await painter.paint()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(renders, 1, 'the next paint of the same page box is not blocked by the failed one')
  } finally {
    console.error = originalError
    painter.dispose()
  }
  console.log('lib data regression checks passed')
} finally {
  await server.close()
}
