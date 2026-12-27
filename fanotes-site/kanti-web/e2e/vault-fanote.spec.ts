// An account that keeps its notes as `.fanote` archives: tasks and calendar are read and written inside them, the
// notes can be read, and no plain file ever appears beside an archive. Made-up data.
import { expect, test, type Page } from '@playwright/test'
import { changeArchiveNote, readArchiveNote } from '../src/vault/managedArchive'
import { serializeCalendar, serializeHomework, emptyCalendar, loadCalendar } from '../src/vault/files'
import { forwardedSyncPaths } from './nginx.mjs'
import { EVENT_TITLE, NOTE_PATH, PASSWORD, PNG, TASK_TITLE, archive, capable, conversionStep, convertedAccount, pdf, vaultAccount } from './seed'

// A test may end while a route handler of its own still answers a request; that is no failure of the test.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const base = () => `http://127.0.0.1:${Number(process.env.E2E_PORT || 4783)}`
const signIn = async (page: Page, email: string) => {
  await page.goto('/')
  const tour = page.getByRole('dialog', { name: /Kanti\+ auf dem grossen Bildschirm/ })
  await expect(page.locator('#root .boot, #root .kp-intro')).toHaveCount(0, { timeout: 15_000 })
  if (await tour.isVisible().catch(() => false)) await tour.getByRole('button').first().click()
  await expect(tour).toHaveCount(0)
  await page.locator('input[autocomplete=username]').fill(email)
  await page.locator('input[type=password]').fill(PASSWORD)
  await page.locator('form:has(input[autocomplete=username]) button[type=submit]').click()
  await expect(page.getByRole('heading', { name: 'Heute', exact: true }).first()).toBeVisible({ timeout: 20_000 })
}

const TASK = 'E2E Archivaufgabe Sigma'
const EVENT = 'E2E Archivtermin Tau'
const tasks = serializeHomework({ publishedIds: [], tasks: [{ id: 'e2e-task-a', title: TASK, notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '', updatedAt: '' }] })
const calendar = serializeCalendar({ ...emptyCalendar(), events: [{ id: 'e2e-event-a', calendarId: 'personal', title: EVENT, start: '2026-01-05T16:00', end: '2026-01-05T17:00', allDay: false, location: '', notes: '', notePath: '', recurrence: 'daily', recurrenceUntil: null, exceptionDates: [] }] })

test('a converted account: tasks and calendar from the archives, saved inside them; notes can be read', async ({ page }, info) => {
  const { email, client } = await convertedAccount(base(), {}, {
    'Hausaufgaben.md': ['Hausaufgaben.fanote', await archive('markdown', 'Hausaufgaben', { 'note.md': tasks, 'x-addon/data.bin': new Uint8Array([1, 2]) })],
    'Kalender.md': ['Kalender.fanote', await archive('markdown', 'Kalender', { 'note.md': calendar })],
    'E2E Fach/E2E Notiz Iota.md': ['E2E Fach/E2E Archivnotiz.fanote', await archive('markdown', 'E2E Archivnotiz', { 'note.md': '# E2E Überschrift Archiv\n\n![Bild](.fanotes/worksheets/blatt.png)\n', 'pictures/blatt.png': PNG })],
  })
  await client.create('E2E Fach/E2E Archivskript.fanote', await archive('pdf', 'E2E Archivskript', { 'document.pdf': pdf('E2E PDF Archiv') }))
  const failures: string[] = []
  page.on('pageerror', (error) => failures.push(error.message))
  await signIn(page, email)
  await expect(page.getByText(TASK).first()).toBeVisible()
  await expect(page.getByText(EVENT).first()).toBeVisible()
  await expect(page.getByText(TASK_TITLE)).toHaveCount(0)
  await page.getByRole('button', { name: 'Neue Aufgabe' }).click()
  await page.getByLabel('Was ist zu tun?').fill('E2E Neu im Archiv')
  await page.getByRole('button', { name: 'Aufgabe speichern' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('E2E Neu im Archiv').first()).toBeVisible()
  await client.sync()
  expect(await readArchiveNote((await client.read('Hausaufgaben.fanote')).bytes!)).toContain('E2E Neu im Archiv')

  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent('E2E Fach/E2E Archivnotiz.fanote')}`)
  await expect(page.getByRole('heading', { name: 'E2E Überschrift Archiv' })).toBeVisible()
  await expect(page.locator('.note-reader img.md-image')).toHaveCount(1)
  await expect(page.getByText('Diese Notiz lässt sich hier nur lesen.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Bearbeiten' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('archive-note.png') })
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent('E2E Fach/E2E Archivskript.fanote')}`)
  await expect(page.locator('.note-reader canvas').first()).toBeVisible()
  await page.goto('/notizen')
  await expect(page.locator('.note-list').getByText('Hausaufgaben')).toHaveCount(0)

  // Every file is still an archive: nothing was written beside one.
  await client.sync()
  expect((await client.list()).map((entry) => entry.path).filter((path) => !path.startsWith('.')).sort()).toEqual(['E2E Fach/E2E Archivnotiz.fanote', 'E2E Fach/E2E Archivskript.fanote', 'Hausaufgaben.fanote', 'Kalender.fanote'])
  expect(failures).toEqual([])
})

