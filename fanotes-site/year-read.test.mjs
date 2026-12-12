// One request for the school year, Termine from the timetable, grades the school has not released yet (*).
// Every name, room, date and page below is synthetic.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { createSchulnetzRuntime } from './schulnetz-api.mjs'
import { scrapeWithSession } from './schulnetz-web.mjs'
import {
  checkRange, diffSnapshots, groupGradeChanges, keepServerTermine, newGradeTargetIds, parseSchedulerXml, prepareGradeNotifications,
  rangeAnswerUsable, readGradesPage, redactGradeChange, replaceAppointments, schoolYearRange, terminFromScheduler, termineWinner,
} from './schulnetz-logic.mjs'
import { noticesFor } from './web-push-notice.mjs'

// --- grades page with stars ------------------------------------------------------------------------------------

const gradesPage = ({ courseCell = '5.5', rows = [], outside = '', extraCell = '' } = {}) => `<html><body>
<a href="index.php?pageid=21311&amp;id=abc123&amp;transid=a1b2c3">Noten</a>
${outside}
<table><tr><th>Fach</th><th>Durchschnitt</th></tr>
<tr><td><b>MA-4a-He</b> Mathematik</td><td>${courseCell}</td></tr>
<tr><td><table>${rows.map(([date, title, mark, weight = '1']) => `<tr><td>${date}</td><td>${title}</td><td>${mark}</td><td>${weight}</td></tr>`).join('')}</table>${extraCell}</td></tr>
</table></body></html>`

const BASE_ROWS = [['02.11.2026', 'Gleichungen', '5'], ['09.11.2026', 'Funktionen', '4.5']]

test('a star at an exam gives that exam and changes no mark, weight, id or average', () => {
  const plain = readGradesPage(gradesPage({ rows: BASE_ROWS }))
  const starred = readGradesPage(gradesPage({ rows: [BASE_ROWS[0], ['09.11.2026', 'Funktionen', '4.5 *']] }))
  assert.deepEqual(plain.unreleased, [])
  assert.deepEqual(starred.unreleased, [{ courseId: 'MA-4a-He', course: 'Mathematik', title: 'Funktionen', date: '2026-11-09' }])
  assert.deepEqual(starred.grades, plain.grades)
})

test('a star in a mark cell that holds only the star is a row with mark null, never a mark', () => {
  const page = readGradesPage(gradesPage({ rows: [BASE_ROWS[0], ['16.11.2026', 'Vektoren', '*']] }))
  assert.equal(page.grades.length, 2)
  const waiting = page.grades.find((grade) => grade.title === 'Vektoren')
  assert.equal(waiting.mark, null)
  assert.equal(waiting.weight, 1)
  assert.deepEqual(page.unreleased.map((entry) => entry.title), ['Vektoren'])
  assert.equal(page.grades.every((grade) => !/\*/u.test(`${grade.id}${grade.title}`)), true)
})

test('a star at the course gives one course entry; exam stars replace it', () => {
  const course = readGradesPage(gradesPage({ courseCell: '5.5 *', rows: BASE_ROWS }))
  assert.deepEqual(course.unreleased, [{ courseId: 'MA-4a-He', course: 'Mathematik', title: '', date: '' }])
  assert.equal(course.grades.length, 2)
  assert.equal(course.grades[0].courseGrade, 5.5)
  const both = readGradesPage(gradesPage({ courseCell: '5.5 *', rows: [BASE_ROWS[0], ['09.11.2026', 'Funktionen', '4.5 *']] }))
  assert.deepEqual(both.unreleased.map((entry) => entry.title), ['Funktionen'])
  const two = readGradesPage(gradesPage({ rows: [['02.11.2026', 'Gleichungen', '5 *'], ['09.11.2026', 'Funktionen', '4.5 *']] }))
  assert.deepEqual(two.unreleased.map((entry) => entry.title), ['Gleichungen', 'Funktionen'])
})

test('a star in a nested detail row beside the exams counts for the course', () => {
  const page = readGradesPage(gradesPage({ rows: BASE_ROWS, extraCell: '<span>Noch offen *</span>' }))
  assert.deepEqual(page.unreleased, [{ courseId: 'MA-4a-He', course: 'Mathematik', title: '', date: '' }])
})

test('tooltips, scripts, the legend and text outside the grades table are no star', () => {
  const page = readGradesPage(gradesPage({
    rows: BASE_ROWS,
    extraCell: '<div class="mdl-tooltip" for="x">Mit * markierte Noten sind nicht freigegeben</div><script>var a = 2 * 3</script>',
    outside: '<p>* = Note noch nicht freigegeben</p><script>var b = 2 * 3</script><div>Schnitt *</div>',
  }))
  assert.deepEqual(page.unreleased, [])
  assert.equal(page.grades.length, 2)
  const legendRow = readGradesPage(gradesPage({ rows: [...BASE_ROWS, ['', 'Markierung * = nicht freigegeben', '', '']] }))
  assert.deepEqual(legendRow.unreleased, [])
})

