// Synthetic data only: `lesson` and unknown task fields survive load, edit, complete and save.
import { describe, expect, it } from 'vitest'
import { loadHomework, serializeHomework } from '../src/vault/files'
import { prepareTask, setTaskDone, upsertTask } from '../src/vault/tasks'

const LESSON = '{"subject":"Mathematik","start":"2026-12-14T08:00","key":"opaque-key-1"}'
const task = (extra: string) => `{"id":"t1","title":"Aufgaben","notes":"","subject":"Mathematik","dueDate":"2026-12-14","dueTime":null,"done":false,"kind":"homework","priority":"normal","createdAt":"c","updatedAt":"u"${extra}}`
const note = (body: string) => `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n{"version":1,"tasks":[${body}]}\n-->\n`

describe('task lesson round trip', () => {
  it('keeps lesson and unknown fields through edit, complete and save', () => {
    const loaded = loadHomework(note(task(`,"lesson":${LESSON},"futureField":{"a":[1,"x>y"],"b":null}`)))!
    expect(loaded.tasks[0].lesson).toEqual({ subject: 'Mathematik', start: '2026-12-14T08:00', key: 'opaque-key-1' })
    const input = prepareTask({ title: 'Neuer Titel', subject: 'Mathematik', dueDate: '2026-12-14' })!
    const edited = upsertTask(loaded, input, 't1', '2026-12-11T10:00:00.000Z')
    const done = setTaskDone(edited, 't1', true, '2026-12-11T11:00:00.000Z')
    const saved = serializeHomework(done)
    expect(saved).toContain(`"lesson":${LESSON}`)
    expect(saved).toContain('"futureField":{"a":[1,"x\\u003ey"],"b":null}')
    expect(saved).not.toContain('x>y')
    const again = loadHomework(saved)!.tasks[0]
    expect(again.title).toBe('Neuer Titel')
    expect(again.done).toBe(true)
    expect(again.lesson).toEqual(loaded.tasks[0].lesson)
    expect(again.extra).toEqual({ futureField: { a: [1, 'x>y'], b: null } })
    expect(serializeHomework(loadHomework(saved)!)).toBe(saved)
  })

  it('ignores a malformed lesson without crashing and without losing it', () => {
    for (const bad of ['"x"', '5', 'null', '[]', '{}', '{"subject":1,"start":"2026-12-14T08:00"}', '{"subject":"M","start":"morgen"}', '{"subject":"M","start":"2026-12-14T08:00","key":7}']) {
      const loaded = loadHomework(note(task(`,"lesson":${bad}`)))!
      expect(loaded.tasks[0].lesson ?? null).toBeNull()
      const saved = serializeHomework(loaded)
      expect(loadHomework(saved)!.tasks[0].title).toBe('Aufgaben')
      expect(saved).toContain(`"lesson":${bad}`)
    }
  })

  it('writes tasks without lesson exactly as before', () => {
    const plain = task('')
    const loaded = loadHomework(note(plain))!
    expect(loaded.tasks[0].lesson ?? null).toBeNull()
    expect(loaded.tasks[0].extra).toBeUndefined()
    expect(serializeHomework(loaded)).toContain(plain)
  })

  it('escapes comment enders in lesson strings so the note stays readable', () => {
    const loaded = loadHomework(note(task(''), ))!
    const withLesson = { ...loaded, tasks: [{ ...loaded.tasks[0], lesson: { subject: 'A --> B >', start: '2026-12-14T08:00', key: 'x-->y' } }] }
    const saved = serializeHomework(withLesson)
    expect(saved.split('-->').length - 1).toBe(1)
    const again = loadHomework(saved)!.tasks[0]
    expect(again.lesson).toEqual({ subject: 'A --> B >', start: '2026-12-14T08:00', key: 'x-->y' })
    expect(serializeHomework(loadHomework(saved)!)).toBe(saved)
  })
})