test('an old .md beside the archive: the archive is shown, and the page says there is a second file', async ({ page }, info) => {
  const { email, client } = await convertedAccount(base(), {}, { 'Hausaufgaben.md': ['Hausaufgaben.fanote', await archive('markdown', 'Hausaufgaben', { 'note.md': tasks })] })
  await client.create('Hausaufgaben.md', new TextEncoder().encode(serializeHomework({ publishedIds: [], tasks: [] })))
  await signIn(page, email)
  await expect(page.getByText(TASK).first()).toBeVisible()
  await expect(page.getByText('Es gibt noch eine zweite Aufgabendatei. Beide sind da, es ist nichts verloren: Öffne beide in der FaNotes-App und vergleiche sie.')).toBeVisible()
  await page.screenshot({ path: info.outputPath('second-file.png'), fullPage: true })
})

test('a note that was converted while its editor was open is not written back, also when it was empty', async ({ page }) => {
  const { email, client } = await vaultAccount(base(), { 'E2E Fach/Leer.md': '' })
  await signIn(page, email)
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent('E2E Fach/Leer.md')}`)
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  // Another device turns the note into an archive.
  await client.create('E2E Fach/Leer.fanote', await archive('markdown', 'Leer', { 'note.md': '' }))
  await client.remove('E2E Fach/Leer.md')
  await page.locator('textarea.note-editor').fill('E2E zu spät')
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect.soft(page.getByText('Es wurde nichts gespeichert.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Notiz speichern', exact: true }).or(page.getByText('Gespeichert', { exact: true }))).toBeVisible()
  await client.sync()
  expect((await client.list()).map((entry) => entry.path)).not.toContain('E2E Fach/Leer.md')
  await expect(page.locator('textarea.note-editor')).toHaveValue('E2E zu spät')
})

test('the page asks the sync API only for the paths the site forwards', async ({ page }) => {
  const forwarded = forwardedSyncPaths()
  const asked: string[] = []
  page.on('request', (request) => { const path = new URL(request.url()).pathname; if (path.startsWith('/api/v1/sync/')) asked.push(path) })
  const { email, client } = await vaultAccount(base())
  await signIn(page, email)
  // A task, a note, an upload and the sign-out: every kind of request the page makes.
  await page.getByRole('button', { name: 'Neue Aufgabe' }).click()
  await page.getByLabel('Was ist zu tun?').fill('E2E Weg')
  await page.getByRole('button', { name: 'Aufgabe speichern' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent(NOTE_PATH)}`)
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  await page.locator('textarea.note-editor').fill('E2E neu')
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.getByText('Gespeichert', { exact: true })).toBeVisible()
  await page.locator('input[type=file]').setInputFiles({ name: 'hoch.md', mimeType: 'text/markdown', buffer: Buffer.from('x') })
  await expect(page.getByText('1 Datei hochgeladen')).toBeVisible()
  await page.goto('/einstellungen')
  await page.getByRole('button', { name: 'In diesem Browser abmelden' }).click()
  await expect(page.locator('input[autocomplete=username]')).toBeVisible()
  await expect.poll(() => asked.some((path) => path.endsWith('/logout'))).toBe(true)
  expect(asked.filter((path) => !forwarded.test(path))).toEqual([])
  for (const route of ['/login', '/changes', '/files/']) expect(asked.some((path) => path.includes(route)), route).toBe(true)
  // And the test server is as closed as the site: what it does not forward is not there.
  expect(await page.evaluate(() => fetch('/api/v1/sync/formats/fanote').then((response) => response.status))).toBe(404)
  await client.sync()
})

const OFF = 'Speichern ist gerade nicht möglich.'
const NOT_SAVED = 'Nicht gespeichert: Speichern ist gerade nicht möglich.'

