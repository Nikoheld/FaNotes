// The grade math of Kanti+ for the desktop Kanti+ tab. A port of the school-mark part of
// fanotes-site/kanti-web/src/lib/grades.ts (courseSummaries, overallAverage) and of the server's weightedAverage,
// roundToHalf, isSummaryGrade, isSportCourse, looksLikeCourseCode and cleanSchulnetzText (schulnetz-logic.mjs).
// Own and what-if marks live only in Kanti+ and are not part of the desktop snapshot, so they are left out.
import type { SchoolGrade } from './types'

export type CourseMark = {
  grade: SchoolGrade
  mark: number | null
  weight: number
  /** Counts toward the average: a visible, revealed mark with a value. */
  counted: boolean
  hidden: boolean
}

export type CourseSummary = {
  key: string
  label: string
  /** Weighted average of the counted marks, unrounded; null while nothing counts. */
  average: number | null
  /** The average rounded to a half mark (what the report card shows). */
  zeugnis: number | null
  sport: boolean
  marks: CourseMark[]
  hidden: number
  latest: string
}

const cdataWrapped = /^<!\[CDATA\[([\s\S]*)\]\]>$/iu

const cleanText = (raw: unknown) => {
  let value = String(raw ?? '').trim()
  let match = cdataWrapped.exec(value)
  while (match) { value = match[1].trim(); match = cdataWrapped.exec(value) }
  let previous = ''
  while (value !== previous) { previous = value; value = value.replace(/<!\[CDATA\[/iu, '').replace(/\]\]>/u, '') }
  return value.replace(/\s+/gu, ' ').trim()
}

/** Short Schulnetz tokens such as `PHY` or `M4a`. Ordinary subject names are not codes. */
export const looksLikeCourseCode = (raw: string) => {
  const text = String(raw || '').trim()
  if (text.length < 2 || text.length > 12 || /\s/u.test(text)) return false
  if (![...text].every((char) => /[0-9A-Za-z_./-]/u.test(char))) return false
  const letters = [...text].filter((char) => /[A-Za-z]/u.test(char)).join('')
  if (!letters) return false
  if (/[0-9_/]/u.test(text)) return true
  if (text.includes('.') && letters.length <= 6) return true
  return letters.length <= 6 && letters === letters.toUpperCase()
}

/** An average printed by Schulnetz as if it were a grade ("Ø", "Durchschnitt"). It is listed nowhere and counted never. */
export const isSummaryGrade = (grade: Pick<SchoolGrade, 'title'>) => {
  const raw = String(grade?.title || '').trim()
  if (raw === 'Ø' || raw === 'ø') return true
  const folded = raw.toLowerCase()
    .replace(/ä/gu, 'ae').replace(/ö/gu, 'oe').replace(/ü/gu, 'ue').replace(/ß/gu, 'ss')
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
  if (!folded) return false
  if (folded === 'o' || folded === 'avg' || folded === 'average') return true
  if (folded === 'durchschnitt' || folded === 'schnitt') return true
  if (folded === 'notendurchschnitt' || folded === 'notenschnitt') return true
  return folded.startsWith('aktueller durchschnitt')
}

export const isSportCourse = (name: string) => {
  const blob = String(name || '').trim().toLowerCase()
  if (blob.includes('turnen')) return true
  return blob.split(/[\s_/()+-]+/u).some((token) => token === 'sport' || token.startsWith('sport'))
}

const scaledInt = (value: number, scale: number): number | null => {
  const scaled = Math.round(value * scale)
  return Math.abs(value * scale - scaled) < 1e-6 ? scaled : null
}

/**
 * Marks with a weight of zero or less, or without a value, do not take part. Marks are scaled to hundredths and
 * weights to thousandths so ties such as 3.75 come out exact (same algorithm as schulnetz-logic.mjs).
 */
export const weightedAverage = (marks: Array<{ mark: number, weight: number }>): number | null => {
  const usable = marks.filter((mark) => mark.weight > 0 && Number.isFinite(mark.mark))
  const weight = usable.reduce((sum, mark) => sum + mark.weight, 0)
  if (weight <= 0) return null
  let num = 0
  let den = 0
  for (const mark of usable) {
    const m = scaledInt(mark.mark, 100)
    const w = scaledInt(mark.weight, 1000)
    if (m == null || w == null) { num = Number.NaN; break }
    num += m * w
    den += w
  }
  if (Number.isSafeInteger(num) && Number.isSafeInteger(den * 100) && den > 0) return num / (den * 100)
  return usable.reduce((sum, mark) => sum + mark.mark * mark.weight, 0) / weight
}

export const roundToHalf = (value: number) => (Number.isFinite(value) ? Math.round(Math.round(value * 2 * 1e9) / 1e9) / 2 : value)

export const courseKey = (grade: SchoolGrade) => grade.courseId || grade.course || grade.subject || ''

/** The app's preferredSubjectTitle / displayCourseLabel. */
export const courseLabel = (grade: SchoolGrade) => {
  const token = cleanText(grade.course || grade.courseId)
  const name = cleanText(grade.subject)
  const fallback = grade.course || grade.subject || grade.courseId
  if (!name || name.toLowerCase() === token.toLowerCase()) return fallback
  if (!token) return name
  if (looksLikeCourseCode(token) && !looksLikeCourseCode(name)) {
    const words = name.split(/[\s,/]+/u).map((word) => word.replace(/^\(|\)$/gu, ''))
    if (words.some((word) => word.toLowerCase() === token.toLowerCase())) return name
    return `${name} (${token})`
  }
  return token || fallback
}

/** Courses with their marks (newest first) and averages, sorted by name; the school's marks only. */
export const courseSummaries = (grades: SchoolGrade[]): CourseSummary[] => {
  const groups = new Map<string, CourseMark[]>()
  const labels = new Map<string, string>()
  for (const grade of grades || []) {
    if (isSummaryGrade(grade)) continue
    const key = courseKey(grade)
    if (!key) continue
    if (!labels.has(key)) labels.set(key, courseLabel(grade))
    // A hidden or withheld grade is listed and never counted, whatever mark it carries.
    const hidden = grade.hidden === true || grade.withheld === true
    const counted = !hidden && grade.mark != null && Number.isFinite(grade.mark)
    groups.set(key, [...(groups.get(key) || []), { grade, mark: hidden ? null : grade.mark, weight: grade.weight, counted, hidden }])
  }
  return [...groups.entries()].map(([key, marks]) => {
    const label = labels.get(key) || key
    const average = weightedAverage(marks.filter((mark) => mark.counted).map((mark) => ({ mark: mark.mark as number, weight: mark.weight })))
    return {
      key,
      label,
      average,
      zeugnis: average == null ? null : roundToHalf(average),
      sport: isSportCourse(label),
      marks: [...marks].sort((left, right) => (right.grade.date || '').localeCompare(left.grade.date || '')),
      hidden: marks.filter((mark) => mark.hidden).length,
      latest: marks.reduce((latest, mark) => ((mark.grade.date || '') > latest ? mark.grade.date || '' : latest), ''),
    }
  }).sort((left, right) => left.label.toLowerCase().localeCompare(right.label.toLowerCase()))
}

/** Overall average (Schnitt). Sport courses do not count; their own course average stays shown. */
export const overallAverage = (courses: CourseSummary[]) =>
  weightedAverage(courses.filter((course) => !course.sport).flatMap((course) => course.marks.filter((mark) => mark.counted && mark.mark != null).map((mark) => ({ mark: mark.mark as number, weight: mark.weight }))))
