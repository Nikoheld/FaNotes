// Which calendar a new event starts in: the one used last while it is shown, else the first one shown.
import { expect, test, type Page } from '@playwright/test'
import { CALENDAR_NOTE_PATH, emptyCalendar, loadCalendar, serializeCalendar } from '../src/vault/files'
import { PASSWORD, vaultAccount } from './seed'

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

test('a new event starts in the calendar used last, else in the first one shown; an edit keeps its own', async ({ page }) => {
  const calendar = emptyCalendar()
  calendar.calendars[0].visible = false
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)
  const there = { id: 'e2e-there', calendarId: 'school', title: 'E2E Vorhanden', start: `${day}T16:00`, end: `${day}T17:00`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'none' as const, recurrenceUntil: null, exceptionDates: [] }
  const { email, client } = await vaultAccount(base(), { [CALENDAR_NOTE_PATH]: serializeCalendar({ ...calendar, events: [there] }) })
  const stored = async (title: string) => { await client.sync(); return loadCalendar(new TextDecoder().decode((await client.read(CALENDAR_NOTE_PATH)).bytes!))!.events.find((event) => event.title === title)?.calendarId }
  await signIn(page, email)
  await page.goto('/termine')
  const form = page.getByRole('dialog')
  const open = async () => { await page.getByRole('button', { name: 'Neuer Termin' }).first().click() }
  const choice = form.locator('label', { hasText: 'Kalender' }).locator('select')
  const save = async (title: string) => {
    await form.getByLabel('Titel des Termins').fill(title)
    await form.getByRole('button', { name: 'Termin speichern' }).click()
    await expect(form).toHaveCount(0)
  }
  // The first calendar is hidden.
  await open()
  await expect(choice).toHaveValue('school')
  // Chosen and cancelled: nothing is remembered.
  await choice.selectOption('work')
  await form.getByRole('button', { name: 'Abbrechen' }).click()
  await open()
  await expect(choice).toHaveValue('school')
  await choice.selectOption('work')
  await save('E2E Arbeit')
  expect(await stored('E2E Arbeit')).toBe('work')
  await page.reload()
  await open()
  await expect(choice).toHaveValue('work')
  await form.getByRole('button', { name: 'Abbrechen' }).click()
  // An edit keeps its calendar and does not change the one used last.
  await page.locator('.tl-item', { hasText: 'E2E Vorhanden' }).first().click()
  await form.getByRole('button', { name: 'Bearbeiten' }).click()
  await expect(choice).toHaveValue('school')
  await save('E2E Vorhanden neu')
  expect(await stored('E2E Vorhanden neu')).toBe('school')
  await open()
  await expect(choice).toHaveValue('work')
})