test('a page that lost rows is not read, with no stars either', () => {
  assert.deepEqual(readGradesPage('<html><body>Inaktivitätslimit überschritten</body></html>'), { grades: [], unreleased: [] })
})

// --- the diff and the notice -----------------------------------------------------------------------------------

const mark = (courseId, title, markValue = 5, date = '2026-11-02') => ({ id: `web:${courseId}:${date}:${title}`, course: 'Mathematik', courseId, subject: 'Mathematik', title, date, mark: markValue, weight: 1, confirmed: true, courseGrade: null, comment: '' })
const star = (title = '', date = '', courseId = 'MA') => ({ courseId, course: 'Mathematik', title, date })
const snap = (grades, unreleased) => ({ grades, events: [], exams: [], absences: [], messages: [], ...(unreleased ? { unreleasedGrades: unreleased } : {}) })
const unreleasedChanges = (previous, next, settings = {}) => diffSnapshots(previous, next, settings, '2026-11-20').filter((change) => String(change.id).startsWith('unreleased:'))

test('a new star is announced once as a grade notice with the shared id', () => {
  const grades = [mark('MA', 'Gleichungen'), mark('MA', 'Funktionen', 4.5, '2026-11-09')]
  const [change, ...more] = unreleasedChanges(snap(grades, []), snap(grades, [star('Funktionen', '2026-11-09')]))
  assert.equal(more.length, 0)
  assert.equal(change.id, 'unreleased:MA:2026-11-09:Funktionen:2')
  assert.equal(change.category, 'grade')
  assert.equal(change.title, 'Note eingetragen')
  assert.equal(change.body, 'Mathematik · Funktionen: noch nicht freigegeben')
  assert.equal(change.target, 'grades')
  assert.equal(change.courseId, 'MA')
  const course = unreleasedChanges(snap(grades, []), snap(grades, [star()]))[0]
  assert.equal(course.id, 'unreleased:MA:::2')
  assert.equal(course.body, 'Mathematik: noch nicht freigegeben')
})

test('a previous snapshot without the field is a baseline, an empty array is a real none', () => {
  const grades = [mark('MA', 'Gleichungen')]
  assert.deepEqual(unreleasedChanges(snap(grades), snap(grades, [star()])), [])
  assert.equal(unreleasedChanges(snap(grades, []), snap(grades, [star()])).length, 1)
  // The next snapshot without the field (an unread grades page) is no news either.
  assert.deepEqual(unreleasedChanges(snap(grades, []), snap(grades)), [])
})

test('a star that stays, or flaps away and back, gives one notice id; after a release the next star is news again', () => {
  const grades = [mark('MA', 'Gleichungen')]
  const first = unreleasedChanges(snap(grades, []), snap(grades, [star()]))
  assert.deepEqual(unreleasedChanges(snap(grades, [star()]), snap(grades, [star()])), [])
  const back = unreleasedChanges(snap(grades, []), snap(grades, [star()]))
  assert.equal(back[0].id, first[0].id, 'a flapping star repeats the same id, so the dedupe holds')
  const released = [...grades, mark('MA', 'Funktionen', 4.5, '2026-11-09')]
  const again = unreleasedChanges(snap(released, []), snap(released, [star()]))
  assert.equal(again[0].id, 'unreleased:MA:::2')
  assert.notEqual(again[0].id, first[0].id)
})

test('a star moving between the course and its exam is not news; a second exam with its own star is', () => {
  const grades = [mark('MA', 'Gleichungen')]
  assert.deepEqual(unreleasedChanges(snap(grades, [star()]), snap(grades, [star('Funktionen', '2026-11-09')])), [])
  assert.deepEqual(unreleasedChanges(snap(grades, [star('Funktionen', '2026-11-09')]), snap(grades, [star()])), [])
  const added = unreleasedChanges(snap(grades, [star('Funktionen', '2026-11-09')]), snap(grades, [star('Funktionen', '2026-11-09'), star('Vektoren', '2026-11-16')]))
  assert.deepEqual(added.map((change) => change.id), ['unreleased:MA:2026-11-16:Vektoren:1'])
  const two = unreleasedChanges(snap(grades, []), snap(grades, [star('Funktionen', '2026-11-09'), star('Vektoren', '2026-11-16')]))
  assert.equal(two.length, 2)
})

