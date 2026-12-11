// The part of the Kanti+ (Schulnetz) snapshot that FaNotes reads. The server keeps it per FaNotes account
// (fanotes-site/schulnetz-api.mjs, GET /api/v1/schulnetz/snapshot); the shape mirrors fanotes-site/kanti-web/src/types.ts.

export type SchoolEvent = {
  id: string
  /** Local wall time `YYYY-MM-DDTHH:mm:ss` as Schulnetz prints it. */
  start: string
  end: string
  text: string
  comment: string
  room: string
  teachers: string[]
  courseId: string
  courseName: string
  status: string
  eventType: string
  timetableText: string
  /** '' | 'cancelled' | 'added' | 'moved' | 'changed' (absent on older stored lessons). */
  marker?: string
  substitute?: string
}

export type SchoolGrade = {
  id: string
  course: string
  courseId: string
  subject: string
  title: string
  date: string
  mark: number | null
  weight: number
  hidden?: boolean
  withheld?: boolean
}

export type SchoolSnapshot = {
  revision: number
  fetchedAt?: string
  grades: SchoolGrade[]
  events: SchoolEvent[]
  exams: SchoolEvent[]
}

/** Where the data comes from. The real source is the FaNotes account's Kanti+ link; tests plug in a fake. */
export type SchoolDataSource = {
  /** True when the signed-in FaNotes account is linked with Kanti+ (and does not need to sign in again). */
  /** `reachable` false: the server could not be asked (offline); the cache stays as it is. */
  /** `reauth`: linked, but the Kanti+ sign-in expired (the server's needsReauth); `lastPollAt`/`lastError`: the server's own read of Schulnetz. */
  linked: () => Promise<{ linked: boolean, account: string, reachable: boolean, revision?: number, reauth?: boolean, lastPollAt?: string, lastError?: string }>
  snapshot: () => Promise<SchoolSnapshot | null>
}

export type SchoolAlertKind =
  | 'grade-new'
  | 'grade-changed'
  | 'lesson-cancelled'
  | 'lesson-room'
  | 'lesson-substitute'
  | 'lesson-moved'
  | 'exam-new'
  | 'exam-changed'
  | 'exam-cancelled'

export type SchoolAlert = {
  kind: SchoolAlertKind
  /** Stable id of the thing that changed (grade id, lesson id + start, exam id). */
  key: string
  subject: string
  /** Wall time of the lesson or exam, `YYYY-MM-DDTHH:mm`, or '' for grades. */
  when: string
  /** New room, substitute teacher or grade value; only filled where the text may show it. */
  detail: string
  /** The grade value, kept apart so the notification shows it only when the user allows it. */
  mark: number | null
}

export type SchoolNotifyPrefs = {
  master: boolean
  grades: boolean
  timetable: boolean
  exams: boolean
  showGrade: boolean
}

/** What the next sync is compared with. Small by design: no titles, no comments; marks only as a hash. */
export type SchoolState = {
  version: 1
  grades: Record<string, { subject: string, sig: string }>
  lessons: Record<string, { subject: string, start: string, marker: string, room: string, substitute: string }>
  exams: Record<string, { subject: string, start: string, room: string, cancelled: boolean }>
}

/** How fresh the shown school data is. 'loading': the first refresh of this window has not answered yet. */
export type SchoolSyncStatus = 'loading' | 'ok' | 'offline' | 'reauth'

export type SchoolSyncInfo = {
  status: SchoolSyncStatus
  /** When the server last read Schulnetz (ISO), '' when unknown. */
  serverAt: string
  /** The server could not read Schulnetz on its last try. */
  serverError: boolean
}
