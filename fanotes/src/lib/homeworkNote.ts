// The task list as the note it lives in, for every page that changes a task (the Tasks page, the calendar).
import { CALENDAR_NOTE_PATH, CALENDAR_NOTE_TITLE } from './calendarModel'
import { calendarMarkdownWithHomework } from './homeworkCalendar'
import {
  HOMEWORK_MARKER_START,
  HOMEWORK_NOTE_PATH,
  HOMEWORK_NOTE_TITLE,
  loadHomeworkMarkdown,
  mergeHomeworkEdit,
  serializeHomeworkMarkdown,
  undoHomeworkTo,
  type HomeworkDocument,
} from './homeworkStore'
import { rewriteManagedNote, type ManagedNoteFormat } from './managedNoteStore'

export const emptyHomework = (): HomeworkDocument => ({ version: 1, tasks: [] })

/** Due tasks are events in the calendar, too. Writes nothing when they are there already. */
export const writeHomeworkToCalendar = async (document: HomeworkDocument) => {
  await rewriteManagedNote(CALENDAR_NOTE_PATH, CALENDAR_NOTE_TITLE, (text) => calendarMarkdownWithHomework(text ?? '', document))
}

export const HOMEWORK_FORMAT: ManagedNoteFormat<HomeworkDocument> = {
  path: HOMEWORK_NOTE_PATH,
  title: HOMEWORK_NOTE_TITLE,
  marker: HOMEWORK_MARKER_START,
  empty: emptyHomework,
  load: loadHomeworkMarkdown,
  serialize: serializeHomeworkMarkdown,
  merge: mergeHomeworkEdit,
  undoTo: undoHomeworkTo,
  // The task list itself is stored already.
  afterWrite: writeHomeworkToCalendar,
}
