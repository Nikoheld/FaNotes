// An account that keeps its notes as `.fanote` archives: tasks and calendar are read and written inside them, the
// notes can be read, and no plain file ever appears beside an archive. Made-up data.
import { expect, test, type Page } from '@playwright/test'
import { readArchiveNote } from '../src/vault/managedArchive'
import { serializeCalendar, serializeHomework, emptyCalendar } from '../src/vault/files'
import { PASSWORD, PNG, TASK_TITLE, archive, convertedAccount, pdf, vaultAccount } from './seed'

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
  await expect(page.getByText('Es gibt noch eine zweite, ältere Aufgabendatei.')).toBeVisible()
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
