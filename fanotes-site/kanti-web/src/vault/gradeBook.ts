// The grade book's form saves (own marks, collective marks, adjustments of school marks), pure; see edits.ts.
// Null: nothing to write. 'gone': the entry was deleted elsewhere and the person has not been told yet.
import { unchanged, withChanges, type FormSession, type SaveProblem } from './edits'
import { cleanAdjustment, type CollectiveGrade, type CollectivePart, type GradeAdjustment, type GradeBook, type OwnGrade } from './files'

export type CollectiveSession = FormSession<CollectiveGrade>

/** Changes the entry with `next`'s id, or adds it (a new one, or one that comes back). */
const saveEntry = <T extends { id: string }>(entries: T[], next: T, merge: (current: T) => T | SaveProblem, session?: FormSession<T>): T[] | SaveProblem | null => {
  const current = entries.find((item) => item.id === next.id)
  if (!current) return session?.existing && !session.addBack ? 'gone' : [...entries, next]
  const merged = merge(current)
  if (typeof merged === 'string') return merged
  return session && unchanged(current, merged) ? null : entries.map((item) => (item.id === next.id ? merged : item))
}

export const saveMark = (book: GradeBook, next: OwnGrade, session?: FormSession<OwnGrade>): GradeBook | SaveProblem | null => {
  const own = saveEntry(book.own, next, (current) => (session ? withChanges<OwnGrade>(current, next, [['courseId'], ['title'], ['mark'], ['weight'], ['date']], session) : next), session)
  return Array.isArray(own) ? { ...book, own } : own
}

/**
 * The partial tests, one by one: only the ones the form changed, added or removed are touched, so that one entered or
 * removed elsewhere meanwhile stays entered or removed. A changed one that was removed elsewhere is 'gone'.
 */
const mergeParts = (current: CollectivePart[], next: CollectivePart[], session: CollectiveSession): CollectivePart[] | SaveProblem => {
  const opened = new Map(session.form.parts.map((part) => [part.id, part]))
  const wanted = new Map(next.map((part) => [part.id, part]))
  const added = (id: string) => `added:${id}`
  for (const part of next) if (!opened.has(part.id)) session.touched.add(added(part.id))
  const changes = (id: string): FormSession<CollectivePart> => {
    const touched = new Set([...session.touched].filter((key) => key.startsWith(`${id}:`)).map((key) => key.slice(id.length + 1)))
    return { form: opened.get(id)!, existing: true, touched, addBack: session.addBack }
  }
  const result = current.flatMap((part) => {
    const mine = wanted.get(part.id)
    if (!mine) return opened.has(part.id) || session.touched.has(added(part.id)) ? [] : [part]
    if (!opened.has(part.id)) return [mine]
    const change = changes(part.id)
    const merged = withChanges<CollectivePart>(part, mine, [['title'], ['mark'], ['weight']], change)
    for (const key of change.touched) session.touched.add(`${part.id}:${key}`)
    return [merged]
  })
  for (const part of next) {
    if (current.some((item) => item.id === part.id)) continue
    const before = opened.get(part.id)
    if (before && unchanged(before, part) && ![...session.touched].some((key) => key.startsWith(`${part.id}:`))) continue
    if (before && !session.addBack) return 'gone'
    result.push(part)
  }
  return result
}

export const saveCollectiveGrade = (book: GradeBook, next: CollectiveGrade, session?: CollectiveSession): GradeBook | SaveProblem | null => {
  const collective = saveEntry(book.collective, next, (current) => {
    if (!session) return next
    const merged = withChanges<CollectiveGrade>(current, next, [['courseId'], ['title'], ['date'], ['weight']], session)
    const parts = mergeParts(current.parts, next.parts, session)
    return typeof parts === 'string' ? parts : { ...merged, parts }
  }, session)
  return Array.isArray(collective) ? { ...book, collective } : collective
}

export const saveGradeAdjustment = (book: GradeBook, next: GradeAdjustment, session?: FormSession<GradeAdjustment>): GradeBook | null => {
  // No adjustment in the file is the school's mark as it is: what the form did not change stays that way.
  const current = book.adjustments.find((item) => item.targetId === next.targetId) ?? { targetId: next.targetId, mark: null, weight: null, excluded: false }
  const merged = session ? withChanges<GradeAdjustment>(current, next, [['mark'], ['weight'], ['excluded']], session) : next
  if (session && unchanged(current, merged)) return null
  const cleaned = cleanAdjustment(merged)
  const others = book.adjustments.filter((item) => item.targetId !== next.targetId)
  return { ...book, adjustments: cleaned ? [...others, cleaned] : others }
}
