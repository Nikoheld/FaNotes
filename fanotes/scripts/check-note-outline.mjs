import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

try {
  const { APP_VERSION } = await server.ssrLoadModule('/src/lib/appVersion.ts')
  const { outlineTagsFromNote, parseNoteOutline, revealDocumentLine } = await server.ssrLoadModule('/src/lib/noteOutline.ts')
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(APP_VERSION, packageJson.version, 'APP_VERSION must be the shipped package.json version')

  const markdown = `<!-- fanotes-tags: klausur, physik -->
# Einleitung

Absatz.

## Aufgabe 1

Text #übung und mehr.
`
  const headings = parseNoteOutline(markdown)
  assert.deepEqual(headings.map((item) => ({ level: item.level, title: item.title, line: item.line })), [
    { level: 1, title: 'Einleitung', line: 2 },
    { level: 2, title: 'Aufgabe 1', line: 6 },
  ])
  const fenced = [
    '# Davor',
    '',
    '```md',
    '# Im Code',
    '```',
    '',
    '# C#',
    '',
    '~~~',
    '# Auch Code',
    '~~~',
    '',
    '## Danach ##',
    '',
    '```',
    '# Versteckt',
  ].join('\n')
  assert.deepEqual(parseNoteOutline(fenced).map((item) => ({ title: item.title, line: item.line })), [
    { title: 'Davor', line: 1 },
    { title: 'C#', line: 7 },
    { title: 'Danach', line: 13 },
  ])

  const tags = outlineTagsFromNote(markdown)
  assert.ok(tags.includes('klausur'))
  assert.ok(tags.includes('physik'))
  assert.ok(tags.includes('übung'))

  // Notes FaNotes writes itself never contribute tags, whatever their JSON or entry texts hold.
  const { collectVaultTags, isSystemNote, parseNoteTags } = await server.ssrLoadModule('/src/lib/noteTags.ts')
  const { emptyCalendarDocument, serializeCalendarMarkdown } = await server.ssrLoadModule('/src/lib/calendarModel.ts')
  const { createHomeworkTask, serializeHomeworkMarkdown } = await server.ssrLoadModule('/src/lib/homeworkStore.ts')
  const calendar = serializeCalendarMarkdown(emptyCalendarDocument())
  const homework = serializeHomeworkMarkdown({ version: 1, tasks: [createHomeworkTask({ title: 'Aufgabe #5 lesen', dueDate: '2026-01-05' })] })
  assert.match(calendar, /"#[0-9a-f]{6}"/iu, 'the calendar store holds colours that look like tags')
  assert.match(homework, /#5/u)
  for (const system of [calendar, homework, calendar.replace(/\n/gu, '\r\n')]) {
    assert.equal(isSystemNote(system), true)
    assert.deepEqual(parseNoteTags(system), [])
  }
  const ordinary = 'Die Marke `<!-- fanotes-homework-v1` steht nur im Satz. #info'
  assert.equal(isSystemNote(ordinary), false)
  assert.deepEqual(collectVaultTags([{ content: calendar }, { content: homework }, { content: ordinary }]), ['info'])

  const doc = {
    lines: 7,
    line(number) {
      const starts = [0, 0, 34, 46, 48, 54, 67]
      return { from: starts[number] ?? 0 }
    },
  }
  assert.deepEqual(revealDocumentLine(doc, 2), { line: 2, from: 34 })
  assert.equal(revealDocumentLine(doc, 0)?.line, 1)
  assert.equal(revealDocumentLine(doc, 99)?.line, 7)
  assert.equal(revealDocumentLine(doc, Number.NaN), null)

  const editor = readFileSync(join(root, 'src', 'components', 'MarkdownEditor.tsx'), 'utf8')
  const inspector = readFileSync(join(root, 'src', 'components', 'RightInspector.tsx'), 'utf8')
  const app = readFileSync(join(root, 'src', 'App.tsx'), 'utf8')
  assert.match(editor, /revealDocumentLine/)
  assert.match(editor, /revealLine:/)
  assert.match(inspector, /parseNoteOutline/)
  assert.match(inspector, /onJumpToLine\?\.\(heading\.line\)/)
  assert.match(app, /commandEditor\(\)\?\.revealLine\(line\)/)

  console.log(JSON.stringify({ version: APP_VERSION, headings: headings.length, tags }))
  console.log('note-outline ok')
} finally {
  await server.close()
}
