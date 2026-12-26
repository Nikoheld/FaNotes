// The Kanti+ tab: the view helpers (today, exams, week grid) and (FANOTES_KANTI_DESKTOP=1) the real Electron app
// with a fake Kanti+ data source: the ribbon button only while linked, every section from a fake snapshot, the averages,
// a lesson click that opens its day note, and a grade notification that opens Noten once (later ribbon clicks open Heute).
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { createServer } from 'vite'
import { connectApp } from './lib/connect-app.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lesson = (id, day, from, to, subject, extra = {}) => ({ id, start: `${day}T${from}:00`, end: `${day}T${to}:00`, text: subject, comment: '', room: 'B101', teachers: ['MUE'], courseId: subject, courseName: subject, status: '', eventType: '0_stp', timetableText: subject, marker: '', substitute: '', ...extra })
const exam = (id, day, subject, extra = {}) => lesson(id, day, '10:00', '10:45', subject, { eventType: 'exam', timetableText: `Prüfung ${subject}`, ...extra })
const grade = (id, subject, mark, extra = {}) => ({ id, course: subject, courseId: subject, subject, title: `Test ${id}`, date: '2026-12-01', mark, weight: 1, ...extra })
const addDays = (day, days) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10) }
const zurichToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const mondayOf = (day) => { const [y, m, d] = day.split('-').map(Number); return addDays(day, -((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7)) }

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const view = await server.ssrLoadModule('/src/lib/schulnetz/kantiView.ts')
  const day = '2026-12-09' // a Wednesday
  const snapshot = {
    revision: 1, grades: [],
    events: [
      lesson('a', day, '09:00', '09:45', 'Deutsch'), lesson('b', day, '08:00', '08:45', 'Mathematik', { marker: 'cancelled' }),
      lesson('c', '2026-12-07', '08:00', '08:45', 'Mathematik'), lesson('d', '2026-12-13', '08:00', '08:45', 'Mathematik'),
      lesson('e', '2026-12-14', '08:00', '08:45', 'Physik', { substitute: 'HUB' }), exam('x', '2026-12-10', 'Physik'),
    ],
    exams: [exam('x', '2026-12-10', 'Physik'), exam('y', '2026-12-30', 'Chemie'), exam('z', '2026-12-01', 'Alt')],
  }
  assert.deepEqual(view.lessonsOn(snapshot, day).map((l) => [l.subject, l.state]), [['Mathematik', 'cancelled'], ['Deutsch', '']], 'today in order, with the state')
  assert.deepEqual(view.upcomingExams(snapshot, day, 14).map((e) => e.subject), ['Physik'], 'only the next 14 days')
  assert.deepEqual(view.upcomingExams(snapshot, day).map((e) => e.subject), ['Physik', 'Chemie'], 'all upcoming exams, no past one')
  assert.equal(view.lessonsOn(snapshot, '2026-12-10').length, 0, 'an exam is not a lesson')
  assert.equal(view.mondayOf('2026-12-13'), '2026-12-07', 'a Sunday belongs to the week before')
  assert.deepEqual(view.weekBounds(snapshot, day), { first: '2026-12-07', last: '2026-12-14' })
  // the week timetable: one time axis (whole hours, at least 07:00-15:00 like Kanti+ in the browser), each lesson
  // placed by its own start and end, never by another day's start times
  const week = view.weekTimeline(snapshot, '2026-12-07')
  assert.deepEqual(week.days, ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'])
  assert.deepEqual([week.low, week.high, week.count], [7 * 60, 15 * 60, 3])
  assert.deepEqual(week.placed['2026-12-09'].map((p) => [p.lesson.subject, p.start, p.end, p.lane, p.lanes]), [['Mathematik', 480, 525, 0, 1], ['Deutsch', 540, 585, 0, 1]])
  assert.deepEqual(week.placed['2026-12-08'], [], 'a free day stays empty')
  assert.equal(view.weekTimeline(snapshot, '2026-12-14').placed['2026-12-14'][0].lesson.state, 'substituted')
  {
    // odd start times on one day, a double lesson, a lesson without an end, an early and a late one
    const d = '2026-12-14', e = '2026-12-15'
    const odd = view.weekTimeline({ events: [
      lesson('m1', d, '07:45', '08:30', 'A'), lesson('m2', d, '08:35', '09:20', 'B'),
      lesson('t1', e, '08:15', '09:00', 'spm'), lesson('t2', e, '09:00', '10:30', 'Doppel'), lesson('t3', e, '16:45', '16:45', 'Ohne Ende'),
      lesson('t4', e, '17:30', '18:20', 'Spät'),
    ] }, d)
    assert.deepEqual([odd.low, odd.high], [7 * 60, 19 * 60], 'the axis widens to whole hours around the week')
    assert.deepEqual(odd.placed[d].map((p) => [p.start, p.end]), [[465, 510], [515, 560]], "Monday keeps its own times, Tuesday's 08:15 makes no row there")
    assert.deepEqual(odd.placed[e].map((p) => [p.lesson.subject, p.start, p.end]), [['spm', 495, 540], ['Doppel', 540, 630], ['Ohne Ende', 1005, 1050], ['Spät', 1050, 1100]], 'a lesson without an end gets 45 minutes')
  }
  {
    // parallel lessons share the column side by side; a lesson that starts when another ends reuses its lane
    const d = '2026-12-18'
    const lanes = view.lanesOf([
      view.toLesson(lesson('p1', d, '07:45', '08:30', 'Hdeu_G26D')), view.toLesson(lesson('p2', d, '07:45', '08:30', 'Heng_G26D')),
      view.toLesson(lesson('p3', d, '08:00', '09:00', 'Drei')), view.toLesson(lesson('p4', d, '08:30', '09:15', 'Vier')),
      view.toLesson(lesson('p5', d, '10:00', '10:45', 'Allein')),
    ])
    assert.deepEqual(lanes.map((p) => [p.lesson.subject, p.lane, p.lanes]), [['Hdeu_G26D', 0, 3], ['Heng_G26D', 1, 3], ['Drei', 2, 3], ['Vier', 0, 3], ['Allein', 0, 1]])
  }
  // P2: a task's lesson link while the lesson exists; else (no link, or a lesson that is gone) subject + due day
  {
    const lessons = [...view.lessonsOn(snapshot, day), view.toLesson(lesson('a2', day, '13:00', '13:45', 'Deutsch'))]
    const task = (id, extra) => ({ id, title: id, subject: 'Deutsch', dueDate: day, done: false, ...extra })
    const by = view.tasksByLesson([
      task('linked-by-key', { lesson: { subject: 'Deutsch', start: `${day}T13:00`, key: `a2|${day}T13:00:00` } }),
      task('linked-by-start', { subject: 'Anderes', lesson: { subject: 'Deutsch', start: `${day}T13:00` } }),
      task('dead-link', { lesson: { subject: 'Deutsch', start: '2026-11-01T08:00', key: 'gone' } }),
      task('no-link'),
      task('other-day', { dueDate: '2026-12-10' }),
      task('done', { done: true }),
      task('folded', { subject: 'deutsch ' }),
    ], lessons)
    assert.deepEqual(by.get(`a2|${day}T13:00:00`)?.map((t) => t.id), ['linked-by-key', 'linked-by-start'], 'a link to an existing lesson wins')
    assert.deepEqual(by.get(`a|${day}T09:00:00`)?.map((t) => t.id), ['dead-link', 'no-link', 'folded'], 'dead links and unlinked tasks: the first lesson of the subject on the due day')
    assert.equal([...by.values()].flat().some((t) => t.id === 'done' || t.id === 'other-day'), false)
  }
  console.log('kanti tab: unit checks passed')
} finally {
  await server.close()
}

// ---- real desktop app with a fake data source (FANOTES_KANTI_DESKTOP=1; needs `vite build`, xvfb-run, PLAYWRIGHT_CORE) ----
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_KANTI_DESKTOP === '1' && fs.existsSync(join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) { console.log('kanti tab: desktop part skipped'); process.exit(process.env.FANOTES_KANTI_DESKTOP === '1' ? 77 : 0) }
const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = fs.mkdtempSync(join(process.env.TMPDIR || os.tmpdir(), 'fanotes-kanti-'))
process.on('exit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* best effort */ } })
const home = join(temporary, 'home'), configHome = join(temporary, 'config'), runtime = join(temporary, 'runtime')
const vault = join(home, 'Notizen'), userData = join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData, join(vault, 'Mathe')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.writeFileSync(join(vault, 'Alpha.md'), '# Alpha\n')
const homeworkTasks = (todayDay) => [
  { id: 'hw-linked', title: 'Aufgabe 3', notes: '', subject: 'Mathematik', dueDate: addDays(todayDay, 1), dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', lesson: { subject: 'Mathematik', start: `${todayDay}T08:00`, key: `t0|${todayDay}T08:00:00` } },
  { id: 'hw-dead', title: 'Lesen', notes: '', subject: 'Physik', dueDate: todayDay, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', lesson: { subject: 'Physik', start: '2026-01-05T08:00', key: 'gone' } },
]
fs.writeFileSync(join(userData, 'config.json'), `${JSON.stringify({
  version: 3, vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const today = zurichToday()
const monday = mondayOf(today)
const nextMonday = addDays(monday, 7)
// Today's lessons (whatever weekday it is) plus a Monday-to-Friday week; a week day that is today keeps its own lessons.
const todays = [
  lesson('t0', today, '08:00', '08:45', 'Mathematik', { room: 'B101', teachers: ['MUE'] }),
  lesson('t1', today, '09:00', '09:45', 'Deutsch', { room: 'C202', teachers: ['HUB'], marker: 'cancelled' }),
  lesson('t2', today, '10:15', '11:00', 'Physik', { room: 'A303', teachers: ['KEL'], marker: 'changed', substitute: 'SUB' }),
]
const weekdays = Array.from({ length: 5 }, (_, d) => addDays(monday, d)).filter((d) => d !== today)
const weekLessons = weekdays.map((d, i) => lesson(`w${i}`, d, '13:00', '13:45', ['Geschichte', 'Englisch', 'Biologie', 'Chemie', 'Musik'][i], { room: `D${i}0${i}` }))
// Next week looks like the owner's screenshot: Kanti periods, odd start times on one day (spm 1.4), the same odd 12:15
// on two days, two parallel lessons on Friday, a double lesson and a cancelled one.
const nd = (offset) => addDays(nextMonday, offset)
const nextWeek = [
  lesson('n0', nd(0), '07:45', '08:30', 'Latein', { room: 'E500' }), lesson('n1', nd(0), '08:35', '09:20', 'Deutsch'), lesson('n2', nd(0), '09:30', '10:15', 'Englisch'), lesson('n3', nd(0), '10:25', '11:10', 'Biologie'),
  lesson('n4', nd(1), '08:15', '09:00', 'spm 1.4'), lesson('n5', nd(1), '09:00', '09:45', 'spm 1.4'), lesson('n6', nd(1), '10:25', '11:55', 'Chemie'), lesson('n7', nd(1), '13:15', '14:00', 'Geschichte'),
  lesson('n8', nd(2), '07:45', '08:30', 'Physik', { marker: 'cancelled' }), lesson('n9', nd(2), '08:35', '09:20', 'Musik'), lesson('n10', nd(2), '12:15', '13:00', 'FRA'), lesson('n11', nd(2), '13:15', '14:00', 'Wirtschaft'),
  lesson('n12', nd(3), '10:00', '10:45', 'spm 1.4'), lesson('n13', nd(3), '10:45', '11:30', 'spm 1.4'), lesson('n14', nd(3), '12:15', '13:00', 'Heng'), lesson('n15', nd(3), '16:45', '17:30', 'Sport'),
  lesson('n16', nd(4), '07:45', '08:30', 'Hdeu_G26D'), lesson('n17', nd(4), '07:45', '08:30', 'Heng_G26D'), lesson('n18', nd(4), '08:35', '09:20', 'Informatik'),
]
const clockMin = (value) => Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16))
fs.writeFileSync(join(vault, 'Hausaufgaben.md'), `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks: homeworkTasks(today) })}\n-->\n`)
const base = {
  revision: 1, linked: false, fetchedAt: new Date().toISOString(),
  grades: [
    grade('m1', 'Mathematik', 5.5), grade('m2', 'Mathematik', 4, { weight: 2, date: '2026-12-03' }),
    grade('m3', 'Mathematik', 6, { weight: 0, date: '2026-12-04' }), grade('m4', 'Mathematik', 3, { hidden: true, date: '2026-12-05' }),
    grade('m5', 'Mathematik', 5, { title: 'Durchschnitt', date: '' }),
    grade('d1', 'Deutsch', 4.75), grade('s1', 'Sport', 6),
  ],
  events: [...todays, ...weekLessons, ...nextWeek],
  exams: [exam('e1', addDays(today, 3), 'Physik'), exam('e2', addDays(today, 30), 'Chemie'), exam('e0', addDays(today, -3), 'Vorbei')],
}
const fakeFile = join(temporary, 'fake.json')
const notifyLog = join(temporary, 'notify.log')
const writeFake = (next) => { fs.writeFileSync(fakeFile, JSON.stringify(next)) }
writeFake(base)
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const port = 19_800 + Math.floor(Math.random() * 90)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime, FANOTES_SCHOOL_FAKE: fakeFile, FANOTES_SCHOOL_NOTIFY_LOG: notifyLog, FANOTES_SCHOOL_AUTOCLICK_TAG: 'grade:g-new' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
let browser = null
let failed = false
const ok = (name, pass, detail = '') => { if (!pass) failed = true; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 200)}` : ''}`) }
try {
  const deadline = Date.now() + 60_000
  while (!browser && Date.now() < deadline) {
    try { browser = await connectApp(chromium, port) } catch { await pause(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited: ${output.slice(-400)}`)
  }
  assert.ok(browser, 'no debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await pause(250)
  }
  assert.ok(page, 'no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const diagnostics = page.getByRole('button', { name: 'OK', exact: true })
  if (await diagnostics.isVisible().catch(() => false)) await diagnostics.click()
  const refresh = async () => { await page.evaluate(() => window.dispatchEvent(new Event('fanotes:school-refresh'))); await pause(1200) }
  const ribbon = page.locator('nav.ribbon').getByRole('button', { name: 'Kanti+ öffnen' })
  const tab = (name) => page.getByRole('tab', { name, exact: true })

  // not linked: no extra chrome
  await pause(2500)
  ok('the Kanti+ button is hidden while not linked', (await ribbon.count()) === 0)

  // linked: the button shows after the Calendar one
  writeFake({ ...base, linked: true })
  await refresh()
  await ribbon.waitFor({ timeout: 10_000 })
  const labels = await page.locator('nav.ribbon > button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  ok('the Kanti+ button shows when linked, right after Kalender', labels.indexOf('Kanti+ öffnen') === labels.indexOf('Kalender öffnen') + 1, labels.join(' | '))
  ok('the button has the Kanti+ tooltip', (await ribbon.getAttribute('data-tooltip')) === 'Kanti+')

  // Heute
  await ribbon.click()
  await page.waitForSelector('.kanti-view', { timeout: 20_000 })
  ok('the button is active, Notizen is not', (await ribbon.getAttribute('class'))?.includes('active') === true && !((await page.locator('nav.ribbon').getByRole('button', { name: 'Notizen', exact: true }).getAttribute('class')) ?? '').includes('active'))
  const todayRows = await page.locator('.kanti-pane section').first().locator('.kanti-lesson').allInnerTexts()
  ok('Heute lists the day in order', todayRows.length === 3 && /08:00/u.test(todayRows[0]) && /Mathematik/u.test(todayRows[0]) && /B101/u.test(todayRows[0]) && /MUE/u.test(todayRows[0]) && /09:00/u.test(todayRows[1]) && /10:15/u.test(todayRows[2]), todayRows.join(' || '))
  ok('Heute shows cancelled and substitute', /Entfällt/u.test(todayRows[1]) && /Vertretung/u.test(todayRows[2]) && /SUB/u.test(todayRows[2]), todayRows.slice(1).join(' || '))
  const nearExams = await page.locator('.kanti-pane section').nth(1).locator('.kanti-lesson').allInnerTexts()
  const taskBadges = await page.locator('.kanti-pane section').first().locator('.kanti-lesson').evaluateAll((rows) => rows.map((row) => row.querySelector('[data-testid="kanti-lesson-tasks"]')?.textContent ?? ''))
  ok('a linked task shows on its lesson, a dead link falls back to subject and due day', taskBadges[0] === 'Aufgaben: 1' && taskBadges[1] === '' && taskBadges[2] === 'Aufgaben: 1', JSON.stringify(taskBadges))
  ok('Heute shows only the exams of the next 14 days', nearExams.length === 1 && /Physik/u.test(nearExams[0]), nearExams.join(' || '))

  // a lesson click opens its day note in the subject folder
  await page.locator('.kanti-pane section').first().locator('.kanti-lesson', { hasText: 'Mathematik' }).click()
  await pause(2500)
  const notes = fs.readdirSync(join(vault, 'Mathe')).filter((name) => new RegExp(`^${today} Mathematik\\.`, 'u').test(name))
  ok('a lesson click opens or creates the subject day note', notes.length === 1, notes.join(','))
  ok('the note view replaces the Kanti+ view', (await page.locator('.kanti-view').count()) === 0)

  // Stundenplan
  await ribbon.click()
  await tab('Stundenplan').click()
  await page.waitForSelector('.kanti-week', { timeout: 10_000 })
  const slots = await page.locator('.kanti-slot').count()
  ok('the week grid shows the Monday-to-Friday lessons', slots === (weekdays.length === 5 ? 0 : 3) + weekLessons.length, slots)
  ok('the grid has five day columns', (await page.locator('.kanti-week__day').count()) === 5 && (await page.locator('.kanti-week__head > b').count()) === 5)
  if (weekdays.length === 4) ok("today's column keeps its highlight", (await page.locator(`.kanti-week__day.is-today[data-day="${today}"]`).count()) === 1 && (await page.locator('.kanti-week__head > b.is-today').count()) === 1)
  const before = await page.locator('[data-testid="kanti-week"]').innerText()
  await page.getByRole('button', { name: 'Nächste Woche' }).click()
  await page.waitForSelector('.kanti-slot:has-text("Latein")', { timeout: 10_000 })
  ok('the next week shows its lessons', (await page.locator('.kanti-slot').count()) === nextWeek.length && (await page.locator('[data-testid="kanti-week"]').innerText()) !== before)
  ok('no week beyond the snapshot', await page.getByRole('button', { name: 'Nächste Woche' }).isDisabled())
  if (process.env.FANOTES_KANTI_SHOTS) await page.screenshot({ path: join(process.env.FANOTES_KANTI_SHOTS, 'kanti-week.png') })
  // the time axis: every lesson sits at its own start and is as tall as it lasts, whatever the other days hold
  const geometry = await page.evaluate(() => {
    const body = document.querySelector('.kanti-week__body')
    const box = (element) => { const r = element.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width } }
    const scroller = document.querySelector('.kanti-body')
    return {
      body: body ? { ...box(body), low: Number(body.getAttribute('data-low')), high: Number(body.getAttribute('data-high')) } : null,
      scroller: scroller ? { ...box(scroller), clientHeight: scroller.clientHeight, scrollHeight: scroller.scrollHeight } : null,
      days: [...document.querySelectorAll('.kanti-week__day')].map((day) => ({ day: day.getAttribute('data-day'), ...box(day) })),
      slots: [...document.querySelectorAll('.kanti-slot')].map((slot) => ({ key: slot.getAttribute('data-key'), text: slot.textContent, title: slot.getAttribute('title'), cancelled: slot.classList.contains('is-cancelled'), ...box(slot) })),
    }
  })
  const axis = geometry.body
  ok('the axis spans the week in whole hours (07:00-18:00 for 07:45-17:30)', axis?.low === 7 * 60 && axis?.high === 18 * 60, JSON.stringify(axis))
  const perMinute = axis ? axis.height / (axis.high - axis.low) : 0
  ok('the scale stays readable (at least 0.9 px per minute)', perMinute >= 0.9 - 0.005, perMinute.toFixed(3))
  ok('07:00-18:00 fits the pane at a normal window size, no long scrolling', axis && geometry.scroller && axis.bottom <= geometry.scroller.bottom + 1, `${axis?.bottom} vs ${geometry.scroller?.bottom}`)
  const placed = nextWeek.map((item) => {
    const slot = geometry.slots.find((candidate) => candidate.key === `${item.id}|${item.start}`)
    const column = geometry.days.find((day) => day.day === item.start.slice(0, 10))
    return { item, slot, column, from: clockMin(item.start), to: clockMin(item.end) }
  })
  ok('every lesson has its block in its own day', placed.every((p) => p.slot && p.column && p.slot.left >= p.column.left - 0.5 && p.slot.right <= p.column.right + 0.5), placed.filter((p) => !p.slot).map((p) => p.item.id).join(','))
  const offTop = placed.filter((p) => p.slot && Math.abs(p.slot.top - (axis.top + (p.from - axis.low) * perMinute)) > 1)
  ok("a lesson's top is its start on the scale (no row from another day's start time)", offTop.length === 0, offTop.map((p) => `${p.item.id} ${p.slot.top - axis.top} vs ${(p.from - axis.low) * perMinute}`).join(' | '))
  const offHeight = placed.filter((p) => p.slot && Math.abs(p.slot.height - ((p.to - p.from) * perMinute - 2)) > 1)
  ok('a block is as tall as the lesson lasts', offHeight.length === 0, offHeight.map((p) => `${p.item.id} ${p.slot.height} vs ${(p.to - p.from) * perMinute - 2}`).join(' | '))
  const blockOf = (id) => placed.find((p) => p.item.id === id)?.slot
  ok('a double lesson is twice as tall as a single one', Math.abs((blockOf('n6')?.height ?? 0) + 2 - 2 * ((blockOf('n4')?.height ?? 0) + 2)) <= 1.5, `${blockOf('n6')?.height} / ${blockOf('n4')?.height}`)
  const mondayGap = (blockOf('n1')?.top ?? 0) - (blockOf('n0')?.bottom ?? 0)
  ok("Monday has no hole where Tuesday's 08:15 starts: 07:45-08:30 and 08:35 are 5 minutes apart", Math.abs(mondayGap - (5 * perMinute + 2)) <= 1, mondayGap.toFixed(1))
  const [hdeu, heng] = [blockOf('n16'), blockOf('n17')]
  ok('parallel lessons sit side by side at the same time and do not overlap', hdeu && heng && Math.abs(hdeu.top - heng.top) < 0.5 && (hdeu.right <= heng.left + 0.5 || heng.right <= hdeu.left + 0.5) && Math.abs(hdeu.width - heng.width) < 1, JSON.stringify([hdeu, heng]))
  const overlaps = placed.filter((a) => placed.some((b) => a !== b && a.slot && b.slot && a.slot.left < b.slot.right - 0.5 && b.slot.left < a.slot.right - 0.5 && a.slot.top < b.slot.bottom - 0.5 && b.slot.top < a.slot.bottom - 0.5))
  ok('no two blocks overlap anywhere', overlaps.length === 0, overlaps.map((p) => p.item.id).join(','))
  const physik = blockOf('n8')
  ok('a cancelled lesson keeps its style and says Entfällt', physik?.cancelled === true && /Entfällt/u.test(physik.title ?? '') && /Entfällt/u.test(physik.text ?? ''), JSON.stringify(physik))
  ok('the tooltip names the lesson, its time and room', /^Latein · 07:45–08:30 · E500$/u.test(blockOf('n0')?.title ?? ''), blockOf('n0')?.title)
  // the smallest window the app allows (body min 940x620) with the sidebar open: the week shrinks into the pane, no
  // sideways overflow, and the scale keeps its readable minimum (the pane scrolls instead)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 940, height: 620, deviceScaleFactor: 1, mobile: false })
  await page.waitForFunction(() => window.innerWidth === 940, null, { timeout: 5000 })
  await page.waitForFunction(() => { const body = document.querySelector('.kanti-week__body'); return Boolean(body) && body.getBoundingClientRect().height < 650 }, null, { timeout: 5000 }).catch(() => undefined)
  const narrow = await page.evaluate(() => {
    const week = document.querySelector('.kanti-week')
    const scroller = document.querySelector('.kanti-body')
    const body = document.querySelector('.kanti-week__body')
    const right = Math.max(...[...document.querySelectorAll('.kanti-slot, .kanti-week__head > b')].map((element) => element.getBoundingClientRect().right))
    return { weekScroll: week.scrollWidth - week.clientWidth, paneScroll: scroller.scrollWidth - scroller.clientWidth, right, edge: Math.min(scroller.getBoundingClientRect().right, window.innerWidth), perMinute: body.getBoundingClientRect().height / (Number(body.dataset.high) - Number(body.dataset.low)) }
  })
  ok('a narrow window does not overflow sideways', narrow.weekScroll <= 0 && narrow.paneScroll <= 0 && narrow.right <= narrow.edge + 0.5, JSON.stringify(narrow))
  ok('a low window keeps the readable minimum scale', Math.abs(narrow.perMinute - 0.9) < 0.01, narrow.perMinute)
  if (process.env.FANOTES_KANTI_SHOTS) await page.screenshot({ path: join(process.env.FANOTES_KANTI_SHOTS, 'kanti-week-narrow.png') })
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await page.waitForFunction(() => window.innerWidth > 940, null, { timeout: 5000 })
  await cdp.detach()
  await page.getByRole('button', { name: 'Vorherige Woche' }).click()
  await page.locator('.kanti-slot', { hasText: weekLessons[0] ? weekLessons[0].courseName : 'x' }).first().click()
  await pause(2500)
  const folder = weekLessons[0].courseName
  const created = fs.existsSync(join(vault, folder)) ? fs.readdirSync(join(vault, folder)).filter((name) => name.startsWith(weekLessons[0].start.slice(0, 10))) : []
  ok('a grid lesson click opens or creates its day note', created.length === 1, created.join(','))

  // Noten: hidden by default, the privacy preference of the notifications
  await ribbon.click()
  await tab('Noten').click()
  await page.waitForSelector('.kanti-course', { timeout: 10_000 })
  ok('Noten lists a section per subject', (await page.locator('.kanti-course').count()) === 3)
  ok('marks are hidden by default', (await page.locator('[data-testid="kanti-overall"]').innerText()) === '•••')
  await page.getByRole('button', { name: 'Noten anzeigen' }).click()
  ok('the weighted average of a subject (weight 0, hidden and summary rows left out)', (await page.locator('[data-testid="kanti-avg-Mathematik"]').innerText()) === '4.50', await page.locator('[data-testid="kanti-avg-Mathematik"]').innerText())
  ok('a single mark is its own average', (await page.locator('[data-testid="kanti-avg-Deutsch"]').innerText()) === '4.75')
  ok('Sport keeps its own average', (await page.locator('[data-testid="kanti-avg-Sport"]').innerText()) === '6.00')
  ok('the overall average leaves Sport out', (await page.locator('[data-testid="kanti-overall"]').innerText()) === '4.56', await page.locator('[data-testid="kanti-overall"]').innerText())
  const mathRows = await page.locator('.kanti-course', { hasText: 'Mathematik' }).locator('.kanti-grades li').allInnerTexts()
  ok('newest first, the summary row is not listed, the hidden one says so', mathRows.length === 4 && /Test m4/u.test(mathRows[0]) && /verdeckt/u.test(mathRows[0]) && /Test m1/u.test(mathRows[3]), mathRows.join(' || '))
  await page.getByRole('button', { name: 'Noten verbergen' }).click()
  ok('the marks can be hidden again', (await page.locator('[data-testid="kanti-overall"]').innerText()) === '•••')

  // Prüfungen
  await tab('Prüfungen').click()
  const examRows = await page.locator('.kanti-lesson').allInnerTexts()
  ok('Prüfungen lists all upcoming exams and no past one', examRows.length === 2 && /Physik/u.test(examRows[0]) && /Chemie/u.test(examRows[1]), examRows.join(' || '))

  // an exam opens its revision note in the subject folder (audit I2), and the folder choice is stored for Kanti+ (P1)
  await page.locator('.kanti-lesson.is-exam', { hasText: 'Physik' }).first().click()
  await pause(2500)
  const examNotes = fs.existsSync(join(vault, 'Physik')) ? fs.readdirSync(join(vault, 'Physik')).filter((name) => name.startsWith(`Prüfung ${addDays(today, 3)} Physik.`)) : []
  ok('an exam click creates its revision note in the subject folder', examNotes.length === 1, examNotes.join(','))
  const examText = examNotes[0]?.endsWith('.md') ? fs.readFileSync(join(vault, 'Physik', examNotes[0]), 'utf8') : ''
  ok('the revision note has a checklist and a link back to Kanti+', /- \[ \] /u.test(examText) && /schulnetz\.fasrv\.ch\/termine/u.test(examText), examText.slice(0, 160))
  const subjectsFile = join(vault, '.fanotes', 'schulnetz', 'subjects.json')
  const storedSubjects = () => (fs.existsSync(subjectsFile) ? JSON.parse(fs.readFileSync(subjectsFile, 'utf8')).subjects : {})
  ok('the guessed and the new subject folders are stored for Kanti+', storedSubjects().mathematik?.folder === 'Mathe' && storedSubjects().mathematik?.source === 'auto' && storedSubjects().physik?.folder === 'Physik', JSON.stringify(storedSubjects()))

  // two quick clicks on the same exam (before the first tree refresh ends): one folder, one note, no "Chemie 2"
  await ribbon.click()
  await tab('Prüfungen').click()
  await page.locator('.kanti-lesson.is-exam', { hasText: 'Chemie' }).first().evaluate((element) => { element.click(); element.click() })
  await pause(3500)
  const chemieFolders = fs.readdirSync(vault).filter((name) => /^Chemie/u.test(name))
  const chemieNotes = fs.existsSync(join(vault, 'Chemie')) ? fs.readdirSync(join(vault, 'Chemie')) : []
  ok('a double click on an exam makes one folder and one note', chemieFolders.join(',') === 'Chemie' && chemieNotes.length === 1 && chemieNotes[0].startsWith(`Prüfung ${addDays(today, 30)} Chemie.`), `${chemieFolders.join(',')} / ${chemieNotes.join(',')}`)
  ok('the double click leaves the note open', (await page.locator('.kanti-view').count()) === 0)

  // Fächer und Ordner: the user picks a folder for a subject; the next lesson note goes there
  await ribbon.click()
  await page.getByRole('button', { name: 'Fächer und Ordner' }).click()
  const deutschSelect = page.getByRole('combobox', { name: 'Ordner für Deutsch' })
  await deutschSelect.waitFor({ timeout: 10_000 })
  await deutschSelect.selectOption('Mathe')
  await pause(800)
  ok('a chosen folder is written as a user entry', storedSubjects().deutsch?.folder === 'Mathe' && storedSubjects().deutsch?.source === 'user', JSON.stringify(storedSubjects().deutsch))
  await tab('Heute').click()
  await page.locator('.kanti-pane section').first().locator('.kanti-lesson', { hasText: 'Deutsch' }).click()
  await pause(2500)
  ok('the lesson note follows the chosen folder', fs.readdirSync(join(vault, 'Mathe')).some((name) => name.startsWith(`${today} Deutsch.`)), fs.readdirSync(join(vault, 'Mathe')).join(','))
  // a folder rename carries the mapping along (main process, like the file colours)
  await page.evaluate(() => window.fanotes.renameEntry('Mathe', 'Mathe-Hefte'))
  await pause(800)
  ok('a folder rename rewrites the subject folders', storedSubjects().deutsch?.folder === 'Mathe-Hefte' && storedSubjects().mathematik?.folder === 'Mathe-Hefte', JSON.stringify(storedSubjects()))
  // a subjects.json that does not parse is kept as a backup before the next write replaces it
  const brokenSubjects = '{"version":1,"subjects":{"mathematik":'
  fs.writeFileSync(subjectsFile, brokenSubjects)
  await page.evaluate(() => window.fanotes.writeSchoolSubjects({ chemie: { name: 'Chemie', folder: 'Mathe-Hefte', source: 'user', updatedAt: new Date().toISOString() } }))
  await pause(300)
  const backups = fs.readdirSync(join(vault, '.fanotes', 'schulnetz')).filter((name) => name.startsWith('subjects.json.corrupt-'))
  ok('a corrupt subjects.json is backed up, not overwritten', backups.length === 1 && fs.readFileSync(join(vault, '.fanotes', 'schulnetz', backups[0]), 'utf8') === brokenSubjects && storedSubjects().chemie?.folder === 'Mathe-Hefte', backups.join(','))

  // keyboard: arrows move between the sections
  await ribbon.click()
  await tab('Heute').focus()
  await page.keyboard.press('ArrowRight')
  ok('ArrowRight selects the next section', (await tab('Stundenplan').getAttribute('aria-selected')) === 'true')
  await page.keyboard.press('ArrowLeft')
  ok('ArrowLeft goes back', (await tab('Heute').getAttribute('aria-selected')) === 'true')

  // an expired Kanti+ sign-in: the cached data stays, a banner says why it does not update (audit S4)
  writeFake({ ...base, linked: true, needsReauth: true })
  await refresh()
  const banner = await page.locator('[data-testid="kanti-status"]').innerText().catch(() => '')
  ok('an expired sign-in shows the reauth banner and keeps the lessons', /abgelaufen/u.test(banner) && (await page.locator('.kanti-lesson').count()) > 0, banner)
  writeFake({ ...base, linked: true, lastError: 'timeout', lastPollAt: new Date(Date.now() - 3600_000).toISOString() })
  await refresh()
  const trouble = await page.locator('[data-testid="kanti-status"]').innerText().catch(() => '')
  ok('server trouble reading Schulnetz is shown', /Schulnetz/u.test(trouble), trouble)
  writeFake({ ...base, linked: true })
  await refresh()
  ok('the banner goes away when all is well', (await page.locator('[data-testid="kanti-status"]').count()) === 0)
  await tab('Prüfungen').click()

  // footer: updated, refresh, open in Kanti+, settings gear
  ok('the footer shows the last update', /Aktualisiert\s+\S+/u.test(await page.locator('[data-testid="kanti-updated"]').innerText()) && !/–/u.test(await page.locator('[data-testid="kanti-updated"]').innerText()))
  ok('the footer offers Kanti+ in the browser', (await page.getByRole('button', { name: 'In Kanti+ öffnen' }).count()) === 1)
  writeFake({ ...base, linked: true, revision: 2, exams: [...base.exams, exam('e3', addDays(today, 5), 'Latein')] })
  await page.getByRole('button', { name: 'Kanti+ jetzt aktualisieren' }).click()
  await pause(1500)
  ok('the refresh button loads the new snapshot', (await page.locator('.kanti-lesson').count()) === 3, await page.locator('.kanti-lesson').count())
  await page.getByRole('button', { name: 'Kanti+ Benachrichtigungen einstellen' }).click()
  ok('the gear opens the Kanti+ settings', Boolean(await page.waitForSelector('#settings-school', { timeout: 10_000 }).catch(() => null)))
  // The notifications are a sub-page of Konto & Sync: Escape goes to its overview, then closes the settings.
  await page.keyboard.press('Escape')
  await pause(300)
  await page.keyboard.press('Escape')
  await pause(500)

  // a grade notification opens Noten (the tagged notification clicks itself, see school-notify.cjs)
  await page.getByRole('button', { name: 'Notizen', exact: true }).first().click()
  await page.waitForSelector('.kanti-view', { state: 'detached', timeout: 10_000 }).catch(() => undefined)
  writeFake({ ...base, linked: true, revision: 3, grades: [...base.grades, grade('g-new', 'Deutsch', 5)] })
  await refresh()
  await page.waitForSelector('.kanti-course', { timeout: 10_000 })
  ok('a grade notification opens the Noten section', (await tab('Noten').getAttribute('aria-selected')) === 'true')
  const sent = fs.readFileSync(notifyLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const gradeNote = sent.find((note) => note.target === 'grades')
  ok('the grade notification points at the grades and carries no value', gradeNote?.body === 'Neue Note in Deutsch' && !JSON.stringify(sent).includes('"body":"Neue Note in Deutsch:'), gradeNote?.body)

  // After the notification the ribbon button opens Heute again, not the Noten section of that one notification.
  await page.getByRole('button', { name: 'Notizen', exact: true }).first().click()
  await page.waitForSelector('.kanti-view', { state: 'detached', timeout: 10_000 }).catch(() => undefined)
  await ribbon.click()
  await page.waitForSelector('.kanti-view', { timeout: 10_000 })
  ok('a later ribbon click opens Heute, not the notification\'s Noten', (await tab('Heute').getAttribute('aria-selected')) === 'true')
  await page.getByRole('button', { name: 'Notizen', exact: true }).first().click()
  await page.waitForSelector('.kanti-view', { state: 'detached', timeout: 10_000 }).catch(() => undefined)
  await ribbon.click()
  await page.waitForSelector('.kanti-view', { timeout: 10_000 })
  ok('and again on the next click', (await tab('Heute').getAttribute('aria-selected')) === 'true')

  // unlinking removes the tab again
  writeFake({ ...base, linked: false, revision: 4 })
  await refresh()
  await page.waitForSelector('.kanti-view', { state: 'detached', timeout: 10_000 }).catch(() => undefined)
  ok('unlinking closes the view and hides the button', (await page.locator('.kanti-view').count()) === 0 && (await ribbon.count()) === 0)
} catch (error) {
  failed = true
  console.log(`FAIL desktop: ${error instanceof Error ? error.message : error}`)
} finally {
  try { await browser?.close() } catch { /* ignore */ }
  try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ }
}
if (failed) { console.log(output.slice(-600)); process.exit(1) }
console.log('kanti tab: desktop checks passed')
