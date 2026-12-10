// Kanti+ in the calendar: the diff behind the notifications, the cached refresh, the calendar mapping, and
// (FANOTES_SCHOOL_DESKTOP=1) the real Electron app with a fake Kanti+ data source.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lesson = (id, day, from, to, subject, extra = {}) => ({ id, start: `${day}T${from}:00`, end: `${day}T${to}:00`, text: subject, comment: '', room: 'B101', teachers: ['MUE'], courseId: subject, courseName: subject, status: '', eventType: '0_stp', timetableText: subject, marker: '', substitute: '', ...extra })
const exam = (id, day, subject, extra = {}) => ({ ...lesson(id, day, '10:00', '10:45', subject, { eventType: 'exam', timetableText: `Prüfung ${subject}`, ...extra }) })
const grade = (id, subject, mark, extra = {}) => ({ id, course: subject, courseId: subject, subject, title: 'Test', date: '2026-12-01', mark, weight: 1, ...extra })
const isoDay = (offset, from = new Date()) => { const base = new Date(Date.UTC(from.getFullYear(), from.getMonth(), from.getDate() + offset)); return base.toISOString().slice(0, 10) }

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const diff = await server.ssrLoadModule('/src/lib/schulnetz/diff.ts')
  const messages = await server.ssrLoadModule('/src/lib/schulnetz/messages.ts')
  const calendar = await server.ssrLoadModule('/src/lib/schulnetz/calendar.ts')
  const controller = await server.ssrLoadModule('/src/lib/schulnetz/controller.ts')
  const today = '2026-12-07'
  const base = { revision: 1, grades: [grade('g1', 'Mathe', 5.5)], events: [lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe'), lesson('l2', '2026-12-09', '09:00', '09:45', 'Deutsch')], exams: [exam('e1', '2026-12-15', 'Physik')] }

  // first sync: a baseline, no flood
  let result = diff.diffSchool(null, base, today)
  assert.deepEqual(result.alerts, [], 'the first sync never alerts')
  const state = result.next
  assert.equal(diff.diffSchool(state, base, today).alerts.length, 0, 'an unchanged snapshot is quiet')
  assert.ok(!JSON.stringify(state).includes('5.5'), 'the stored state holds no grade value in the clear')

  // grades
  result = diff.diffSchool(state, { ...base, grades: [...base.grades, grade('g2', 'Deutsch', 4.75)] }, today)
  assert.deepEqual(result.alerts.map((a) => [a.kind, a.subject, a.mark]), [['grade-new', 'Deutsch', 4.75]])
  result = diff.diffSchool(state, { ...base, grades: [grade('g1', 'Mathe', 6)] }, today)
  assert.deepEqual(result.alerts.map((a) => a.kind), ['grade-changed'])
  result = diff.diffSchool(state, { ...base, grades: [...base.grades, grade('g3', 'Chemie', null, { hidden: true })] }, today)
  assert.deepEqual(result.alerts.map((a) => [a.kind, a.mark]), [['grade-new', null]], 'a hidden grade alerts without a value')

  // lessons
  const lessonAlerts = (events) => diff.diffSchool(state, { ...base, events }, today).alerts
  assert.deepEqual(lessonAlerts([lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { marker: 'cancelled' }), base.events[1]]).map((a) => a.kind), ['lesson-cancelled'])
  assert.deepEqual(lessonAlerts([lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { status: 'cancelled' }), base.events[1]]).map((a) => a.kind), ['lesson-cancelled'])
  assert.deepEqual(lessonAlerts([lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { room: 'C202' }), base.events[1]]).map((a) => [a.kind, a.detail]), [['lesson-room', 'C202']])
  assert.deepEqual(lessonAlerts([lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { marker: 'changed', substitute: 'HUB' }), base.events[1]]).map((a) => [a.kind, a.detail]), [['lesson-substitute', 'HUB']])
  assert.deepEqual(lessonAlerts([...base.events, lesson('l9', '2026-12-10', '08:00', '08:45', 'Chemie', { marker: 'cancelled' })]), [], 'a lesson not known before is not an alert')
  const far = { ...base, events: [...base.events, lesson('far', '2027-03-01', '08:00', '08:45', 'Mathe')] }
  const farState = diff.diffSchool(state, far, today).next
  assert.deepEqual(diff.diffSchool(farState, { ...far, events: [...base.events, lesson('far', '2027-03-01', '08:00', '08:45', 'Mathe', { marker: 'cancelled' })] }, today).alerts, [], 'lessons beyond two weeks stay quiet')
  assert.deepEqual(diff.diffSchool(state, { ...base, events: [lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { marker: 'cancelled' })] }, '2026-12-09').alerts, [], 'past lessons stay quiet')
  assert.equal(lessonAlerts([lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { marker: 'cancelled' }), base.events[1]]).length, 1)
  // cancelled stays cancelled: no repeat
  const cancelledSnap = { ...base, events: [lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { marker: 'cancelled' }), base.events[1]] }
  assert.deepEqual(diff.diffSchool(diff.diffSchool(state, cancelledSnap, today).next, cancelledSnap, today).alerts, [])

  // exams
  assert.deepEqual(diff.diffSchool(state, { ...base, exams: [...base.exams, exam('e2', '2026-12-18', 'Mathe')] }, today).alerts.map((a) => a.kind), ['exam-new'])
  assert.deepEqual(diff.diffSchool(state, { ...base, exams: [exam('e1', '2026-12-16', 'Physik')] }, today).alerts.map((a) => a.kind), ['exam-changed'])
  assert.deepEqual(diff.diffSchool(state, { ...base, exams: [exam('e1', '2026-12-15', 'Physik', { room: 'A1' })] }, today).alerts.map((a) => [a.kind, a.detail]), [['exam-changed', 'A1']], 'a new exam room is a change')
  assert.deepEqual(diff.diffSchool(state, { ...base, exams: [exam('e1', '2026-12-15', 'Physik', { room: '' })] }, today).alerts, [], 'a room that disappears is not an alert')
  assert.deepEqual(diff.diffSchool(state, { ...base, exams: [exam('e1', '2026-12-15', 'Physik', { marker: 'cancelled' })] }, today).alerts.map((a) => a.kind), ['exam-cancelled'])

  // messages
  const prefs = { master: true, grades: true, timetable: true, exams: true, showGrade: false }
  const gradeAlert = { kind: 'grade-new', key: 'g', subject: 'Mathe', when: '', detail: '', mark: 5.5 }
  let [note] = messages.notificationsFor([gradeAlert], prefs)
  assert.match(note.body, /^(Neue Note|New grade) in Mathe$/u, 'default text has no value')
  assert.ok(!JSON.stringify(note).includes('5.5'))
  assert.equal(note.target, 'grades')
  ;[note] = messages.notificationsFor([gradeAlert], { ...prefs, showGrade: true })
  assert.match(note.body, /^(Neue Note|New grade) in Mathe: 5\.5$/u)
  assert.deepEqual(messages.notificationsFor([gradeAlert], { ...prefs, master: false }), [])
  assert.deepEqual(messages.notificationsFor([gradeAlert], { ...prefs, grades: false }), [])
  const many = Array.from({ length: 6 }, (_, index) => ({ ...gradeAlert, key: `g${index}` }))
  assert.equal(messages.notificationsFor(many, prefs).length, 1, 'a burst becomes one summary')
  assert.ok(!messages.notificationsFor(many, { ...prefs, showGrade: true })[0].body.includes('5.5'))
  const cancel = messages.notificationsFor([{ kind: 'lesson-cancelled', key: 'k', subject: 'Mathe', when: '2026-12-08T08:00', detail: '', mark: null }], prefs)[0]
  assert.equal(cancel.target, 'calendar:2026-12-08')
  assert.match(cancel.body, /Mathe/u)

  // calendar mapping
  const events = calendar.schoolCalendarEvents(base)
  assert.equal(events.length, 3)
  assert.ok(events.every((event) => event.id.startsWith('school:') && event.calendarId === 'school'))
  const cancelledEvent = calendar.schoolCalendarEvents({ ...base, events: [lesson('l1', '2026-12-08', '08:00', '08:45', 'Mathe', { marker: 'cancelled' })], exams: [] })[0]
  assert.equal(calendar.schoolInfo(cancelledEvent).state, 'cancelled')
  assert.equal(calendar.schoolInfo(events.find((event) => event.id.includes('e1'))).kind, 'exam')
  assert.equal(calendar.schoolInfo({ id: 'own', title: '', location: '', notes: '' }), null)
  assert.equal(calendar.subjectFolder('Mathematik', ['Deutsch', 'Mathe', 'Physik']), 'Mathe')
  assert.equal(calendar.subjectFolder('Mathematik', ['Deutsch', 'Mathematik']), 'Mathematik')
  assert.equal(calendar.subjectFolder('Französisch', ['Deutsch', 'Mathe']), null)
  assert.equal(calendar.subjectFolder('Geschichte Grundlagenfach', ['Geschichte']), 'Geschichte')
  assert.deepEqual(calendar.lessonNotePath('Chemie', '2026-12-08T08:00', ['Deutsch']), { folder: 'Chemie', path: 'Chemie/2026-12-08 Chemie.md', existingFolder: false })
  assert.equal(calendar.lessonNotePath('Mathematik', '2026-12-08T08:00', ['Mathe']).path, 'Mathe/2026-12-08 Mathematik.md')

  // controller: cache, first sync, revision skip, offline, prefs, unlink
  const store = new Map()
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => { store.set(key, value) }, removeItem: (key) => { store.delete(key) } }
  let linked = { linked: true, account: 'a1', reachable: true, revision: 1 }
  let snapshot = base
  let snapshotCalls = 0
  const sent = []
  const shown = []
  let settings = { ...prefs }
  const sync = controller.createSchoolSync({
    source: { linked: async () => linked, snapshot: async () => { snapshotCalls += 1; return snapshot } },
    storage, prefs: () => settings, notify: (n) => sent.push(n), today: () => today, now: () => 1_000_000 * (store.size + 1) * 1000 + clock,
    onChange: (snap, isLinked) => shown.push([isLinked, snap ? snap.events.length : -1]),
  })
  var clock = 0
  await sync.refresh({ force: true })
  assert.equal(sent.length, 0, 'the first refresh is silent')
  assert.equal(snapshotCalls, 1)
  assert.ok(!store.get(controller.SCHOOL_STORAGE_KEY).includes('5.5'), 'the cache holds no grade value')
  await sync.refresh({ force: true })
  assert.equal(snapshotCalls, 1, 'the same revision is not fetched again')
  snapshot = { ...base, revision: 2, grades: [...base.grades, grade('g2', 'Deutsch', 4)] }
  linked = { ...linked, revision: 2 }
  await sync.refresh({ force: true })
  assert.equal(sent.length, 1)
  assert.match(sent[0].body, /^(Neue Note|New grade) in Deutsch$/u)
  linked = { linked: false, account: 'a1', reachable: false }
  shown.length = 0
  await sync.refresh({ force: true })
  assert.deepEqual(shown.at(-1), [true, 2], 'offline: the cached schedule stays')
  linked = { linked: true, account: 'a1', reachable: true, revision: 3 }
  settings = { ...prefs, master: false }
  snapshot = { ...snapshot, revision: 3, grades: [...snapshot.grades, grade('g3', 'Chemie', 5)] }
  await sync.refresh({ force: true })
  assert.equal(sent.length, 1, 'master off: no notification')
  settings = { ...prefs }
  snapshot = { ...snapshot, revision: 4, grades: [...snapshot.grades, grade('g4', 'Latein', 5)] }
  linked = { ...linked, revision: 4 }
  await sync.refresh({ force: true })
  assert.equal(sent.length, 2, 'the grade seen while muted is not announced later')
  linked = { linked: false, account: 'a1', reachable: true }
  await sync.refresh({ force: true })
  assert.equal(store.size, 0, 'unlinked: the cache is gone')
  assert.deepEqual(shown.at(-1), [false, -1])

  // An expired Kanti+ link (the server's needsReauth) is not an unlink: the cached schedule and the compared state stay,
  // so the changes that happened meanwhile are announced after the sign-in and the calendar does not go blank.
  {
    const source = await server.ssrLoadModule('/src/lib/schulnetz/source.ts')
    const cache = new Map()
    const memory = { getItem: (key) => cache.get(key) ?? null, setItem: (key, value) => { cache.set(key, value) }, removeItem: (key) => { cache.delete(key) } }
    let status = { linked: true, needsReauth: false, revision: 1 }
    let body = base
    const notices = []
    const shownStates = []
    const expiring = controller.createSchoolSync({
      source: source.serverSchoolSource(() => ({ Authorization: 'Bearer x' }), () => 'acc', async (route) => (route === '/status' ? status : body)),
      storage: memory, prefs: () => ({ ...prefs }), notify: (n) => notices.push(n), today: () => today,
      onChange: (snap, isLinked) => shownStates.push([isLinked, snap ? snap.events.length : -1]),
    })
    await expiring.refresh({ force: true })
    assert.ok(cache.has(controller.SCHOOL_STORAGE_KEY), 'a linked account caches the schedule')
    status = { linked: true, needsReauth: true, revision: 1 }
    await expiring.refresh({ force: true })
    assert.ok(cache.has(controller.SCHOOL_STORAGE_KEY), 'an expired link keeps the cached schedule and state')
    assert.deepEqual(shownStates.at(-1), [true, 2], 'an expired link still shows the cached schedule')
    status = { linked: true, needsReauth: false, revision: 2 }
    body = { ...base, revision: 2, grades: [...base.grades, grade('g9', 'Latein', 5)] }
    await expiring.refresh({ force: true })
    assert.equal(notices.length, 1, 'after the sign-in the grade that arrived meanwhile is announced')
  }

  // wiring
  const read = (file) => readFileSync(join(root, file), 'utf8')
  assert.match(read('src/App.tsx'), /useSchoolSync\(\{ settingsRef, accountId/u)
  assert.match(read('src/components/CalendarView.tsx'), /onOpenLesson\?\.|onOpenLesson\(info\.subject/u)
  assert.ok(!/console\.(log|info|warn|error)/u.test(read('src/lib/schulnetz/controller.ts') + read('src/lib/schulnetz/diff.ts') + read('src/lib/schulnetz/messages.ts')), 'the Kanti+ code never logs')
  console.log('school kanti: unit checks passed')
} finally {
  await server.close()
}

// ---- real desktop app with a fake data source (FANOTES_SCHOOL_DESKTOP=1; needs `vite build`, xvfb-run, PLAYWRIGHT_CORE) ----
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SCHOOL_DESKTOP === '1' && fs.existsSync(join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) { console.log('school kanti: desktop part skipped'); process.exit(0) }
const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = fs.mkdtempSync(join(process.env.TMPDIR || os.tmpdir(), 'fanotes-school-'))
process.on('exit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* best effort */ } })
const home = join(temporary, 'home'), configHome = join(temporary, 'config'), runtime = join(temporary, 'runtime')
const vault = join(home, 'Notizen'), userData = join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData, join(vault, 'Mathe')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.writeFileSync(join(vault, 'Alpha.md'), '# Alpha\n')
fs.writeFileSync(join(userData, 'config.json'), `${JSON.stringify({
  version: 3, vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })
// A monday-to-friday timetable in NEXT week: every lesson and exam lies in the future whatever weekday the check
// runs on (notifications are only for what is still ahead; a timetable in the current week broke from Thursday on).
const now = new Date()
const monday = isoDay(7 - ((now.getDay() + 6) % 7))
const week = (index) => isoDay(index, new Date(`${monday}T12:00:00`))
const slots = [['08:00', '08:45'], ['09:00', '09:45'], ['10:15', '11:00']]
const subjects = ['Mathematik', 'Deutsch', 'Physik', 'Geschichte', 'Englisch']
const buildLessons = () => Array.from({ length: 5 }, (_, d) => slots.map(([from, to], s) => lesson(`l-${d}-${s}`, week(d), from, to, subjects[(d + s) % 5], { room: `B${100 + d * 3 + s}`, teachers: [['MUE', 'HUB', 'KEL'][s]] }))).flat()
const fakeFile = join(temporary, 'fake.json')
const notifyLog = join(temporary, 'notify.log')
const fake = { revision: 1, linked: true, grades: [grade('g1', 'Mathematik', 5.5)], events: buildLessons(), exams: [exam('e1', week(3), 'Physik')] }
const writeFake = (next) => { fs.writeFileSync(fakeFile, JSON.stringify(next)) }
writeFake(fake)
const shots = process.env.FANOTES_SCHOOL_SHOTS || ''
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const port = 19_700 + Math.floor(Math.random() * 90)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime, FANOTES_SCHOOL_FAKE: fakeFile, FANOTES_SCHOOL_NOTIFY_LOG: notifyLog, FANOTES_SCHOOL_AUTOCLICK_TAG: 'exam:e3' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
let browser = null
let failed = false
const ok = (name, pass, detail = '') => { if (!pass) failed = true; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 200)}` : ''}`) }
const logged = () => (fs.existsSync(notifyLog) ? fs.readFileSync(notifyLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])
try {
  const deadline = Date.now() + 60_000
  while (!browser && Date.now() < deadline) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`) } catch { await pause(250) }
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
  const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }
  const refresh = async () => { await page.evaluate(() => window.dispatchEvent(new Event('fanotes:school-refresh'))); await pause(1200) }

  await pause(2500)
  ok('the first sync is silent (no flood)', logged().length === 0, JSON.stringify(logged()))
  await page.getByRole('button', { name: 'Kalender öffnen' }).click()
  await page.waitForSelector('.cal-grid', { timeout: 20_000 })
  await page.getByRole('tab', { name: 'Woche' }).click().catch(() => undefined)
  await pause(300)
  // The timetable is next week's (see `monday`).
  await page.locator('.cal-toolbar').getByRole('button', { name: 'Nächster Zeitraum' }).click()
  await pause(600)
  const lessons = await page.locator('.cal-event.is-lesson').count()
  ok('the week shows the Kanti+ lessons', lessons >= 10, lessons)
  ok('an exam is marked', (await page.locator('.cal-event.is-exam').count()) >= 1)
  await shot('calendar-week')

  // a change on the server: cancelled lesson, room change, new grade, new exam
  const changed = JSON.parse(JSON.stringify(fake))
  changed.revision = 2
  changed.events = changed.events.map((event) => {
    if (event.id === 'l-3-0') return { ...event, marker: 'cancelled' }
    if (event.id === 'l-4-1') return { ...event, room: 'Z999' }
    return event
  })
  changed.grades.push(grade('g2', 'Deutsch', 4.5))
  changed.exams.push(exam('e2', week(4), 'Mathematik'))
  writeFake(changed)
  await refresh()
  await pause(500)
  const notes = logged()
  ok('four notifications arrive', notes.length === 4, notes.map((n) => n.title).join(' | '))
  const gradeNote = notes.find((n) => n.target === 'grades')
  ok('the grade text hides the value', gradeNote?.body === 'Neue Note in Deutsch', gradeNote?.body)
  ok('the notification log holds no grade value', !JSON.stringify(notes).includes('4.5') && !JSON.stringify(notes).includes('5.5'))
  ok('a cancelled lesson points to its day', notes.some((n) => /^calendar:\d{4}-\d{2}-\d{2}$/u.test(n.target) && /fällt aus/u.test(n.body)))
  await refresh()
  ok('the same state does not notify again', logged().length === 4)
  await page.waitForSelector('.cal-event.is-cancelled', { timeout: 10_000 })
  ok('the calendar shows the cancelled lesson', (await page.locator('.cal-event.is-cancelled').count()) === 1)
  await shot('calendar-changes')

  // clicking a lesson: card, then the note in the subject folder (existing "Mathe" folder matches "Mathematik")
  await page.locator('.cal-event.is-lesson:not(.is-cancelled)', { hasText: 'Mathematik' }).first().click()
  await page.waitForSelector('.cal-school-card', { timeout: 10_000 })
  await shot('calendar-lesson-card')
  await page.getByRole('button', { name: 'Notiz zur Stunde' }).click()
  await pause(2500)
  const notesInMathe = fs.readdirSync(join(vault, 'Mathe')).filter((name) => /^\d{4}-\d{2}-\d{2} Mathematik\./u.test(name))
  ok('the lesson note is created in the subject folder', notesInMathe.length === 1, notesInMathe.join(','))

  // a notification click opens the calendar on that day (the tagged notification clicks itself, see school-notify.cjs)
  await page.getByRole('button', { name: 'Notizen', exact: true }).first().click()
  await page.waitForSelector('.cal-grid', { state: 'detached', timeout: 10_000 }).catch(() => undefined)
  const third = JSON.parse(JSON.stringify(changed))
  third.revision = 3
  third.exams.push(exam('e3', week(2), 'Deutsch'))
  writeFake(third)
  await refresh()
  await page.waitForSelector('.cal-grid', { timeout: 10_000 })
  const heading = await page.locator('.cal-toolbar h2').innerText()
  ok('a click on the exam notification opens the calendar on its day', logged().length === 5 && heading.includes(String(new Date(`${week(2)}T12:00:00`).getDate())), heading)
  ok('the day view is shown', (await page.locator('.cal-dayheads button').count()) === 1, await page.locator('.cal-dayheads button').count())
  await shot('calendar-day')
  // settings: the card shows while linked
  await page.getByRole('button', { name: 'Einstellungen öffnen' }).click()
  await page.getByRole('button', { name: /Konto & Sync/u }).first().click()
  const card = await page.waitForSelector('#settings-school', { timeout: 10_000 }).catch(() => null)
  ok('the Kanti+ settings card shows while linked', Boolean(card))
  if (card) { await card.scrollIntoViewIfNeeded(); await pause(300) }
  await shot('settings-card')
} catch (error) {
  failed = true
  console.log(`FAIL desktop: ${error instanceof Error ? error.message : error}`)
} finally {
  try { await browser?.close() } catch { /* ignore */ }
  try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ }
}
if (failed) { console.log(output.slice(-600)); process.exit(1) }
console.log('school kanti: desktop checks passed')
