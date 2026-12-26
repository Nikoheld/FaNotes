// Everything the page shows of the student's own data, read from the vault files of one connection.
import { isConverting } from './format'
import { readManaged } from './managed'
import { ManagedArchiveError, type ArchiveProblem } from './managedArchive'
import { VaultError } from './client'
import type { VaultBackend } from './backend'
import {
  CALENDAR_NOTE_PATH, COLORS_PATH, DESK_PATH, GRADE_BOOK_PATH, HIDDEN_PATH, HOMEWORK_NOTE_PATH, HYPOTHETICAL_PATH, PLANNED_PATH,
  emptyCalendar, emptyGradeBook, loadCalendar, loadHomework, parseColors, parseDeskSettings, parseGradeBook, parseHiddenLessons, parseHypothetical,
  parsePlannedAbsences, slotVaultPath, textOf,
  type CalendarDocument, type DeskSettings, type GradeBook, type HiddenLesson, type HomeworkTask, type HypotheticalGrade, type PlannedAbsence,
} from './files'

export interface OwnData {
  book: GradeBook
  hypothetical: HypotheticalGrade[]
  hidden: HiddenLesson[]
  planned: PlannedAbsence[]
  colors: Record<string, string>
  desk: DeskSettings
  tasks: HomeworkTask[]
  /** False when the list has a marker that does not parse, or its archive cannot be used: the page says so and never writes it. */
  tasksReadable: boolean
  /** Why the archive cannot be used ('' when that is not the reason). */
  tasksProblem: ArchiveProblem | ''
  /** An older `.md` lies beside the archive; this page shows and writes the archive only. */
  tasksSecondFile: boolean
  calendar: CalendarDocument
  calendarReadable: boolean
  calendarProblem: ArchiveProblem | ''
  calendarSecondFile: boolean
  /** The server did not say where the account stands: the data is shown, nothing can be saved. */
  savingBlocked: boolean
}

export const emptyOwn = (): OwnData => ({
  book: emptyGradeBook(), hypothetical: [], hidden: [], planned: [], colors: {}, desk: parseDeskSettings(null),
  tasks: [], tasksReadable: true, tasksProblem: '', tasksSecondFile: false,
  calendar: emptyCalendar(), calendarReadable: true, calendarProblem: '', calendarSecondFile: false,
  savingBlocked: false,
})

/** Throws while another device rewrites the files: a list read now could be half there. */
const assertSettled = async (backend: VaultBackend) => {
  const state = await backend.formatState?.()
  if (state && isConverting(state)) throw new VaultError('converting', 'The account is being converted.')
  return state
}

const managed = async (backend: VaultBackend, path: string) => {
  try {
    return { ...await readManaged(backend, path), problem: '' as const }
  } catch (failure) {
    if (!(failure instanceof ManagedArchiveError)) throw failure
    return { text: null, secondFile: false, problem: failure.problem }
  }
}

/** `slot` null: this connection has no vault files here (only the files every connection shares are read). */
export const loadOwn = async (backend: VaultBackend, slot: string | null, attempt = 1): Promise<OwnData> => {
  await backend.sync?.()
  await assertSettled(backend)
  const readUnder = await backend.formatStamp?.()
  const read = async (path: string) => textOf((await backend.read(path)).bytes)
  const school = (path: string) => (slot === null ? Promise.resolve(null) : read(slotVaultPath(slot, path)))
  const [book, hypothetical, hidden, planned, colors, desk, homework, calendar] = await Promise.all([
    school(GRADE_BOOK_PATH), school(HYPOTHETICAL_PATH), school(HIDDEN_PATH), school(PLANNED_PATH), school(COLORS_PATH),
    read(DESK_PATH), managed(backend, HOMEWORK_NOTE_PATH), managed(backend, CALENDAR_NOTE_PATH),
  ])
  // Looked at again: a conversion that started while the files were read may have left the lists half there.
  await backend.sync?.()
  const state = await assertSettled(backend)
  // A whole conversion run may have passed meanwhile: then the files are read anew.
  if (attempt < 3 && (await backend.formatStamp?.()) !== readUnder) return loadOwn(backend, slot, attempt + 1)
  const tasks = homework.problem ? null : loadHomework(homework.text)
  const events = calendar.problem ? null : loadCalendar(calendar.text)
  return {
    book: parseGradeBook(book),
    hypothetical: parseHypothetical(hypothetical),
    hidden: parseHiddenLessons(hidden),
    planned: parsePlannedAbsences(planned),
    colors: parseColors(colors),
    desk: parseDeskSettings(desk),
    tasks: tasks?.tasks ?? [],
    tasksReadable: tasks !== null,
    tasksProblem: homework.problem,
    tasksSecondFile: homework.secondFile,
    calendar: events ?? emptyCalendar(),
    calendarReadable: events !== null,
    calendarProblem: calendar.problem,
    calendarSecondFile: calendar.secondFile,
    savingBlocked: state === 'unknown',
  }
}