test('when the server does not say where the account stands: data is shown, nothing saved, typed text stays', async ({ page }, info) => {
  const { email } = await vaultAccount(base())
  let silent = false
  await page.route(/\/api\/v1\/sync\/changes/u, async (route) => {
    const response = await route.fetch()
    const body = await response.json() as { fanote?: unknown }
    if (silent) delete body.fanote
    await route.fulfill({ response, json: body })
  })
  const writes: string[] = []
  page.on('request', (request) => { if (request.method() === 'PUT' && request.url().includes('/api/v1/sync/')) writes.push(request.url()) })
  await signIn(page, email)
  // A form that is open when the state goes missing keeps what was typed.
  await page.getByRole('button', { name: 'Neue Aufgabe' }).click()
  const title = page.getByLabel('Was ist zu tun?')
  await title.fill('E2E Getippt')
  silent = true
  await page.getByRole('button', { name: 'Aufgabe speichern' }).click()
  await expect(page.getByRole('dialog').getByText(NOT_SAVED)).toBeVisible()
  await expect(title).toHaveValue('E2E Getippt')
  await page.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click()
  await expect(page.getByText(OFF, { exact: true })).toBeVisible()
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Neue Aufgabe' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('saving-off.png') })

  // The same inside the details of an event, and in the note editor.
  silent = false
  await page.goto('/termine')
  await page.getByText(EVENT_TITLE).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Bearbeiten' }).click()
  const eventTitle = page.getByLabel('Titel des Termins')
  await eventTitle.fill('E2E Termin getippt')
  silent = true
  await page.getByRole('button', { name: 'Termin speichern' }).click()
  await expect(page.getByText(NOT_SAVED).first()).toBeVisible()
  await expect(eventTitle).toHaveValue('E2E Termin getippt')

  silent = false
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent(NOTE_PATH)}`)
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  const editor = page.locator('textarea.note-editor')
  await editor.fill('E2E Entwurf')
  silent = true
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.getByText(NOT_SAVED)).toBeVisible()
  await expect(page.getByText(OFF, { exact: true })).toBeVisible()
  await expect(editor).toHaveValue('E2E Entwurf')
  await expect(page.getByRole('button', { name: 'Notiz speichern' })).toBeVisible()
  expect(writes).toEqual([])
  // Once the answer is complete again, the draft is saved as it stands.
  silent = false
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.getByText('Gespeichert', { exact: true })).toBeVisible()
})

// ── A tab that stays open ────────────────────────────────────────────────────

type Client = Awaited<ReturnType<typeof vaultAccount>>['client']
/** A day some days from now, far enough ahead that it is in the agenda whenever the test runs. */
const inDays = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const series = () => serializeCalendar({ ...emptyCalendar(), events: [{ id: 'e2e-series', calendarId: 'personal', title: 'E2E Serie My', start: `${inDays(2)}T16:00`, end: `${inDays(2)}T17:00`, allDay: false, location: 'Raum 1', notes: 'vorher', notePath: '', recurrence: 'weekly', recurrenceUntil: null, exceptionDates: [] }] })
const phoneChange = () => ({ notes: 'vom Handy', location: 'Halle 3', exceptionDates: [inDays(16)] })

/** The phone changes notes and place of the series, and skips a day, inside `Kalender.fanote`. */
const phoneChangesSeries = async (client: Client) => {
  await client.sync()
  await client.update('Kalender.fanote', (current) => changeArchiveNote(current!, (text) => serializeCalendar({ ...loadCalendar(text)!, events: loadCalendar(text)!.events.map((event) => ({ ...event, ...phoneChange() })) }, text), new Date()))
}
const storedCalendar = async (client: Client) => { await client.sync(); return loadCalendar(await readArchiveNote((await client.read('Kalender.fanote')).bytes!))!.events }
const editSeries = async (page: Page) => {
  await page.goto('/termine')
  await page.locator('.tl-item', { hasText: 'E2E Serie My' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Bearbeiten' }).click()
  await expect(page.getByLabel('Titel des Termins')).toHaveValue('E2E Serie My')
}
/** The tab comes back to the front after a while. */
const comeBack = async (page: Page) => { await page.clock.fastForward(40_000); await page.evaluate(() => window.dispatchEvent(new Event('focus'))) }
/** Another device converts the account: the given `.md` files become archives. */
const convert = async (client: Client, files: Record<string, string>) => {
  await conversionStep(base(), client, 'progress', { done: 0, total: Object.keys(files).length })
  await client.sync()
  for (const [from, to] of Object.entries(files)) {
    const text = new TextDecoder().decode((await client.read(from)).bytes!)
    await client.create(to, await archive('markdown', to.split('/').pop()!.replace('.fanote', ''), { 'note.md': text }))
    await client.remove(from)
  }
  await conversionStep(base(), client, 'done')
}

test('a converted account, tab open: the phone changes notes, place and a skipped day, the tab changes the title', async ({ page }) => {
  const { email, client } = await convertedAccount(base(), { 'Kalender.md': series() }, { 'Kalender.md': ['Kalender.fanote', await archive('markdown', 'Kalender', { 'note.md': series(), 'x-addon/data.bin': new Uint8Array([1, 2]) })] })
  await signIn(page, email)
  await editSeries(page)
  await phoneChangesSeries(client)
  await page.getByLabel('Titel des Termins').fill('E2E Serie neu')
  await page.getByRole('button', { name: 'Termin speichern' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await storedCalendar(client)).toMatchObject([{ id: 'e2e-series', title: 'E2E Serie neu', ...phoneChange(), recurrence: 'weekly' }])
  expect((await client.list()).map((entry) => entry.path)).not.toContain('Kalender.md')
  await expect(page.locator('.tl-item', { hasText: 'E2E Serie neu' }).first()).toBeVisible()
})

test('an event form open during a whole conversion: refused meanwhile with the text kept, then saved into the archive, and the notice goes', async ({ page }) => {
  const undo = capable()
  try {
    await page.clock.install()
    const { email, client } = await vaultAccount(base(), { 'Kalender.md': series() })
    await signIn(page, email)
    await editSeries(page)
    const title = page.getByLabel('Titel des Termins')
    await title.fill('E2E Serie neu')
    await conversionStep(base(), client, 'claim')
    await comeBack(page)
    await page.getByRole('button', { name: 'Termin speichern' }).click()
    await expect(page.getByRole('dialog').getByText('Nicht gespeichert: Deine Notizen werden gerade umgestellt.', { exact: false })).toBeVisible()
    await expect(title).toHaveValue('E2E Serie neu')
    await convert(client, { 'Kalender.md': 'Kalender.fanote', 'Hausaufgaben.md': 'Hausaufgaben.fanote' })
    await phoneChangesSeries(client)
    await page.getByRole('button', { name: 'Termin speichern' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('Deine Notizen werden gerade umgestellt.', { exact: false })).toHaveCount(0)
    await expect(page.locator('.tl-item', { hasText: 'E2E Serie neu' }).first()).toBeVisible()
    expect(await storedCalendar(client)).toMatchObject([{ id: 'e2e-series', title: 'E2E Serie neu', ...phoneChange() }])
    expect((await client.list()).map((entry) => entry.path)).not.toContain('Kalender.md')
  } finally { undo() }
})

const NOTE_TITLE = 'E2E Notiz Iota'
const NOTE_ARCHIVE = NOTE_PATH.replace('.md', '.fanote')
const openNotes = async (page: Page, note = '') => {
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}${note ? `&notiz=${encodeURIComponent(note)}` : ''}`)
}

