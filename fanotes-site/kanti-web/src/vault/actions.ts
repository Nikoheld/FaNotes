// The changes the forms make to the student's own data. Each one reads the file's current content,
// applies the change to it and writes it back with the conflict rule of the vault client (re-read and
// re-apply on a stale rejection, never overwrite a newer remote version). The returned promise resolves to
// whether the change was saved; a failure is reported through `onFailure` and the page keeps its old data.
import type { VaultBackend } from './backend'
import { VaultError } from './client'
import { editManaged } from './managed'
import {
  CALENDAR_NOTE_PATH, GRADE_BOOK_PATH, HIDDEN_PATH, HOMEWORK_NOTE_PATH, HYPOTHETICAL_PATH, PLANNED_PATH,
  bytesOf, isUnreadableJsonObject, loadCalendar, loadHomework, newId, parseGradeBook, parseHiddenLessons, parseHypothetical, parsePlannedAbsences,
  serializeCalendar, serializeGradeBook, serializeHiddenLessons, serializeHomework, serializeHypothetical, serializePlannedAbsences, slotVaultPath, textOf,
  type CalendarDocument, type CalendarEvent, type CollectiveGrade, type GradeAdjustment, type GradeBook, type HomeworkDocument, type OwnGrade,
} from './files'
import { canonicalSchool, claimListSchool, LIST_PATHS, listPath, recordedListSchool } from './listOwner'
import { addExam, deleteEvent, saveOccurrence, skipOccurrence, type EventSession } from './calendar'
import type { OwnData } from './own'
import { hideOnce, hideSeries, planAbsence } from './school'
import { appendSchoolAssignment, deleteTask, prepareTask, setTaskDone, upsertTask, type TaskInput, type TaskSession } from './tasks'
import { saveCollectiveGrade, saveGradeAdjustment, saveMark, type CollectiveSession } from './gradeBook'
import type { FormSession, SaveProblem } from './edits'
import type { AgendaEvent } from '../types'

/** `school`: the shown connection's school (see listOwner.ts); it decides where the first slot's lists are. */
export interface ActionContext { slot: string | null; school?: string; onFailure?: (problem: unknown) => void }

export interface OwnActions {
  /** Changes can be written (the vault is open). */
  writable: boolean
  /** The school files of the shown connection can be written (it has a slot). */
  schoolWritable: boolean
  /** `session` (here and below): the open form's own, so that only what was changed in it is written. */
  saveOwnGrade: (grade: OwnGrade, session?: FormSession<OwnGrade>) => Promise<boolean>
  deleteOwnGrade: (id: string) => Promise<boolean>
  saveCollective: (grade: CollectiveGrade, session?: CollectiveSession) => Promise<boolean>
  deleteCollective: (id: string) => Promise<boolean>
  saveAdjustment: (adjustment: GradeAdjustment, session?: FormSession<GradeAdjustment>) => Promise<boolean>
  restoreAdjustment: (targetId: string) => Promise<boolean>
  archiveCourse: (courseId: string) => Promise<boolean>
  restoreCourse: (courseId: string) => Promise<boolean>
  /** `id`: the form's own, so that saving it twice adds it once. */
  addHypothetical: (courseId: string, title: string, mark: number, weight: number, id?: string) => Promise<boolean>
  removeHypothetical: (id: string) => Promise<boolean>
  hideLesson: (event: AgendaEvent, mode: 'once' | 'series') => Promise<boolean>
  showLesson: (ruleId: string) => Promise<boolean>
  planAbsence: (event: AgendaEvent) => Promise<boolean>
  unplanAbsence: (id: string) => Promise<boolean>
  saveTask: (input: Parameters<typeof prepareTask>[0], id?: string | null, session?: TaskSession) => Promise<boolean>
  deleteTask: (id: string) => Promise<boolean>
  setTaskDone: (id: string, done: boolean) => Promise<boolean>
  /** Copies a school assignment into the own tasks. Resolves to 'added', 'exists' or 'failed'. */
  addSchoolHomework: (homework: { title: string; courseName: string; dueDate: string; description: string }) => Promise<'added' | 'exists' | 'failed'>
  /** `detachedId`: the id a day gets that is detached from its series. */
  saveEvent: (event: CalendarEvent, occurrenceKey: string | null, detachedId?: string, session?: EventSession) => Promise<boolean>
  deleteEvent: (id: string) => Promise<boolean>
  skipOccurrence: (id: string, day: string) => Promise<boolean>
  /** Copies a school exam into the "Schule" calendar. Resolves to 'added', 'exists' or 'failed'. */
  addExam: (exam: { id: string; title: string; start: string; end: string; room: string; comment: string }) => Promise<'added' | 'exists' | 'failed'>
}

const UNREADABLE = 'unreadable'

type Apply = (backend: VaultBackend, path: string, change: (text: string | null) => string | null) => Promise<string | null>