test('with the grade setting off there is no unreleased notice', () => {
  const grades = [mark('MA', 'Gleichungen')]
  assert.deepEqual(unreleasedChanges(snap(grades, []), snap(grades, [star()]), { grades: false }), [])
  assert.deepEqual(unreleasedChanges(snap(grades, []), snap(grades, [star()]), { enabled: false }), [])
})

test('an unreleased notice is no mark: not grouped, not redacted, not a grade target, not in the grade count', () => {
  const grades = [mark('MA', 'Gleichungen')]
  const notice = unreleasedChanges(snap(grades, []), snap(grades, [star()]))[0]
  const realGrades = [...grades, mark('MA', 'Funktionen', 4.5, '2026-11-09'), mark('MA', 'Vektoren', 5.5, '2026-11-16')]
  const withNew = diffSnapshots(snap(grades, []), snap(realGrades, [star()]), {}, '2026-11-20')
  assert.equal(withNew.filter((change) => change.category === 'grade' && !String(change.id).startsWith('unreleased:')).length >= 1, true)
  const grouped = groupGradeChanges([notice, { ...notice, id: 'unreleased:MA:::9' }])
  assert.equal(grouped.length, 2, 'two unreleased notices are not folded into "2 neue Noten"')
  assert.equal(grouped.every((change) => !/neue Noten/u.test(change.title)), true)
  assert.deepEqual(redactGradeChange(notice), notice)
  assert.deepEqual(prepareGradeNotifications([notice], true), [notice])
  assert.deepEqual(newGradeTargetIds([notice]), [])
})

test('the normal new-grade notice still comes when the mark is released after the star', () => {
  const before = [mark('MA', 'Gleichungen')]
  const after = [...before, mark('MA', 'Funktionen', 4.5, '2026-11-09')]
  const changes = diffSnapshots(snap(before, [star('Funktionen', '2026-11-09')]), snap(after, []), {}, '2026-11-20')
  const grade = changes.filter((change) => change.category === 'grade')
  assert.equal(grade.length, 1)
  assert.match(grade[0].title, /Neue Note/u)
  assert.equal(String(grade[0].id).startsWith('unreleased:'), false)
})

test('the web push words the unreleased notice in English for an English browser', () => {
  const grades = [mark('MA', 'Gleichungen')]
  const notice = unreleasedChanges(snap(grades, []), snap(grades, [star('Funktionen', '2026-11-09')]))[0]
  const de = noticesFor('sync', [notice], 'de').notices[0]
  const en = noticesFor('sync', [notice], 'en').notices[0]
  assert.equal(de.title, 'Note eingetragen')
  assert.match(de.body, /noch nicht freigegeben$/u)
  assert.equal(en.title, 'Grade entered')
  assert.match(en.body, /Mathematik · Funktionen: not released yet$/u)
})

// --- ranges ---------------------------------------------------------------------------------------------------

test('the school year runs 1 August to 31 July around today and widens to the printed semester', () => {
  assert.deepEqual(schoolYearRange('2026-12-10'), { start: '2026-08-01', end: '2027-07-31' })
  assert.deepEqual(schoolYearRange('2027-03-01'), { start: '2026-08-01', end: '2027-07-31' })
  assert.deepEqual(schoolYearRange('2026-08-01'), { start: '2026-08-01', end: '2027-07-31' })
  assert.deepEqual(schoolYearRange('2026-12-10', { start: '2026-07-27', end: '2027-08-08' }), { start: '2026-07-27', end: '2027-08-08' })
  assert.deepEqual(checkRange(['2026-11-09', '2026-11-16']), { start: '2026-11-09', end: '2026-11-23' })
  assert.equal(checkRange([]), null)
})

test('a range answer is usable only with its closing data tag and at least one event', () => {
  const xml = (inner, close = '</data>') => `<?xml version='1.0' encoding='utf-8' ?><data>${inner}${close}`
  assert.equal(rangeAnswerUsable(xml('<event id="1"></event>')), true)
  assert.equal(rangeAnswerUsable(xml('<event id="1"></event>', '')), false)
  assert.equal(rangeAnswerUsable(xml('')), false)
  assert.equal(rangeAnswerUsable(''), false)
  assert.equal(rangeAnswerUsable('<html>Fehler</html>'), false)
})