for (const [how, pass] of [['the tab comes back', comeBack], ['the regular refresh learns of it', (page: Page) => page.clock.fastForward(5 * 60_000 + 1000)]] as const) {
  test(`the notes list is loaded again after a conversion in the background, when ${how}`, async ({ page }) => {
    const undo = capable()
    try {
      await page.clock.install()
      const { email, client } = await vaultAccount(base())
      await signIn(page, email)
      await openNotes(page)
      const row = page.locator('.note-list').getByText(NOTE_TITLE)
      await expect(row).toBeVisible()
      await conversionStep(base(), client, 'claim')
      await convert(client, { [NOTE_PATH]: NOTE_ARCHIVE })
      const listed = page.waitForResponse((response) => response.url().includes('/api/v1/sync/changes'))
      await pass(page)
      await listed
      await page.waitForTimeout(1500)
      await row.click()
      await expect(page.getByRole('heading', { name: 'E2E Überschrift Kappa' })).toBeVisible()
      await expect(page).toHaveURL(new RegExp('fanote'))
    } finally { undo() }
  })
}

test('an editor that is open while the list is loaded again stays, typed in or not', async ({ page }) => {
  const undo = capable()
  try {
    await page.clock.install()
    const { email, client } = await vaultAccount(base())
    await signIn(page, email)
    await openNotes(page, NOTE_PATH)
    await page.getByRole('button', { name: 'Bearbeiten' }).click()
    const editor = page.locator('textarea.note-editor')
    const before = await editor.inputValue()
    await conversionStep(base(), client, 'claim')
    await convert(client, { [NOTE_PATH]: NOTE_ARCHIVE })
    await comeBack(page)
    await expect(page.getByText('Diese Notiz ist nicht mehr da', { exact: false })).toBeVisible()
    await expect(editor).toHaveValue(before)
    await editor.fill('E2E Entwurf')
    await comeBack(page)
    await expect(editor).toHaveValue('E2E Entwurf')
    await page.getByRole('button', { name: 'Abbrechen' }).click()
    await expect(editor).toHaveCount(0)
  } finally { undo() }
})
