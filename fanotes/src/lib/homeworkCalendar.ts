import {
  CALENDAR_COLORS,
  createEvent,
  loadCalendarMarkdown,
  parseDateKey,
  sanitizeCalendarDocument,
  serializeCalendarMarkdown,
  upsertEvent,
  type CalendarDocument,
  type CalendarEvent,
} from './calendarModel'
import {
  HOMEWORK_NOTE_PATH,
  type HomeworkDocument,
  type HomeworkTask,
  type HomeworkTaskPatch,
} from './homeworkStore'

export const HOMEWORK_CALENDAR_NAME = 'Hausaufgaben'
export const homeworkEventId = (taskId: string) => `hw:${taskId}`
export const isHomeworkEventId = (id: string) => id.startsWith('hw:')
export const homeworkTaskId = (eventId: string) => (isHomeworkEventId(eventId) ? eventId.slice(3) : null)

const ensureHomeworkCalendar = (document: CalendarDocument): CalendarDocument => {
  if (document.calendars.some((calendar) => calendar.name === HOMEWORK_CALENDAR_NAME)) return document
  return sanitizeCalendarDocument({
    ...document,
    calendars: [
      ...document.calendars,
      {
        id: 'homework',
        name: HOMEWORK_CALENDAR_NAME,
        color: CALENDAR_COLORS[4],
        visible: true,
      },
    ],
  })
}

const eventForTask = (calendarId: string, task: HomeworkTask): CalendarEvent | null => {
  if (!task.dueDate) return null
  const day = parseDateKey(task.dueDate)
  if (!day) return null
  const done = task.done
  const title = done ? `✓ ${task.title}` : task.title
  if (task.dueTime) {
    const [hours, minutes] = task.dueTime.split(':').map((part) => Number(part))
    const start = new Date(day)
    start.setHours(hours || 0, minutes || 0, 0, 0)
    const end = new Date(start.getTime() + 45 * 60_000)
    return {
      ...createEvent({
        calendarId,
        title,
        start,
        end,
        allDay: false,
        notes: task.notes,
        notePath: HOMEWORK_NOTE_PATH,
      }),
      id: homeworkEventId(task.id),
    }
  }
  const start = day
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return {
    ...createEvent({
      calendarId,
      title,
      start,
      end,
      allDay: true,
      notes: task.notes,
      notePath: HOMEWORK_NOTE_PATH,
    }),
    id: homeworkEventId(task.id),
  }
}

/** The event of a due task as the calendar's dialog shows it: the task's own title and notes, without the check of a done one. */
export const eventToEditTask = (event: CalendarEvent, task: HomeworkTask): CalendarEvent => ({ ...event, title: task.title, notes: task.notes })

/** What was changed on the event of a due task, for the task itself. A task has no end, place, repetition or calendar. */
export const taskPatchOfEvent = (opened: CalendarEvent, edited: CalendarEvent): HomeworkTaskPatch => {
  const patch: HomeworkTaskPatch = {}
  if (edited.title.trim() && edited.title !== opened.title) patch.title = edited.title.trim()
  if (edited.notes !== opened.notes) patch.notes = edited.notes
  if (edited.start !== opened.start || edited.allDay !== opened.allDay) {
    const [day, time] = [(event: CalendarEvent) => event.start.slice(0, 10), (event: CalendarEvent) => (event.allDay ? null : event.start.slice(11, 16))]
    if (day(edited) !== day(opened)) patch.dueDate = day(edited)
    if (time(edited) !== time(opened)) patch.dueTime = time(edited)
  }
  return patch
}

/** The task is gone (deleted elsewhere): what was changed stays as an ordinary event. */
export const eventWithoutTask = (opened: CalendarEvent, edited: CalendarEvent, id: string = crypto.randomUUID()): CalendarEvent => ({
  ...edited,
  id,
  title: opened.title.startsWith('✓ ') ? edited.title.replace(/^✓ /u, '') : edited.title,
  notePath: '',
})

/** Due homework becomes events on the Hausaufgaben calendar. Done tasks stay, marked with a check. */
export const applyHomeworkToCalendar = (calendar: CalendarDocument, homework: HomeworkDocument): CalendarDocument => {
  const withCalendar = ensureHomeworkCalendar(calendar)
  const calendarId = withCalendar.calendars.find((entry) => entry.name === HOMEWORK_CALENDAR_NAME)?.id
  if (!calendarId) return withCalendar
  const wanted = new Map<string, CalendarEvent>()
  for (const task of homework.tasks) {
    const event = eventForTask(calendarId, task)
    if (event) wanted.set(event.id, event)
  }
  const kept = withCalendar.events.filter((event) => !isHomeworkEventId(event.id) || wanted.has(event.id))
  let next: CalendarDocument = { ...withCalendar, events: kept }
  for (const event of wanted.values()) next = upsertEvent(next, event)
  return next
}

/** `null` means the calendar file is present but unreadable, so it must not be replaced. */
export const calendarMarkdownWithHomework = (calendarMarkdown: string, homework: HomeworkDocument): string | null => {
  const loaded = loadCalendarMarkdown(calendarMarkdown)
  if (!loaded.ok) return null
  return serializeCalendarMarkdown(applyHomeworkToCalendar(loaded.document, homework), calendarMarkdown)
}