test('ids: identity wins over the positional id attribute, and the positional id stays when identity is blank', () => {
  const event = (attr, identity) => `<event id='${attr}'><start_date><![CDATA[2026-11-16 08:15]]></start_date><end_date><![CDATA[2026-11-16 09:00]]></end_date><text><![CDATA[Zaubertrank]]></text><identity><![CDATA[${identity}]]></identity><event_type><![CDATA[0_stp]]></event_type></event>`
  const [stable] = parseSchedulerXml(`<data>${event('7', '41_rv_-41')}</data>`)
  const [positional] = parseSchedulerXml(`<data>${event('7', '')}</data>`)
  assert.equal(stable.id, '41_rv_-41')
  assert.equal(positional.id, '7')
})

// --- a full read against a fake school ------------------------------------------------------------------------

const cdata = (value) => `<![CDATA[${value}]]>`
const xmlEvent = ({ identity, start, end, text, type, room = '', comment = '' }) =>
  `<event id='9'><start_date>${cdata(start)}</start_date><end_date>${cdata(end)}</end_date><text>${cdata(text)}</text><kommentar>${cdata(comment)}</kommentar>` +
  `<zimmerkuerzel>${cdata(room)}</zimmerkuerzel><identity>${cdata(identity)}</identity><markierung>${cdata('none')}</markierung><event_type>${cdata(type)}</event_type><kurskuerzel>${cdata(type === '0_stp' ? 'ZT-4a-Tst' : '')}</kurskuerzel></event>`
const answer = (events) => `<?xml version='1.0' encoding='utf-8' ?><data>${events.map(xmlEvent).join('')}</data>`
const lessonOf = (monday, identity = '11_rv_-11') => ({ identity, start: `${monday} 08:15`, end: `${monday} 09:00`, text: 'Zaubertrank', type: '0_stp', room: 'T3' })
const trmOf = (identity, start, end, text, comment = '') => ({ identity, start, end, text, type: '5_trm', comment })
const BASE = 'https://www.schulnetz-ag.ch/aksa'
const session = { php: 'php', id: 'abc123', transid: 't0', userAgent: 'KantiTest' }
const pageWith = (transid, pageId) => `<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=${transid}">Noten</a>
<script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=schueleransicht&id=abc123&transid=${transid}&pageid=${pageId}')</script></body></html>`

/** [answerFor(url)] gives the scheduler body or an object { status }. */
const school = (answerFor) => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    assert.equal(init.method || 'GET', 'GET')
    const target = String(url)
    calls.push(target)
    let status = 200
    let body = '<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=t1">Noten</a></body></html>'
    if (target.includes('scheduler_processor')) {
      const given = answerFor(target)
      if (typeof given === 'object') { status = given.status; body = '' } else body = given
    } else if (target.includes('pageid=22202')) body = pageWith('aa22202', '22202')
    else if (target.includes('pageid=21312')) body = pageWith('bb21312', '21312')
    return { status, headers: { get: () => '' }, text: async () => body }
  }
  return { calls, fetchImpl, schedulers: (pageId) => calls.filter((url) => url.includes('scheduler_processor') && url.includes(`pageid=${pageId}`)) }
}
const NOW = '2026-11-12T10:00:00Z'
const TODAY = '2026-11-12'
const range = (url) => ({ min: new URL(url).searchParams.get('min_date'), max: new URL(url).searchParams.get('max_date') })
const storedAppointment = (id, start, end, text) => ({ id, start, end, text, comment: '', room: 'Aula', teachers: [], courseId: '', courseName: text, status: '', eventType: 'event', color: '', timetableText: text })
const storedLesson = (monday) => ({ id: 'old', start: `${monday}T08:15:00`, end: `${monday}T09:00:00`, text: 'Zaubertrank', courseName: 'Zaubertrank', courseId: 'ZT-4a-Tst', teachers: [], status: '', eventType: '0_stp', room: 'T3' })

