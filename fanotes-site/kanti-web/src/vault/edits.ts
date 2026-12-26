// What an open form may write. Another device can change the same entry while the form is open, so a save puts
// only what the person changed onto the entry as the file holds it now (the rule of Kanti+ on the phone).

/** What one open form remembers from its first moment to its last "Save". */
export interface FormSession<T> {
  /** The values the form showed when it opened: what differs from them is the person's change. */
  form: T
  /** The form edits an entry that was already there: when the file no longer has it, it was deleted elsewhere. */
  existing: boolean
  /** Changes handed to a save before. After a lost answer the file may hold them, also when taken back since. */
  touched: Set<string>
  /** The person was told that the entry is gone: saving again adds it back. */
  addBack: boolean
}

export const formSession = <T>(form: T, existing: boolean): FormSession<T> => ({ form, existing, touched: new Set(), addBack: false })

/** Why a save wrote nothing and the form has to say so. */
export type SaveProblem = 'gone' | 'calendar'

const same = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)

/**
 * `current` with `next`'s values for every group of fields the person changed. Fields of one group only make sense
 * together and are taken as one. Without a session the whole of `next` is the person's.
 */
export const withChanges = <T extends object>(current: T, next: T, groups: ReadonlyArray<ReadonlyArray<keyof T & string>>, session?: FormSession<T>): T => {
  const result = { ...current }
  for (const group of groups) {
    const name = group[0]
    if (session) {
      if (group.some((key) => !same(session.form[key], next[key]))) session.touched.add(name)
      if (!session.touched.has(name)) continue
    }
    for (const key of group) result[key] = next[key]
  }
  return result
}

/** Whether a save would change anything: a retry whose first answer was lost finds its values already there. */
export const unchanged = <T extends object>(before: T, after: T): boolean => Object.keys({ ...before, ...after }).every((key) => same(before[key as keyof T], after[key as keyof T]))
