// Steps in the desktop app that the checks of shares between two FaNotes users have in common.
import { sleep, until } from './desktop-flow.mjs'

const PASSWORD = 'correct horse battery staple'

/** Creates a sync account in the settings (against the local server the app is routed to). */
export const registerAccount = async (page, name) => {
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(name)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 1000 }).catch(() => null)) === name, `account ${name}`, 90_000)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 }).catch(() => undefined)
}

/** Shares a note of the file tree with `username` for reading, which is the default of the dialog. */
export const shareToRead = async (page, note, username) => {
  await page.locator('.file-tree__row', { hasText: note }).first().click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await page.locator('.share-user-dialog input[type=text]').fill(username)
  await sleep(1500)
  await page.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await sleep(2500)
  await page.keyboard.press('Escape')
}