test('a full read asks for the school year once for lessons and once for exams, and the Termine come from it', async () => {
  const fake = school((url) => (url.includes('pageid=22202') ? answer([
    lessonOf('2026-11-09'), lessonOf('2026-11-23', '12_rv_-12'),
    trmOf('trm1', '2026-12-05 00:00:00', '2026-12-06 00:00:00', 'Sporttag', 'Turnhalle'),
    trmOf('trm2', '2026-12-07 00:00:00', '2026-12-10 00:00:00', 'Projektwoche'),
    trmOf('trm3', '2026-12-15 17:00:00', '2026-12-15 19:00:00', 'Elternabend'),
  ]) : answer([{ identity: 'pru7', start: '2026-12-02 08:15', end: '2026-12-02 09:00', text: 'Prüfung Zaubertrank', type: '1_pru' }])))
  const outside = storedAppointment('term-future', '2027-09-01', '2027-09-01', 'Herbstanlass')
  const old = storedAppointment('term-old', '2026-12-01', '2026-12-01', 'Alter Termin')
  const read = await scrapeWithSession(BASE, session, fake.fetchImpl, { today: TODAY, now: NOW, previousEvents: [storedLesson('2026-11-09'), old, outside], weekFetched: {} })
  const lessonRequests = fake.schedulers('22202')
  assert.equal(lessonRequests.length, 1)
  assert.deepEqual(range(lessonRequests[0]), { min: '2026-08-01', max: '2027-07-31' })
  assert.equal(fake.schedulers('21312').length, 1)
  assert.equal(fake.calls.some((url) => url.includes('pageid=22108')), false)
  assert.ok(read.termineFetchedAt, 'a good range answer stamps the appointments')
  const appointments = read.events.filter((event) => event.eventType === 'event')
  assert.deepEqual(appointments.map((event) => event.text).sort(), ['Elternabend', 'Herbstanlass', 'Projektwoche', 'Sporttag'])
  const sport = appointments.find((event) => event.text === 'Sporttag')
  assert.equal(sport.room, '')
  assert.equal(sport.comment, 'Turnhalle')
  assert.equal(sport.courseName, 'Sporttag')
  assert.equal(sport.timetableText, 'Sporttag')
  assert.equal(sport.start, '2026-12-05')
  assert.equal(sport.end, '2026-12-05', 'an all-day entry ends on its LAST day')
  assert.equal(appointments.find((event) => event.text === 'Projektwoche').end, '2026-12-09')
  assert.equal(appointments.find((event) => event.text === 'Elternabend').start, '2026-12-15T17:00:00')
  assert.equal(appointments.some((event) => event.text === 'Alter Termin'), false, 'the old Terminliste row is replaced')
  assert.equal(appointments.some((event) => event.text === 'Herbstanlass'), true, 'after the range end it stays')
})

test('weeks inside the semester span are stamped read, also empty ones; weeks outside are not', async () => {
  const fake = school((url) => (url.includes('pageid=22202') ? answer([lessonOf('2026-11-09')]) : "<?xml version='1.0' encoding='utf-8' ?><data></data>"))
  const read = await scrapeWithSession(BASE, session, fake.fetchImpl, { today: TODAY, now: NOW, previousEvents: [], weekFetched: {}, weekSpanStart: '2026-11-02', weekSpanEnd: '2026-11-22' })
  assert.deepEqual(Object.keys(read.weekRead).sort(), ['2026-11-02', '2026-11-09', '2026-11-16'])
  assert.equal(read.weekRead['2026-08-03'], undefined)
  assert.equal(read.weekRead['2026-11-23'], undefined)
  assert.equal(read.weekFetched['2026-11-16'], '2026-11-12T10:00:00Z')
})

test('a grade check asks for this and next week in one request and never touches the appointments', async () => {
  const fake = school((url) => (url.includes('pageid=22202') ? answer([lessonOf('2026-11-09'), trmOf('trm9', '2026-11-13 00:00:00', '2026-11-14 00:00:00', 'Neuer Anlass')]) : ''))
  const kept = storedAppointment('term-keep', '2026-12-01', '2026-12-01', 'Bleibt')
  const read = await scrapeWithSession(BASE, session, fake.fetchImpl, { gradesOnly: true, today: TODAY, now: NOW, previousEvents: [storedLesson('2026-11-09'), kept], weekFetched: {} })
  const requests = fake.schedulers('22202')
  assert.equal(requests.length, 1)
  assert.deepEqual(range(requests[0]), { min: '2026-11-09', max: '2026-11-23' })
  assert.equal(read.termineFetchedAt, '', 'a grade check does not replace the appointments')
  assert.equal(read.events.some((event) => event.text === 'Bleibt'), true)
})

for (const [name, bad] of [
  ['no closing data tag', (url) => `<?xml version='1.0' encoding='utf-8' ?><data>${xmlEvent(lessonOf('2026-11-09'))}`],
  ['an empty answer while lessons are stored', () => "<?xml version='1.0' encoding='utf-8' ?><data></data>"],
  ['an HTTP error', () => ({ status: 500 })],
]) {
  test(`an unusable year answer (${name}) falls back to the weeks and wipes nothing`, async () => {
    const fake = school((url) => {
      if (!url.includes('pageid=22202')) return "<?xml version='1.0' encoding='utf-8' ?><data></data>"
      const { min, max } = range(url)
      const wide = Date.parse(max) - Date.parse(min) > 8 * 86_400_000
      return wide ? bad(url) : answer([lessonOf('2026-11-09')])
    })
    const stored = [storedLesson('2026-11-09'), storedLesson('2026-11-02'), storedAppointment('term-1', '2026-12-01', '2026-12-01', 'Bleibt')]
    const read = await scrapeWithSession(BASE, session, fake.fetchImpl, { today: TODAY, now: NOW, previousEvents: stored, weekFetched: { '2026-11-02': '2026-11-01T00:00:00Z' } })
    assert.ok(fake.schedulers('22202').length > 1, 'the per-week reads ran in the same read')
    assert.equal(read.events.filter((event) => event.eventType === '0_stp' && event.start.startsWith('2026-11-02')).length, 1, 'a stored week that the fallback did not read stays')
    assert.equal(read.events.some((event) => event.text === 'Bleibt'), true)
    assert.equal(read.termineFetchedAt, '')
  })
}

