import { describe, expect, it } from 'vitest'
import { demoSnapshot } from '../src/lib/demo'
import { courseSummaries } from '../src/lib/grades'
import { STRINGS } from '../src/lib/i18n'
import type { SchoolGrade } from '../src/types'

const row = (over: Partial<SchoolGrade>): SchoolGrade => ({ id: 'g', course: 'MA-K26A', courseId: 'ma', subject: 'Mathematik', title: 'Test', date: '2026-11-02', mark: 5, weight: 1, confirmed: true, courseGrade: null, comment: '', ...over })

describe('grades the school has not released yet (*)', () => {
  it('sit on their course and change no mark or average', () => {
    const grades = [row({}), row({ id: 'g2', mark: 4, title: 'Zwei' })]
    const plain = courseSummaries(grades)[0]
    const starred = courseSummaries(grades, { unreleased: [{ courseId: 'ma', course: 'MA-K26A', title: 'Drei', date: '2026-11-09' }] })[0]
    expect(starred.unreleased).toHaveLength(1)
    expect(starred.average).toBe(plain.average)
    expect(starred.marks).toEqual(plain.marks)
  })

  it('also list a course that has no visible grade yet, without a mark', () => {
    const [course] = courseSummaries([], { unreleased: [{ courseId: 'ph', course: 'PH-K26A', title: '', date: '' }] })
    expect(course.key).toBe('ph')
    expect(course.marks).toEqual([])
    expect(course.average).toBeNull()
    expect(course.unreleased).toHaveLength(1)
  })

  it('a course without a star has an empty list', () => {
    expect(courseSummaries([row({})])[0].unreleased).toEqual([])
  })

  it('the demo has exactly one starred course', () => {
    const snapshot = demoSnapshot('2026-11-10')
    const starred = courseSummaries(snapshot.grades, { unreleased: snapshot.unreleasedGrades }).filter((course) => course.unreleased.length)
    expect(starred.map((course) => course.label)).toEqual(['Chemie (C-K26A)'])
  })

  it('has the label in German and English', () => {
    expect(STRINGS.de.unreleasedGrade).toBe('Note noch nicht freigegeben')
    expect(STRINGS.en.unreleasedGrade).toBe('Grade not released yet')
    expect(STRINGS.de.unreleasedGradeNamed('X')).toContain('X')
    expect(STRINGS.en.unreleasedGradeNamed('X')).toContain('X')
  })
})
