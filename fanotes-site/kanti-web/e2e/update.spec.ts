// A tab left open over a website update: it loads the new version by itself when nothing would be lost.
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { PASSWORD, TASK_TITLE, vaultAccount } from './seed'

const running = () => String(JSON.parse(readFileSync(new URL('../dist/version.json', import.meta.url), 'utf8')).commit)

const skipTour = async (page: Page) => {
  const tour = page.getByRole('dialog', { name: /Kanti\+ auf dem grossen Bildschirm/ })
  await expect(page.locator('#root .boot, #root .kp-intro')).toHaveCount(0, { timeout: 15_000 })
  if (await tour.isVisible().catch(() => false)) await tour.getByRole('button').first().click()
  await expect(tour).toHaveCount(0)
}

/** The server as after an update, and what tells a reloaded page from the one before. */
const server = async (page: Page) => {
  const served = { commit: running() }
  await page.route('**/api/v1/kanti-web/health', (route) => route.fulfill({ json: { status: 'ok', web: { commit: served.commit } } }))
  await page.clock.install()
  return served
}
const mark = (page: Page) => page.evaluate(() => { (window as { e2eSamePage?: boolean }).e2eSamePage = true })
const samePage = (page: Page) => page.evaluate(() => (window as { e2eSamePage?: boolean }).e2eSamePage === true)
/** Five minutes pass with the tab visible; the answer of the look is in and handled. */
const laterOn = async (page: Page) => {
  const answered = page.waitForResponse('**/api/v1/kanti-web/health')
  await page.clock.fastForward('05:00')
  await answered
}
const reloaded = async (page: Page) => {
  await expect.poll(() => samePage(page).catch(() => true), { timeout: 15_000 }).toBe(false)
  await skipTour(page)
}
const NOTICE = 'Kanti+ wurde aktualisiert.'

/** Signed in with a FaNotes account: the vault is open. */
const signIn = async (page: Page) => {
  const { email } = await vaultAccount(`http://127.0.0.1:${Number(process.env.E2E_PORT || 4783)}`)
  await page.goto('/')
  await skipTour(page)
  await page.locator('input[autocomplete=username]').fill(email)
  await page.locator('input[type=password]').fill(PASSWORD)
  await page.locator('form:has(input[autocomplete=username]) button[type=submit]').click()
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible({ timeout: 20_000 })
  await page.waitForLoadState('networkidle')
}

test('a browser that cannot keep the access is never reloaded by itself while the vault is open', async ({ page }) => {
  // No IndexedDB, as where storage is blocked: the keys live in the page alone.
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { configurable: true, get: () => undefined }) })
  const served = await server(page)
  await signIn(page)
  await mark(page)
  served.commit = 'c'.repeat(40)
  await laterOn(page)
  await expect(page.getByText(NOTICE)).toBeVisible()
  await page.waitForTimeout(500)
  expect(await samePage(page)).toBe(true)
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible()
})

test('a browser that keeps the access is reloaded with the vault open, and it stays open', async ({ page }) => {
  const served = await server(page)
  await signIn(page)
  await mark(page)
  served.commit = 'd'.repeat(40)
  await laterOn(page)
  await reloaded(page)
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible({ timeout: 20_000 })
})

test('an open form is not reloaded away: a notice with a button, and no loop after the reload', async ({ page }) => {
  const served = await server(page)
  await page.goto('/termine?demo')
  await skipTour(page)
  await mark(page)
  await laterOn(page)
  await expect(page.getByText(NOTICE)).toHaveCount(0)
  await page.getByRole('button', { name: 'Neuer Termin' }).first().click()
  served.commit = 'a'.repeat(40)
  await laterOn(page)
  await expect(page.getByText(NOTICE)).toBeVisible()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await samePage(page)).toBe(true)
  await page.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click()
  await page.getByRole('button', { name: 'Neu laden' }).click()
  await reloaded(page)
  // Still the old commit after the reload: left alone.
  await mark(page)
  await laterOn(page)
  await page.waitForTimeout(500)
  expect(await samePage(page)).toBe(true)
  await expect(page.getByText(NOTICE)).toHaveCount(0)
})

test('an idle tab reloads by itself, once; typed text waits', async ({ page }) => {
  const served = await server(page)
  await page.goto('/')
  await skipTour(page)
  const email = page.locator('input[autocomplete=username]')
  await email.fill('e2e-typed@example.test')
  await mark(page)
  served.commit = 'b'.repeat(40)
  await laterOn(page)
  await expect(page.getByText(NOTICE)).toBeVisible()
  await expect(email).toHaveValue('e2e-typed@example.test')
  expect(await samePage(page)).toBe(true)
  // Nothing typed any more: the next look loads the new version.
  await email.fill('')
  await laterOn(page)
  await reloaded(page)
  await mark(page)
  await laterOn(page)
  await page.waitForTimeout(500)
  expect(await samePage(page)).toBe(true)
  await expect(page.getByText(NOTICE)).toHaveCount(0)
})
