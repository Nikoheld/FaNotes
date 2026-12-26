// Which note an archive is, by the date in its manifest: used by the sync engine and, through the core bundle, by the main process.

/** A date and time with its offset, as both apps read it; anything else is no date. */
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d(?::\d\d)?)$/u
const momentOf = (created: string | null | undefined) => (created && MOMENT.test(created) ? Date.parse(created.replace(/([+-]\d\d)$/u, '$1:00')) : NaN)

/** Whether two notes were surely made at different times, whichever came first. False when either is no date: that proves nothing. */
export const madeAtAnotherTime = (one: string | null | undefined, other: string | null | undefined): boolean => Math.abs(momentOf(one) - momentOf(other)) > 0

/** Whether a note made at `created` is surely another one than the note known by `dates`: a readable date that is none of them (docs/SYNC.md, "A new note under a freed name"). */
export const isAnotherNote = (created: string | null, dates: readonly string[]): boolean => dates.length > 0 && dates.every((date) => madeAtAnotherTime(created, date))