// --- the stored contract (uploads) ---------------------------------------------------------------------------

test('termineFetchedAt: both stamps the newer side wins, also empty; one stamp that side; none the upload', () => {
  const server = { events: [storedLesson('2026-11-09'), storedAppointment('s', '2026-12-01', '2026-12-01', 'Server')], termineFetchedAt: '2026-11-12T10:00:00Z' }
  const upload = (stamp, events) => ({ events: [storedLesson('2026-11-09'), ...events], ...(stamp ? { termineFetchedAt: stamp } : {}) })
  const phone = [storedAppointment('p', '2026-12-02', '2026-12-02', 'Phone')]
  const names = (value) => value.events.filter((event) => event.eventType === 'event').map((event) => event.text)
  assert.deepEqual(names(keepServerTermine(server, upload('2026-11-12T09:00:00Z', phone))), ['Server'])
  assert.deepEqual(names(keepServerTermine(server, upload('2026-11-12T11:00:00Z', phone))), ['Phone'])
  assert.deepEqual(names(keepServerTermine(server, upload('2026-11-12T11:00:00Z', []))), [], 'a newer empty list wins')
  assert.deepEqual(names(keepServerTermine(server, upload('', phone))), ['Server'], 'only the server has a stamp')
  assert.deepEqual(names(keepServerTermine({ events: server.events }, upload('2026-11-12T11:00:00Z', phone))), ['Phone'], 'only the upload has a stamp')
  assert.deepEqual(names(keepServerTermine({ events: server.events }, upload('', phone))), ['Phone'], 'neither: today\'s rule')
  assert.equal(termineWinner('', ''), 'upload')
})

const invoke = async (runtime, method, path, headers = {}, body = '') => {
  const request = Readable.from(body ? [Buffer.from(body)] : [])
  request.method = method
  request.headers = headers
  request.socket = { remoteAddress: '198.51.100.10' }
  let status = 0
  let payload = ''
  assert.equal(await runtime.handle(request, { writeHead(code) { status = code }, end(value) { payload = value || '' } }, new URL(`http://127.0.0.1${path}`)), true)
  return { status, body: payload ? JSON.parse(payload) : {} }
}

