// A series every second week on the website, and its repeat rule changed on a later day: this and following.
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

/** A day some days from now, far enough ahead that it is in the agenda whenever the test runs. */
const inDays = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

test('a series every second week shows those days, and a rule changed on a later day counts from there', async ({ page }) => {
  const series = { id: 'e2e-series', calendarId: 'personal', title: 'E2E Serie Ny', start: `${inDays(2)}T16:00`, end: `${inDays(2)}T17:00`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'weekly' as const, recurrenceUntil: inDays(44), exceptionDates: [], extra: { recurrenceInterval: 2 } }
  const { email, client } = await vaultAccount(base(), { [CALENDAR_NOTE_PATH]: serializeCalendar({ ...emptyCalendar(), events: [series] }) })
  const stored = async () => { await client.sync(); return loadCalendar(new TextDecoder().decode((await client.read(CALENDAR_NOTE_PATH)).bytes!))!.events }
  await signIn(page, email)
  await page.goto('/termine')
  const rows = page.locator('.tl-item', { hasText: 'E2E Serie Ny' })
  // Days 2, 16, 30 and 44: not every week.
  await expect(rows).toHaveCount(4)
  await rows.nth(1).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Bearbeiten' }).click()
  const form = page.getByRole('dialog')
  await expect(form.getByLabel('Beginn')).toHaveValue(`${inDays(16)}T16:00`)
  await expect(form.getByText('Dieser Termin wird aus der Serie gelöst.')).toBeVisible()
  await form.getByLabel('Bis').fill(inDays(1))
  await expect(form.getByText('Das Ende der Wiederholung liegt vor dem Beginn.')).toBeVisible()
  await expect(form.getByRole('button', { name: 'Termin speichern' })).toBeDisabled()
  await form.getByLabel('Wiederholen').selectOption('daily')
  await form.getByLabel('Bis').fill(inDays(20))
  await expect(form.getByText('Gilt für diesen und alle folgenden Termine.')).toBeVisible()
  await form.getByRole('button', { name: 'Termin speichern' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Day 2 as before, then days 16, 18 and 20: the interval stays with the new kind of repeat.
  await expect(rows).toHaveCount(4)
  expect(await stored()).toMatchObject([
    { id: 'e2e-series', recurrence: 'weekly', recurrenceUntil: inDays(15), exceptionDates: [], extra: { recurrenceInterval: 2 } },
    { recurrence: 'daily', recurrenceUntil: inDays(20), start: `${inDays(16)}T16:00`, extra: { recurrenceInterval: 2 } },
  ])
})

test('the form names the repeat rule as it is stored, and as a save would write it', async ({ page }) => {
  const event = (id: string, title: string, patch: object) => ({ id, calendarId: 'personal', title, start: `${inDays(2)}T16:00`, end: `${inDays(2)}T17:00`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'weekly' as const, recurrenceUntil: null, exceptionDates: [], ...patch })
  const events = [
    event('e2e-second', 'E2E Zweiwochen', { extra: { recurrenceInterval: 2 } }),
    event('e2e-days', 'E2E Tage', { extra: { recurrenceDays: [4, 1] } }),
    event('e2e-nth', 'E2E Freitag', { recurrence: 'monthly' as const, extra: { recurrenceNthWeekdays: [{ n: -1, weekday: 5 }] } }),
    event('e2e-newer', 'E2E Neuer', { extra: { recurrenceSetPosition: 2 } }),
  ]
  const { email } = await vaultAccount(base(), { [CALENDAR_NOTE_PATH]: serializeCalendar({ ...emptyCalendar(), events }) })
  await signIn(page, email)
  await page.goto('/termine')
  const form = page.getByRole('dialog')
  const open = async (title: string) => {
    await page.locator('.tl-item', { hasText: title }).first().click()
    await form.getByRole('button', { name: 'Bearbeiten' }).click()
    await expect(form.getByLabel('Titel des Termins')).toHaveValue(title)
  }
  const close = async () => {
    await form.getByRole('button', { name: 'Abbrechen' }).click()
    await expect(form).toHaveCount(0)
  }
  await open('E2E Zweiwochen')
  await expect(form.getByText('Wiederholt sich alle 2 Wochen. Änderungen gelten für die ganze Serie.')).toBeVisible()
  // Another kind: the interval stays with it.
  await form.getByLabel('Wiederholen').selectOption('monthly')
  await expect(form.getByText('Wiederholt sich alle 2 Monate. Änderungen gelten für die ganze Serie.')).toBeVisible()
  await close()
  await open('E2E Tage')
  await expect(form.getByText('Wiederholt sich jede Woche am Mo und Do. Dieser Termin wird aus der Serie gelöst.')).toBeVisible()
  // The weekdays do not survive another kind of repeat.
  await form.getByLabel('Wiederholen').selectOption('daily')
  await expect(form.getByText('Wiederholt sich jeden Tag. Gilt für diesen und alle folgenden Termine.')).toBeVisible()
  await close()
  await open('E2E Freitag')
  await expect(form.getByText('Wiederholt sich am letzten Freitag des Monats. Dieser Termin wird aus der Serie gelöst.')).toBeVisible()
  await close()
  await open('E2E Neuer')
  await expect(form.getByText('Wiederholt sich nach einer eigenen Regel. Änderungen gelten für die ganze Serie.')).toBeVisible()
})
