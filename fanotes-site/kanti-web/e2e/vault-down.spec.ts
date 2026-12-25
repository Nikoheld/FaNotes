// Own data that cannot be opened (an account in the new note format) or loaded: every page that uses it says
// so once, shows no empty list and offers nothing that can only fail; the school data stays.
import { expect, test, type Page } from '@playwright/test'
import { NOTE_PATH, PASSWORD, SUBJECT, TASK_TITLE, refusedAccount, vaultAccount } from './seed'

const base = () => `http://127.0.0.1:${Number(process.env.E2E_PORT || 4783)}`

const REFUSED = 'Deine eigenen Daten lassen sich im Browser noch nicht öffnen.'
const UNLOADED = 'Deine eigenen Daten sind gerade nicht erreichbar.'
const MARKS = 'Eigene Noten und Anpassungen zählen hier im Schnitt und bei den Pluspunkten nicht mit.'
const PAGES = ['/', '/termine', '/notizen', '/noten?fach=ALPHA-1', '/einstellungen', '/stundenplan', '/absenzen']
const EMPTY_OR_DOOMED = ['Nichts mehr auf deiner Liste', 'Keine ausgeblendeten Lektionen', 'Keine Termine eingetragen', 'Neue Aufgabe', 'Neuer Termin', 'Dateien hochladen', 'Deine Note hinzufügen']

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

const expectNothingDoomed = async (page: Page) => {
  for (const text of EMPTY_OR_DOOMED) await expect(page.locator('.content').getByText(text), text).toHaveCount(0)
}

/** The server's answer to a converted account, for a tab that was already open. */
const refuseSync = (page: Page) => page.route(/\/api\/v1\/sync\/(changes|files)/u, (route) => route.fulfill({
  status: 426, contentType: 'application/json', body: JSON.stringify({ error: 'Dieses Konto verwendet das neue Notizformat.', reason: 'format' }),
}))

test('a converted account: every page with own data says it once, without empty lists or buttons', async ({ page }) => {
  const { email } = await refusedAccount(base())
  await signIn(page, email)
  for (const path of PAGES) {
    await page.goto(path)
    await expect(page.getByText(REFUSED), path).toHaveCount(1)
    await expect(page.getByText('Kanti+ App auf dem Handy'), path).toHaveCount(1)
    await expectNothingDoomed(page)
  }
  // Grades: the school's mark stands, and it says that own marks are missing from the average.
  await page.goto('/noten?fach=ALPHA-1')
  await expect(page.getByText(MARKS)).toBeVisible()
  await expect(page.locator('.course-figures')).toContainText('5.25')
  // School data keeps working.
  await page.goto('/')
  await expect(page.getByText(MARKS)).toBeVisible()
  await expect(page.locator('.content').getByText(SUBJECT).first()).toBeVisible()
})

test('own data that fails to load: said on the page with "try again", which brings it back', async ({ page }) => {
  const { email } = await vaultAccount(base())
  await page.route(/\/api\/v1\/sync\/changes/u, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"kaputt"}' }))
  await signIn(page, email)
  for (const path of PAGES) {
    await page.goto(path)
    await expect(page.getByText(UNLOADED), path).toHaveCount(1)
    await expectNothingDoomed(page)
  }
  await page.goto('/noten?fach=ALPHA-1')
  await expect(page.getByText(MARKS)).toBeVisible()
  await page.goto('/')
  await expect(page.getByText(UNLOADED)).toBeVisible()
  await page.unroute(/\/api\/v1\/sync\/changes/u)
  await page.getByRole('button', { name: 'Erneut versuchen' }).click()
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible()
  await expect(page.getByText(UNLOADED)).toHaveCount(0)
})

test('refused while a form is open: what was typed stays until it is closed', async ({ page }) => {
  const { email } = await vaultAccount(base())
  await signIn(page, email)
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible()
  await page.getByRole('button', { name: 'Neue Aufgabe' }).click()
  const title = page.getByLabel('Was ist zu tun?')
  await title.fill('E2E Getippt')
  await refuseSync(page)
  await page.getByRole('button', { name: 'Aufgabe speichern' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Nicht gespeichert')).toBeVisible()
  await expect(title).toHaveValue('E2E Getippt')
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(page.getByText(REFUSED)).toHaveCount(1)
  await expectNothingDoomed(page)
  await expect(page.getByText(TASK_TITLE)).toHaveCount(0)
})

test('refused while a note is edited: the draft stays until the editor is closed', async ({ page }) => {
  const { email } = await vaultAccount(base())
  await signIn(page, email)
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent(NOTE_PATH)}`)
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  const editor = page.locator('textarea.note-editor')
  await editor.fill('E2E Entwurf')
  await refuseSync(page)
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.getByText('Nicht gespeichert')).toBeVisible()
  await expect(editor).toHaveValue('E2E Entwurf')
  await page.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(page.getByText(REFUSED)).toHaveCount(1)
  await expect(editor).toHaveCount(0)
})
