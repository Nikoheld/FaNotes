// Synthetic account states for Settings -> "Konto & Sync" (check-account-sync-panel-electron.mjs): a local fanotes-site,
// a throwaway vault with a conflict copy, two accounts that share a note, and server answers that can be bent (more
// devices, a storage limit, refused uploads, an ended session). Never touches the production server.
import fs from 'node:fs'
import path from 'node:path'
import { SYNC_HOST, routeSyncTo, sleep, until } from './desktop-flow.mjs'

export const PASSWORD = 'correct horse battery staple'
const API = '/api/v1/sync'
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*', 'content-type': 'application/json' }

export const fillVault = (vault) => {
  fs.mkdirSync(path.join(vault, 'Chemie'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'Reisetagebuch.md'), '# Reisetagebuch\n\nGenf im Herbst.\n')
  fs.writeFileSync(path.join(vault, 'Chemie', 'Laborbericht.md'), '# Laborbericht\n\nFassung vom Laptop.\n')
}
export const addConflict = (vault) => fs.writeFileSync(path.join(vault, 'Chemie', 'Laborbericht (Konflikt Tablet 2026-12-10 08-15).md'), '# Laborbericht\n\nFassung vom Tablet.\n')

/** Kanti+ as "linked" for the app (FANOTES_SCHOOL_FAKE); call before launch(). */
export const linkSchool = (directory) => {
  const file = path.join(directory, 'school.json')
  fs.writeFileSync(file, JSON.stringify({ revision: 1, linked: true, fetchedAt: new Date().toISOString(), grades: [], events: [], exams: [] }))
  process.env.FANOTES_SCHOOL_FAKE = file
}

/** Forwards the sync API to `site`; `bend` changes single answers while a flag is set. */
export const routeBent = async (page, site, bend) => {
  await routeSyncTo(page, site)
  await page.context().route((url) => url.hostname === SYNC_HOST && url.pathname.startsWith(API), async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const answer = (status, body) => route.fulfill({ status, headers: CORS, body: JSON.stringify(body) })
    if (request.method() === 'OPTIONS') return route.fallback()
    if (bend.sessionEnded && !/\/(prelogin|login|register)$/u.test(url.pathname)) return answer(401, { error: 'Nicht angemeldet.' })
    if (bend.full && request.method() === 'PUT' && url.pathname.startsWith(`${API}/files/`)) return answer(507, { error: 'Der Speicherplatz dieses Kontos ist voll.' })
    if (url.pathname === `${API}/account` && request.method() === 'GET') {
      const response = await fetch(`${site.origin}${url.pathname}`, { headers: { authorization: request.headers().authorization ?? '', 'x-fanotes-account': request.headers()['x-fanotes-account'] ?? '' } })
      const info = await response.json()
      if (!response.ok) return answer(response.status, info)
      if (bend.devices) {
        info.devices.push(
          { id: 'synthetic-tablet', name: 'Tablet', platform: 'android', createdAt: '2026-11-02T08:00:00.000Z', lastSeenAt: new Date(Date.now() - 3 * 3600_000).toISOString(), current: false },
          { id: 'synthetic-browser', name: 'Browser', platform: 'web', createdAt: '2026-11-20T08:00:00.000Z', lastSeenAt: new Date(Date.now() - 5 * 86_400_000).toISOString(), current: false },
        )
      }
      if (bend.usage) info.usage = { ...info.usage, ...bend.usage }
      return answer(200, info)
    }
    return route.fallback()
  })
}

export const openPanel = async (page) => {
  if (!(await page.locator('.settings-nav').count())) {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  }
  await page.locator('.settings-nav nav button').filter({ has: page.locator('svg.lucide-cloud') }).first().click()
  await sleep(300)
}

export const account = async (page, mode, name, password = PASSWORD) => {
  await page.locator('.sync-mode-switch button').nth(mode === 'register' ? 1 : 0).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(name)
  await form.locator('input[type=password]').first().fill(password)
  if (mode === 'register') await form.locator('input[type=password]').nth(1).fill(password)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('.sync-account-name').first().textContent({ timeout: 1000 }).catch(() => '')) === name, `signed in as ${name}`, 90_000)
}

/** Shares `note` with `peer` through the context menu. */
export const shareWith = async (page, note, peer) => {
  await page.locator('.file-tree__row', { hasText: note }).first().click({ button: 'right' })
  const choice = page.locator('[role=menuitem]', { hasText: 'Mit FaNotes-Benutzer teilen' }).first()
  // "Teilen" is a collapsed group of the context menu.
  if (!(await choice.isVisible().catch(() => false))) await page.locator('.file-tree__context-menu button', { hasText: /^\s*Teilen\s*$/u }).first().click()
  await choice.click()
  await page.locator('.share-user-dialog input[type=text]').fill(peer)
  await page.locator('.share-user-status strong', { hasText: peer }).waitFor({ timeout: 20_000 })
  await page.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await until(async () => (await page.locator('.share-user-list li').count()) > 0, 'share listed', 20_000)
  await page.locator('.share-user-dialog button', { hasText: 'Schließen' }).last().click()
}

export const paneMetrics = (page) => page.evaluate(() => {
  const node = document.querySelector('.settings-scroll')
  const last = [...node.querySelectorAll('.sync-page')].find((entry) => entry.getClientRects().length > 0)
  const padding = parseFloat(getComputedStyle(node).paddingBottom) || 0
  return {
    scroll: node.scrollHeight,
    client: node.clientHeight,
    wide: node.scrollWidth - node.clientWidth,
    // The height the page needs, also when it is less than the pane.
    content: last ? Math.round(last.getBoundingClientRect().bottom - node.getBoundingClientRect().top + node.scrollTop + padding) : node.scrollHeight,
  }
})
