// A grade the app still hides must not reach the browser through its id. The server's own website read
// builds ids from the course, date, topic and the mark (schulnetz-logic.mjs parseGradesHtml), and the
// grade history keeps the id of the grade it tracks.
import assert from 'node:assert/strict'
import test from 'node:test'
import { gradeTargetId, updateGradeHistory, webGradeHistoryView, webGradeView } from './schulnetz-logic.mjs'

const web = (course, date, title, mark, extra = {}) => ({
  id: `web:${course}:${date}:${title}:${mark}`, course, courseId: course, subject: course, title, date: `2026-11-${date.slice(0, 2)}`, mark, weight: 1, confirmed: true, courseGrade: null, comment: '', ...extra,
})

test('the browser view of a hidden grade carries no mark in any id', () => {
  const hiddenGrade = web('M-2a', '09.11.2026', 'Geometrie', 3.75)
  const shownGrade = web('M-2a', '02.11.2026', 'Algebra', 5.25)
  const view = webGradeView([hiddenGrade, shownGrade], [gradeTargetId(hiddenGrade)], true)
  assert.equal(view[0].hidden, true)
  assert.equal(JSON.stringify(view[0]).includes('3.75'), false, 'the mark is in the id of the hidden grade')
  // Two hidden grades with one title and date stay two rows with two ids; a visible grade keeps its own id.
  const twin = web('M-2a', '09.11.2026', 'Geometrie', 4.5, { id: 'web:M-2a:09.11.2026:Geometrie:4.5' })
  const both = webGradeView([hiddenGrade, twin], [gradeTargetId(hiddenGrade)], true)
  assert.notEqual(both[0].id, both[1].id)
  assert.equal(view[1].id, shownGrade.id)
})

test('the grade history of a hidden grade carries no mark in its grade id', () => {
  const before = web('M-2a', '09.11.2026', 'Geometrie', 3.75)
  const after = { ...before, mark: 2.5, id: 'web:M-2a:09.11.2026:Geometrie:2.5' }
  let tracks = updateGradeHistory([], [], [before], { at: '2026-11-10T12:00:00.000Z', trusted: true })
  tracks = updateGradeHistory(tracks, [before], [after], { at: '2026-11-11T12:00:00.000Z', trusted: true })
  const view = webGradeHistoryView(tracks, [gradeTargetId(before)], true)
  assert.equal(view[0].hidden, true)
  const text = JSON.stringify(view)
  assert.equal(text.includes('3.75') || text.includes('2.5'), false, 'a mark is in the history of a hidden grade')
})
