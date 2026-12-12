// Parsers against the synthetic schulNetz 5.14.1 fixtures (android/core/src/test/resources/schulnetz/*-5141.html).
// The fixtures rebuild the real markup (tags, classes, column order, tooltips, date formats) with made-up values.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  excuseReminders,
  kontoStatementRead,
  parseKontoauszug,
  parseKontoSaldo,
  parseStartExcuseDeadlines,
  parseTeacherAbsences,
  readAbsenceStatement,
  withExcuseDeadlines,
} from './schulnetz-logic.mjs'

const stored = (name) => readFileSync(new URL(`../android/core/src/test/resources/schulnetz/${name}`, import.meta.url), 'utf8')

test('booked absences read their points without the lesson tooltip, and their times and courses from it', () => {
  const statement = readAbsenceStatement(stored('absenzen-aksa-5141.html'))
  assert.equal(statement.read, true)
  assert.equal(statement.quota, 30)
  assert.equal(statement.remaining, 22)
  const [single, multi, noPoints] = statement.absences
  assert.equal(single.points, 3)
  assert.equal(single.hourFrom, '08:00')
  assert.equal(single.hourTo, '09:30')
  assert.equal(single.subject, 'geo 2.3')
  // Lessons are listed out of order; the range runs from the first to the last one.
  assert.equal(multi.points, 5)
  assert.equal(multi.hourFrom, '13:15')
  assert.equal(multi.hourTo, '11:15')
  assert.equal(multi.subject, 'mat 2.1, bio 2.1')
  // A points cell without a number is not read from the tooltip's date ("07.10" is not 7.1 points).
  assert.equal(noPoints.points ?? null, null)
  assert.equal(noPoints.reason, 'Krankheit')
  assert.ok(statement.absences.every((row) => !row.pending && row.status === 'gebucht'))
  assert.ok(!JSON.stringify(statement.absences).includes('folgende Lektionen'))
})

test('the start page gives the excuse deadline of every absence still to be excused', () => {
  const deadlines = parseStartExcuseDeadlines(stored('start-5141.html'))
  assert.deepEqual(deadlines, [
    { dateFrom: '06.11.2026', dateTo: '06.11.2026', until: '19.11.2026' },
    { dateFrom: '18.11.2026', dateTo: '19.11.2026', until: '04.12.2026' },
  ])
  // The Termine table on the same page has no deadline column and is not read as one.
  assert.equal(parseStartExcuseDeadlines(stored('absenzen-aksa-5141.html')).length, 0)
  assert.deepEqual(parseStartExcuseDeadlines(''), [])

  const absences = withExcuseDeadlines(readAbsenceStatement(stored('absenzen-aksa-5141.html')).absences, deadlines)
  assert.deepEqual(absences.map((row) => row.excuseUntil), ['19.11.2026', '04.12.2026', ''])
  // Excused rows and rows that already carry a deadline keep theirs.
  const kept = withExcuseDeadlines([
    { id: 'x', dateFrom: '06.11.2026', dateTo: '06.11.2026', excused: true, excuseUntil: '' },
    { id: 'y', dateFrom: '06.11.2026', dateTo: '06.11.2026', excused: false, excuseUntil: '20.11.2026' },
  ], deadlines)
  assert.deepEqual(kept.map((row) => row.excuseUntil), ['', '20.11.2026'])
  // With the deadline the reminder two days before fires; without it, it never could.
  const reminders = excuseReminders(absences, '2026-11-17')
  assert.equal(reminders.length, 1)
  assert.match(reminders[0].body, /geo 2\.3/u)
  assert.equal(excuseReminders(readAbsenceStatement(stored('absenzen-aksa-5141.html')).absences, '2026-11-17').length, 0)
})

test('a teacher note on the line after the name stays with that teacher', () => {
  assert.deepEqual(parseTeacherAbsences(stored('start-5141.html')), {
    absent: ['Muster Ida', 'Beispiel Udo (ab 10.15 Uhr: K26A Lektion im Zimmer B12)', 'Fiktiv Nils'],
    excursion: ['Test Dora (Exkursion Jura)'],
  })
})

test('the 5.14.1 Kontoauszug keeps CHF amounts, the closing Saldo and skips the name table', () => {
  const html = stored('kontoauszug-5141.html')
  assert.equal(kontoStatementRead(html), true)
  const lines = parseKontoauszug(html)
  assert.deepEqual(lines.map((line) => line.date), ['14.08.2026', '02.09.2026', '20.10.2026'])
  assert.equal(lines[1].amount, '-25.50 CHF')
  assert.equal(lines[2].balance, '-5.50 CHF')
  assert.equal(parseKontoSaldo(html), '-5.50 CHF')
  assert.ok(!JSON.stringify(lines).includes('bestätigen'))
})