test('uploads: an older app keeps the server\'s appointments and stars; a new app\'s list is adopted with its grades, the empty array too', async () => {
  const root = await mkdtemp(join(tmpdir(), 'schulnetz-year-'))
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, now: () => new Date('2026-11-12T10:00:00Z') })
  try {
    const guest = await runtime.createGuest('203.0.113.81')
    await runtime.linkAccount(guest.accountId, { baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: '0123456789abcdef01234567', refreshToken: 'synthetic-refresh-token-long-enough' })
    const headers = { authorization: `Bearer ${guest.token}`, 'x-kanti-guest': guest.accountId, 'content-type': 'application/json' }
    const put = (body) => invoke(runtime, 'PUT', '/api/v1/schulnetz/snapshot', headers, JSON.stringify(body))
    const stored = async () => JSON.parse(await readFile(join(root, 'accounts', guest.accountId, 'snapshot.json'), 'utf8'))
    const grades = [mark('MA', 'Gleichungen')]
    const server = storedAppointment('trm1', '2026-12-05', '2026-12-05', 'Sporttag')
    assert.equal((await put({ grades, events: [server], termineFetchedAt: '2026-11-12T09:00:00Z', unreleasedGrades: [star('Funktionen', '2026-11-09')] })).status, 200)
    let now = await stored()
    assert.deepEqual(now.unreleasedGrades, [star('Funktionen', '2026-11-09')])
    assert.equal(now.termineFetchedAt, '2026-11-12T09:00:00Z')
    // An app from before this update sends neither field: the server keeps both.
    assert.equal((await put({ grades, events: [storedAppointment('term-x', '2026-12-09', '2026-12-09', 'Aus der Terminliste')] })).status, 200)
    now = await stored()
    assert.deepEqual(now.unreleasedGrades, [star('Funktionen', '2026-11-09')])
    assert.deepEqual(now.events.filter((event) => event.eventType === 'event').map((event) => event.text), ['Sporttag'])
    assert.equal(now.termineFetchedAt, '2026-11-12T09:00:00Z')
    // A new app with its own grades: theirs are adopted, an empty array is a real none.
    assert.equal((await put({ grades, events: [], termineFetchedAt: '2026-11-12T10:00:00Z', unreleasedGrades: [] })).status, 200)
    now = await stored()
    assert.deepEqual(now.unreleasedGrades, [])
    assert.deepEqual(now.events.filter((event) => event.eventType === 'event'), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('5_trm hidden in Schulnetz and not switchable: stored appointments and their stamp stay, the lessons still come', async () => {
  // The plan page lists 5_trm as hidden (mouse-over link) and the toggle is refused: the type stays unread.
  const link = (code, visible) => `<a href="index.php?pageid=22202&amp;id=abc123&amp;transid=aa22202&amp;eventtype=${code}" class="mdl-button${visible ? ' mdl-button--raised' : ''}" style="color: black;">${code}</a>`
  const hiddenPlan = `<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=aa22202">Noten</a>${link('0_stp', true)}${link('5_trm', false)}${link('1_pru', true)}
    <script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=schueleransicht&id=abc123&transid=aa22202&pageid=22202')</script></body></html>`
  const calls = []
  const fetchImpl = async (url) => {
    const target = String(url)
    calls.push(target)
    let body = '<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=t1">Noten</a></body></html>'
    if (target.includes('eventtype=')) body = hiddenPlan
    else if (target.includes('scheduler_processor')) body = target.includes('pageid=22202') ? answer([lessonOf('2026-11-09')]) : answer([])
    else if (target.includes('pageid=22202')) body = hiddenPlan
    return { status: 200, headers: { get: () => '' }, text: async () => body }
  }
  const kept = storedAppointment('term-1', '2026-12-01', '2026-12-01', 'Bleibt')
  const read = await scrapeWithSession(BASE, session, fetchImpl, { today: TODAY, now: NOW, previousEvents: [storedLesson('2026-11-09'), kept], weekFetched: {}, agendaPending: async () => {} })
  assert.equal(read.events.some((event) => event.text === 'Bleibt'), true)
  assert.equal(read.termineFetchedAt, '')
})

// --- the identity switch -------------------------------------------------------------------------------------

const MONDAY = '2026-11-09'
const asLesson = (id, day, from, to, text = 'Zaubertrank', room = 'T3') => ({ id, start: `${day}T${from}:00`, end: `${day}T${to}:00`, text, courseName: text, courseId: 'ZT-4a-Tst', teachers: [], status: '', eventType: '0_stp', room, color: '', comment: '', timetableText: text, marker: '' })
const asExam = (id, day, from, to, text = 'Prüfung Zaubertrank', room = 'T3') => ({ id, start: `${day}T${from}:00`, end: `${day}T${to}:00`, text, courseName: text, courseId: '', teachers: [], status: '', eventType: '1_pru', room, color: '', comment: '', timetableText: text })
const full = (events, exams = []) => ({ grades: [], events, exams, absences: [], messages: [], weekRead: {} })
const feed = (previous, next) => diffSnapshots(previous, next, {}, '2026-11-08').map((change) => `${change.category}:${change.title}`)

test('the first read after the update announces nothing: positional ids become identities', () => {
  const positional = full([asLesson('0', MONDAY, '08:15', '09:00'), asLesson('1', '2026-11-10', '10:00', '10:45', 'Sternkunde'), asLesson('0', '2026-11-16', '08:15', '09:00')], [asExam('0', '2026-12-02', '08:15', '09:00')])
  const stable = full([asLesson('11_rv_-11', MONDAY, '08:15', '09:00'), asLesson('12_rv_-12', '2026-11-10', '10:00', '10:45', 'Sternkunde'), asLesson('13_rv_-13', '2026-11-16', '08:15', '09:00')], [asExam('pru7', '2026-12-02', '08:15', '09:00')])
  assert.deepEqual(feed(positional, stable), [])
})

test('a real change in the same read is still announced, once each', () => {
  const positional = full([asLesson('0', MONDAY, '08:15', '09:00'), asLesson('1', '2026-11-10', '10:00', '10:45', 'Sternkunde')], [asExam('0', '2026-12-02', '08:15', '09:00')])
  const stable = full([asLesson('11_rv_-11', MONDAY, '08:15', '09:00', 'Zaubertrank', 'T4'), asLesson('12_rv_-12', '2026-11-10', '10:00', '10:45', 'Sternkunde')], [asExam('pru7', '2026-12-02', '09:00', '09:45')])
  assert.deepEqual(feed(positional, stable).sort(), ['exam:Prüfung verschoben', 'timetable:Raum geändert'])
})

test('a lesson or exam with a stable id that moves to another week is one change, not removed plus new', () => {
  const before = full([asLesson('11_rv_-11', MONDAY, '08:15', '09:00')], [asExam('pru7', '2026-12-02', '08:15', '09:00')])
  const after = full([asLesson('11_rv_-11', '2026-11-18', '10:00', '10:45')], [asExam('pru7', '2026-12-09', '08:15', '09:00')])
  const changes = feed(before, after)
  assert.equal(changes.length, 2)
  assert.equal(changes.some((change) => /entfernt|Neue Lektion|Neue Prüfung|entfällt/u.test(change)), false, changes.join(', '))
})

test('a really cancelled lesson and a really new appointment are announced after the switch; a past one is not', () => {
  const positional = full([asLesson('0', MONDAY, '08:15', '09:00')])
  const gone = full([])
  assert.equal(feed(positional, gone).length, 1)
  const withTermin = (stamp) => ({ ...full([asLesson('11_rv_-11', MONDAY, '08:15', '09:00'), storedAppointment('trm1', stamp, stamp, 'Elternabend')]) })
  assert.deepEqual(feed(full([asLesson('11_rv_-11', MONDAY, '08:15', '09:00')]), withTermin('2026-11-02')), [], 'a past appointment is no news')
  assert.deepEqual(feed(full([asLesson('11_rv_-11', MONDAY, '08:15', '09:00')]), withTermin('2026-12-02')), ['event:Neuer Termin'])
})

test('the first appointments from the timetable are a baseline; a later new one is announced', () => {
  const lesson = asLesson('11_rv_-11', MONDAY, '08:15', '09:00')
  const termin = storedAppointment('trmfrn_1', '2026-12-02', '2026-12-02', 'Laternenfest')
  const stamped = (events, at) => ({ ...full(events), termineFetchedAt: at })
  assert.deepEqual(feed(full([lesson]), stamped([lesson, termin], '2026-11-10T08:00:00.000Z')), [])
  assert.deepEqual(feed(stamped([lesson], '2026-11-10T07:00:00.000Z'), stamped([lesson, termin], '2026-11-10T08:00:00.000Z')), ['event:Neuer Termin'])
})

test('an appointment without an end time is stored without one', () => {
  const open = terminFromScheduler({ id: 'trm5', start: '2026-12-02T18:00:00', end: '2026-12-02T18:00:00', text: 'Chorprobe' })
  assert.equal(open.start, '2026-12-02T18:00:00')
  assert.equal(open.end, '2026-12-02')
  const timed = terminFromScheduler({ id: 'trm6', start: '2026-12-02T18:00:00', end: '2026-12-02T19:30:00', text: 'Chorprobe' })
  assert.equal(timed.end, '2026-12-02T19:30:00')
})

test('stored appointments without a date go when the year answer replaces the list', () => {
  const undated = { ...storedAppointment('3', '', '', 'Rest'), start: '', end: '' }
  const later = storedAppointment('term-1', '2027-10-04', '2027-10-04', 'Herbstanlass')
  assert.deepEqual(replaceAppointments([undated, later], [], '2026-08-01', '2027-07-31'), [later])
})

// --- the fixture the phone (SharedStarFixtureTest.kt) reads too: same stars, same change ids ---------------------

test('the shared synthetic grades pages give the entries and change ids the phone expects', async () => {
  const dir = new URL('../android/core/src/test/resources/schulnetz/', import.meta.url)
  const expected = JSON.parse(await readFile(new URL('unreleased-stars.expected.json', dir), 'utf8'))
  for (const name of ['rows', 'courses']) {
    const layout = expected[name]
    const page = readGradesPage(await readFile(new URL(layout.page, dir), 'utf8'))
    assert.deepEqual(page.unreleased.map(({ courseId, title, date }) => ({ courseId, title, date })), layout.entries, name)
    assert.equal(page.grades.filter((grade) => grade.mark != null).length, layout.marks, name)
    assert.equal(page.grades.filter((grade) => grade.mark == null).length, layout.rowsWithoutMark, name)
    const mk = (unreleasedGrades) => ({ grades: page.grades, events: [], exams: [], absences: [], messages: [], unreleasedGrades })
    const ids = diffSnapshots(mk([]), mk(page.unreleased), {}, '2026-11-20').filter((change) => String(change.id).startsWith('unreleased:')).map((change) => change.id)
    assert.deepEqual(ids, layout.ids, name)
  }
})