const plain: Apply = async (backend, path, change) => {
  const result = await backend.update(path, (current) => {
    const next = change(textOf(current))
    return next === null ? null : bytesOf(next)
  })
  return result && textOf(result.bytes)
}

export const createOwnActions = (getBackend: () => VaultBackend | null, setOwn: (own: OwnData) => void, getOwn: () => OwnData, context: ActionContext = { slot: null }): OwnActions => {
  const fail = (problem: unknown) => { context.onFailure?.(problem) }
  const need = (): VaultBackend => {
    const backend = getBackend()
    if (!backend) throw new VaultError('unavailable', 'The vault is not open.')
    return backend
  }
  const schoolPath = (path: string): string => {
    if (context.slot === null) throw new VaultError('failed', 'This connection has no own data here.')
    return slotVaultPath(context.slot, path)
  }
  /** Where `path` is written right now: the first slot's lists are those of one school (listOwner.ts). */
  const targetOf = async (backend: VaultBackend, path: string): Promise<string> => {
    const school = context.slot === '' ? context.school || '' : ''
    if (!school || !LIST_PATHS.includes(path)) return path
    await backend.sync?.()
    const mine = await canonicalSchool(backend, school)
    await claimListSchool(backend, mine)
    return listPath('', mine, path, await recordedListSchool(backend))
  }
  const run = async (task: () => Promise<void>): Promise<boolean> => {
    try { await task(); return true } catch (problem) { fail(problem); return false }
  }

  /**
   * Reads `path`, applies `op` to the parsed fresh content, writes it, and shows what was written. `write` gets the
   * file's fresh text too. An `op` that returns null writes nothing and shows the fresh content. `apply` is how the
   * text is read and written: a plain file, or the task list and calendar wherever they live (managed.ts).
   */
  const edit = async <T>(path: string, read: (text: string | null) => T, write: (value: T, previous: string | null) => string, op: (value: T) => T | null, show: (own: OwnData, value: T) => OwnData, apply = plain) => {
    let unchanged = null as T | null
    const backend = need()
    const written = await apply(backend, await targetOf(backend, path), (text) => {
      const value = read(text)
      const next = op(value)
      unchanged = next === null ? value : null
      return next === null ? null : write(next, text)
    })
    if (written !== null) setOwn(show(getOwn(), read(written)))
    else if (unchanged !== null) setOwn(show(getOwn(), unchanged))
  }
  /** A school file that exists but does not parse is never rewritten from an empty default (as for homework and calendar). */
  const strict = <T>(read: (text: string | null) => T) => (text: string | null): T => {
    if (isUnreadableJsonObject(text)) throw new VaultError('corrupt', UNREADABLE)
    return read(text)
  }
  const editBook = (op: (book: GradeBook) => GradeBook | null) => edit(schoolPath(GRADE_BOOK_PATH), strict(parseGradeBook), serializeGradeBook, op, (own, book) => ({ ...own, book }))
  const editHomework = (op: (document: HomeworkDocument) => HomeworkDocument | null) => {
    let skipped = false
    return edit(
      HOMEWORK_NOTE_PATH,
      (text) => { const loaded = loadHomework(text); if (!loaded) throw new VaultError('corrupt', UNREADABLE); return loaded },
      serializeHomework,
      (document) => { const next = op(document); skipped = next === null; return next },
      (own, document) => ({ ...own, tasks: document.tasks, tasksReadable: true }),
      editManaged,
    ).then(() => skipped)
  }
  const editCalendar = (op: (document: CalendarDocument) => CalendarDocument | null) => edit(
    CALENDAR_NOTE_PATH,
    (text) => { const loaded = loadCalendar(text); if (!loaded) throw new VaultError('corrupt', UNREADABLE); return loaded },
    serializeCalendar,
    op,
    (own, calendar) => ({ ...own, calendar, calendarReadable: true }),
    editManaged,
  )
  const now = () => new Date().toISOString()

  /**
   * A form's save. `op` may say that it cannot write: then nothing is written, the page shows the file as it is now,
   * and the save fails with the reason. After "deleted elsewhere" the form's next save adds the entry back.
   */
  const save = <T>(editFile: (op: (value: T) => T | null) => Promise<unknown>, op: (value: T) => T | SaveProblem | null, session?: { addBack: boolean }): Promise<boolean> => run(async () => {
    let problem = null as SaveProblem | null
    await editFile((value) => {
      const next = op(value)
      problem = typeof next === 'string' ? next as SaveProblem : null
      return problem ? null : next as T | null
    })
    if (!problem) return
    if (problem === 'gone' && session) session.addBack = true
    throw new VaultError(problem, problem === 'gone' ? 'The entry was deleted elsewhere. Nothing was written.' : 'The calendar was deleted elsewhere. Nothing was written.')
  })

  return {
    writable: getBackend() !== null,
    schoolWritable: getBackend() !== null && context.slot !== null,
    saveOwnGrade: (grade, session) => save(editBook, (book) => saveMark(book, grade, session), session),
    deleteOwnGrade: (id) => run(() => editBook((book) => ({ ...book, own: book.own.filter((item) => item.id !== id) }))),
    saveCollective: (grade, session) => save(editBook, (book) => saveCollectiveGrade(book, grade, session), session),
    deleteCollective: (id) => run(() => editBook((book) => ({ ...book, collective: book.collective.filter((item) => item.id !== id) }))),
    saveAdjustment: (adjustment, session) => save(editBook, (book) => saveGradeAdjustment(book, adjustment, session)),
    restoreAdjustment: (targetId) => run(() => editBook((book) => ({ ...book, adjustments: book.adjustments.filter((item) => item.targetId !== targetId) }))),
    archiveCourse: (courseId) => run(() => editBook((book) => ({ ...book, archivedCourseIds: [...new Set([...book.archivedCourseIds, courseId])] }))),
    restoreCourse: (courseId) => run(() => editBook((book) => ({ ...book, archivedCourseIds: book.archivedCourseIds.filter((id) => id !== courseId) }))),
    addHypothetical: (courseId, title, mark, weight, id = newId()) => run(() => edit(schoolPath(HYPOTHETICAL_PATH), strict(parseHypothetical), serializeHypothetical,
      (grades) => [...grades.filter((grade) => grade.id !== id), { id, courseId, title: title.trim(), mark, weight }], (own, hypothetical) => ({ ...own, hypothetical }))),
    removeHypothetical: (id) => run(() => edit(schoolPath(HYPOTHETICAL_PATH), strict(parseHypothetical), serializeHypothetical,
      (grades) => grades.filter((grade) => grade.id !== id), (own, hypothetical) => ({ ...own, hypothetical }))),
    hideLesson: (event, mode) => run(() => edit(schoolPath(HIDDEN_PATH), strict(parseHiddenLessons), serializeHiddenLessons,
      (rules) => (mode === 'once' ? hideOnce(event, rules) : hideSeries(event, rules)), (own, hidden) => ({ ...own, hidden }))),
    showLesson: (ruleId) => run(() => edit(schoolPath(HIDDEN_PATH), strict(parseHiddenLessons), serializeHiddenLessons,
      (rules) => rules.filter((rule) => rule.id !== ruleId), (own, hidden) => ({ ...own, hidden }))),
    planAbsence: (event) => run(() => edit(schoolPath(PLANNED_PATH), strict(parsePlannedAbsences), serializePlannedAbsences,
      (items) => planAbsence(event, items), (own, planned) => ({ ...own, planned }))),
    unplanAbsence: (id) => run(() => edit(schoolPath(PLANNED_PATH), strict(parsePlannedAbsences), serializePlannedAbsences,
      (items) => items.filter((item) => item.id !== id), (own, planned) => ({ ...own, planned }))),
    saveTask: (input, id = null, session) => {
      const prepared = prepareTask(input)
      if (!prepared) return Promise.resolve(false)
      return save(editHomework, (document) => upsertTask(document, prepared as TaskInput, id, now(), session), session)
    },
    deleteTask: (id) => run(async () => { await editHomework((document) => deleteTask(document, id, now())) }),
    // A tick that is there already (its first answer was lost, or another device set it) writes nothing.
    setTaskDone: (id, done) => run(async () => { await editHomework((document) => (document.tasks.find((task) => task.id === id)?.done === done ? null : setTaskDone(document, id, done, now()))) }),
    addSchoolHomework: async (homework) => {
      let result: 'added' | 'exists' | 'failed' = 'failed'
      const ok = await run(async () => {
        const skipped = await editHomework((document) => appendSchoolAssignment(document, {
          title: homework.title, subject: homework.courseName, dueDate: /^\d{4}-\d{2}-\d{2}$/u.test(homework.dueDate) ? homework.dueDate : swissToIso(homework.dueDate), notes: homework.description,
        }, `schulnetz-${newId()}`, now()))
        result = skipped ? 'exists' : 'added'
      })
      return ok ? result : 'failed'
    },
    saveEvent: (event, occurrenceKey, detachedId, session) => save(editCalendar, (document) => {
      const next = saveOccurrence(document, occurrenceKey, event, detachedId, session)
      return next === document ? null : next
    }, session),
    deleteEvent: (id) => run(() => editCalendar((document) => deleteEvent(document, id))),
    skipOccurrence: (id, day) => run(() => editCalendar((document) => skipOccurrence(document, id, day))),
    addExam: async (exam) => {
      let existed = false
      const ok = await run(() => editCalendar((document) => {
        const next = addExam(document, exam)
        existed = next === document
        return next
      }))
      return ok ? (existed ? 'exists' : 'added') : 'failed'
    },
  }
}

const swissToIso = (raw: string): string | null => {
  const match = /(\d{1,2})\.(\d{1,2})\.(\d{4})/u.exec(raw)
  return match ? `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}` : null
}

