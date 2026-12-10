// The ported Kanti+ grade math (src/lib/schulnetz/grades.ts), cross-checked with the cases of kanti-web's own tests
// (fanotes-site/kanti-web/test/logic.test.ts, grade-history.test.ts): weighted average per course, rounding to a half,
// the overall average without Sport, and hidden, withheld, weight-0 and summary rows.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const grade = (fields) => ({ id: 'g', course: 'M-2a', courseId: 'M-2a', subject: 'Mathematik', title: 'Test', date: '2026-10-01', mark: 5, weight: 1, ...fields })
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} != ${expected}`)

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const math = await server.ssrLoadModule('/src/lib/schulnetz/grades.ts')

  // logic.test.ts "averages per course, rounds to a half ..."
  let courses = math.courseSummaries([
    grade({ id: 'a', mark: 3.75, title: 'Mechanik', courseId: 'P', course: 'P', subject: 'Physik' }),
    grade({ id: 'b', mark: 4.5, title: 'Energie', courseId: 'P', course: 'P', subject: 'Physik' }),
    grade({ id: 'c', mark: 3, title: 'Lauf', courseId: 'S', course: 'Sport', subject: 'Sport' }),
    grade({ id: 'd', mark: 3.24, title: 'Test', courseId: 'F', course: 'F', subject: 'Französisch' }),
    grade({ id: 'e', mark: null, title: 'Offen', courseId: 'F', course: 'F', subject: 'Französisch' }),
    grade({ id: 'avg', mark: 4.5, title: 'Durchschnitt', courseId: 'P', course: 'P', subject: 'Physik', date: '' }),
  ])
  const physics = courses.find((course) => course.key === 'P')
  near(physics.average, 4.125, 'physics average')
  assert.equal(physics.zeugnis, 4)
  assert.equal(physics.marks.length, 2, 'the printed average row is not a grade')
  assert.equal(courses.find((course) => course.key === 'S').sport, true)
  const french = courses.find((course) => course.key === 'F')
  assert.equal(french.zeugnis, 3, '3.24 rounds to 3')
  assert.equal(french.marks.length, 2, 'a mark still waiting is listed')
  assert.equal(french.marks.filter((mark) => mark.counted).length, 1, 'a mark still waiting is not counted')

  // logic.test.ts "keeps Sport out of the overall average but shows its own course average"
  courses = math.courseSummaries([
    grade({ id: 'p', mark: 4, title: 'Probe', courseId: 'P', course: 'P', subject: 'Physik' }),
    grade({ id: 's', mark: 6, title: 'Lauf', courseId: 'S', course: 'Sport', subject: 'Sport' }),
  ])
  assert.equal(courses.find((course) => course.key === 'S').average, 6)
  assert.equal(math.overallAverage(courses), 4)

  // logic.test.ts "never counts a hidden grade"
  courses = math.courseSummaries([grade({ id: 'a', mark: 4, weight: 1 }), grade({ id: 'h', mark: null, hidden: true, title: 'Verdeckt' })])
  assert.equal(courses[0].average, 4)
  assert.equal(courses[0].hidden, 1)
  assert.equal(math.overallAverage(courses), 4)

  // a hidden or withheld grade never counts, even if a mark slipped through; weight 0 never counts
  courses = math.courseSummaries([
    grade({ id: 'a', mark: 5, weight: 1 }),
    grade({ id: 'b', mark: 3, weight: 1, hidden: true }),
    grade({ id: 'c', mark: 2, weight: 1, withheld: true }),
    grade({ id: 'd', mark: 1, weight: 0 }),
    grade({ id: 'e', mark: 6, weight: 2 }),
  ])
  near(courses[0].average, (5 + 12) / 3, 'weighted average without hidden, withheld and weight 0')
  assert.equal(courses[0].hidden, 2)
  assert.equal(courses[0].marks.length, 5, 'every row stays listed')
  assert.equal(math.courseSummaries([grade({ mark: 4, weight: 0 })])[0].average, null, 'only weight 0: no average')

  // grade-history.test.ts: physics without the removed grade, (3.75 + 4.5) / 2
  near(math.courseSummaries([grade({ id: '1', mark: 3.75, courseId: 'P', course: 'P', subject: 'Physik' }), grade({ id: '2', mark: 4.5, courseId: 'P', course: 'P', subject: 'Physik' })])[0].average, 4.125, 'physics')

  // newest first within a subject, subjects sorted by name
  courses = math.courseSummaries([
    grade({ id: 'o', date: '2026-09-01', title: 'alt' }), grade({ id: 'n', date: '2026-11-01', title: 'neu' }),
    grade({ id: 'z', courseId: 'D1', course: 'D1', subject: 'Deutsch', date: '2026-10-01' }),
  ])
  assert.deepEqual(courses.map((course) => course.label), ['Deutsch (D1)', 'Mathematik (M-2a)'])
  assert.deepEqual(courses[1].marks.map((mark) => mark.grade.title), ['neu', 'alt'])
  assert.equal(courses[1].latest, '2026-11-01')

  // roundToHalf: the half-up rule of the server
  assert.equal(math.roundToHalf(4.25), 4.5)
  assert.equal(math.roundToHalf(4.24), 4)
  assert.equal(math.roundToHalf(5.75), 6)
  // exact ties: 3.6/0.5, 5.1/1, 1.2/0.5 average exactly 3.75 (float sum gives 3.7499999999999996)
  assert.equal(math.roundToHalf(math.weightedAverage([{ mark: 3.6, weight: 0.5 }, { mark: 5.1, weight: 1 }, { mark: 1.2, weight: 0.5 }])), 4)
  assert.equal(math.roundToHalf(math.weightedAverage([3.4, 3.9, 5.1, 4.6].map((mark) => ({ mark, weight: 1.5 })))), 4.5)

  // logic.test.ts "labels a course like the app"
  assert.equal(math.courseLabel(grade({ course: 'B-K26A', subject: 'Biologie' })), 'Biologie (B-K26A)')
  assert.equal(math.courseLabel(grade({ course: 'Mathematik', subject: 'Mathematik' })), 'Mathematik')
  console.log('kanti grades: unit checks passed')
} finally {
  await server.close()
}
