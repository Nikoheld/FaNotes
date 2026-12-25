import { expect, test, type Locator, type Page } from '@playwright/test'
import { EVENT_TITLE, NOTE_PATH, OWN_MARK_TITLE, PASSWORD, STORY_TEXT, TASK_TITLE, appIdentity, noteFiles, vaultAccount } from './seed'
import { CALENDAR_NOTE_PATH, GRADE_BOOK_PATH, HOMEWORK_NOTE_PATH, emptyCalendar, loadCalendar, loadHomework, parseGradeBook, serializeCalendar, serializeGradeBook, serializeHomework } from '../src/vault/files'
import { syncBodyLimit } from './nginx.mjs'

const base = () => `http://127.0.0.1:${Number(process.env.E2E_PORT || 4783)}`

const watch = (page: Page) => {
  const problems: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.url().includes('/api/') && response.status() >= 400) problems.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`)
  })
  return problems
}

const skipTour = async (page: Page) => {
  const tour = page.getByRole('dialog', { name: /Kanti\+ auf dem grossen Bildschirm/ })
  await expect(page.locator('#root .boot, #root .kp-intro')).toHaveCount(0, { timeout: 15_000 })
  if (await tour.isVisible().catch(() => false)) await tour.getByRole('button').first().click()
  await expect(tour).toHaveCount(0)
}

export const signIn = async (page: Page, email: string) => {
  await page.goto('/')
  await skipTour(page)
  await page.locator('input[autocomplete=username]').fill(email)
  await page.locator('input[type=password]').fill(PASSWORD)
  await page.locator('form:has(input[autocomplete=username]) button[type=submit]').click()
  await expect(page.getByRole('heading', { name: 'Heute', exact: true }).first()).toBeVisible({ timeout: 20_000 })
}

const vaultDatabases = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name))

test('own data: the vault opens at sign-in, survives a reload and is wiped at sign-out', async ({ page }) => {
  const problems = watch(page)
  const { email, client } = await vaultAccount(base())
  const syncRequests: string[] = []
  page.on('request', (request) => { if (request.url().includes('/api/v1/sync/')) syncRequests.push(`${request.method()} ${new URL(request.url()).pathname}`) })
  await signIn(page, email)
  // Today: the own task, and the own event in today's list.
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible()
  await expect(page.getByText(EVENT_TITLE).first()).toBeVisible()
  // Grades: the own mark counts and is tagged.
  await page.goto('/noten?fach=ALPHA-1')
  await expect(page.locator('.marks').getByText(OWN_MARK_TITLE)).toBeVisible()
  await expect(page.locator('.marks').getByText('Eigene', { exact: true })).toBeVisible()
  // School mark 5.25 and own mark 6 average to 5.625.
  await expect(page.locator('.course-figures')).toContainText('5.625')
  // The access is kept as non-extractable keys; no password, wrapping key or raw secret is stored.
  expect(await vaultDatabases(page)).toContain('kanti-vault')
  const stored = await page.evaluate(() => new Promise<{ keys: Record<string, boolean>; fields: string[] }>((resolve, reject) => {
    const open = indexedDB.open('kanti-vault', 1)
    open.onsuccess = () => {
      const get = open.result.transaction('access').objectStore('access').get('current')
      get.onsuccess = () => {
        const value = get.result as Record<string, unknown>
        const keys = value.keys as Record<string, CryptoKey>
        resolve({ keys: { data: keys.data.extractable, id: keys.id.extractable, token: (value.tokenKey as CryptoKey).extractable }, fields: Object.keys(value) })
      }
      get.onerror = () => reject(get.error)
    }
  }))
  expect(Object.values(stored.keys)).toEqual([false, false, false])
  expect(stored.fields.sort()).toEqual(['accountId', 'deviceId', 'email', 'expiresAt', 'keys', 'token', 'tokenKey', 'v'])
  // A reload keeps the vault open: the own mark is back without asking for the password again.
  const before = syncRequests.filter((line) => line === 'POST /api/v1/sync/login').length
  await page.reload()
  await skipTour(page)
  await page.goto('/noten?fach=ALPHA-1')
  await expect(page.locator('.marks').getByText(OWN_MARK_TITLE)).toBeVisible()
  await expect(page.getByText('Entsperren')).toHaveCount(0)
  expect(syncRequests.filter((line) => line === 'POST /api/v1/sync/login').length).toBe(before)
  // Sign out: the sync session ends and IndexedDB is wiped.
  await page.goto('/einstellungen')
  await page.getByRole('button', { name: 'In diesem Browser abmelden' }).click()
  await expect(page.locator('input[autocomplete=username]')).toBeVisible()
  await expect.poll(() => vaultDatabases(page)).not.toContain('kanti-vault')
  expect(syncRequests).toContain('POST /api/v1/sync/logout')
  expect(problems).toEqual([])
  // The other device can still read the vault (only this browser's session ended).
  expect((await client.list()).length).toBeGreaterThan(3)
})

test('own data: a session paired by code (no password) shows the hint instead', async ({ page }) => {
  const app = await appIdentity(base())
  const offer = await app.call('POST', '/web-pair/offer', {})
  await app.call('POST', '/web-pair', { code: offer.code, connectionId: 'c0', label: 'E2E Schule', provider: 'schulnetz', finish: true })
  await page.goto('/')
  await skipTour(page)
  await page.locator('.claim-form input').fill(offer.code)
  await page.locator('.claim-form button[type=submit]').click()
  await expect(page.getByRole('heading', { name: 'Heute', exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Mit deinem FaNotes-Konto anmelden, um eigene Noten, Aufgaben und Notizen zu sehen.').first()).toBeVisible()
  await page.goto('/noten')
  await expect(page.getByText('Mit deinem FaNotes-Konto anmelden, um eigene Noten, Aufgaben und Notizen zu sehen.').first()).toBeVisible()
})

test('own data: marks, tasks, events, hidden lessons and planned absences are edited and land encrypted in the vault', async ({ page }) => {
  const problems = watch(page)
  const { email, client } = await vaultAccount(base())
  await signIn(page, email)
  const stored = async (path: string) => { await client.sync(); return new TextDecoder().decode((await client.read(path)).bytes ?? new Uint8Array()) }

  // An own mark: added with the app's form, counted at once, and in grade-book.json for the app to read.
  await page.goto('/noten?fach=ALPHA-1')
  await page.getByRole('button', { name: 'Deine Note hinzufügen' }).click()
  await page.getByLabel('Name', { exact: true }).fill('E2E Note Lambda')
  await page.getByLabel('Note · 1 bis 6').fill('4,5')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.locator('.marks').getByText('E2E Note Lambda')).toBeVisible()
  // 5.25 (school) + 6 (own) + 4.5 (own) over three equal weights.
  await expect(page.locator('.course-figures')).toContainText('5.25')
  expect(await stored('.fanotes/schulnetz/grade-book.json')).toContain('"title":"E2E Note Lambda","mark":4.5,"weight":1.0')

  // The school's own mark can be adjusted without touching the original; restoring brings it back.
  await page.getByRole('button', { name: 'Schulnote anpassen' }).click()
  await page.getByLabel('Deine Note', { exact: true }).fill('3')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.locator('.marks')).toContainText('Angepasst · Schule 5.25 · Gewicht 1')
  await page.locator('.marks').getByRole('button', { name: 'Wiederherstellen' }).click()
  await expect(page.locator('.marks')).not.toContainText('Angepasst')

  // A what-if mark shows the projected average on the subject page and is kept in hypothetical.json.
  await page.getByRole('button', { name: 'Was wäre wenn?', exact: true }).click()
  await page.getByLabel('Note · 1 bis 6').fill('6')
  await page.getByRole('button', { name: 'Hinzufügen', exact: true }).click()
  await expect(page.getByText('Voraussichtlicher Schnitt')).toBeVisible()
  expect(await stored('.fanotes/schulnetz/hypothetical.json')).toContain('"mark":6.0')

  // A task: created, shown on Today, completed.
  await page.goto('/')
  await page.getByRole('button', { name: /Neue Aufgabe/ }).click()
  await page.getByLabel('Was ist zu tun?').fill('E2E Aufgabe My')
  await page.getByRole('button', { name: 'Aufgabe speichern' }).click()
  await expect(page.locator('.vault-tasks').getByText('E2E Aufgabe My')).toBeVisible()
  expect(await stored('Hausaufgaben.md')).toContain('"title":"E2E Aufgabe My"')
  await page.getByRole('checkbox', { name: /Erledigen: E2E Aufgabe My/ }).click()
  await expect(page.locator('.vault-tasks').getByText('E2E Aufgabe My').first()).toBeHidden()
  expect(await stored('Hausaufgaben.md')).toMatch(/"title":"E2E Aufgabe My".*"done":true/u)

  // An own event with a weekly repeat shows up in the agenda.
  await page.goto('/termine')
  await page.getByRole('button', { name: 'Neuer Termin' }).click()
  await page.getByLabel('Titel des Termins').fill('E2E Termin Ny')
  await page.getByLabel('Wiederholen').selectOption('weekly')
  await page.getByRole('button', { name: 'Termin speichern' }).click()
  await expect(page.getByText('E2E Termin Ny').first()).toBeVisible()
  expect(await stored('Kalender.md')).toContain('"title":"E2E Termin Ny"')
  expect(await stored('Kalender.md')).toContain('"recurrence":"weekly"')

  // A lesson hidden and a planned absence.
  await page.goto('/stundenplan')
  const lessons = page.locator('.block', { hasText: 'Testfach Alpha' })
  await expect(lessons.first()).toBeVisible()
  const before = await lessons.count()
  await lessons.first().click()
  await page.getByRole('button', { name: 'Als geplante Absenz markieren' }).click()
  await expect(page.getByRole('button', { name: 'Geplante Absenz entfernen' })).toBeVisible()
  await page.getByRole('button', { name: 'Diese Lektion ausblenden', exact: true }).click()
  await expect(lessons).toHaveCount(before - 1)
  expect(await stored('.fanotes/schulnetz/hidden-lessons.json')).toContain('"mode":"once"')
  expect(await stored('.fanotes/schulnetz/planned-absences.json')).toContain('"subject":"Testfach Alpha"')
  await page.goto('/absenzen')
  await expect(page.locator('.vault-planned')).toContainText('Testfach Alpha')
  // Settings list the hidden lesson and bring it back.
  await page.goto('/einstellungen')
  await expect(page.locator('.vault-settings')).toContainText('Testfach Alpha')
  await page.locator('.vault-settings').getByRole('button', { name: 'Wieder einblenden' }).click()
  await expect(page.locator('.vault-settings')).toContainText('Keine ausgeblendeten Lektionen')

  // Another device changes the mark file; the next change from the page keeps that change.
  await client.update('.fanotes/schulnetz/grade-book.json', (current) => new TextEncoder().encode(new TextDecoder().decode(current!).replace('"archived":[]', '"archived":["fremd"]')))
  await page.goto('/noten?fach=ALPHA-1')
  await page.getByRole('button', { name: 'Deine Note hinzufügen' }).click()
  await page.getByLabel('Name', { exact: true }).fill('E2E Note Xi')
  await page.getByLabel('Note · 1 bis 6').fill('5')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.locator('.marks').getByText('E2E Note Xi')).toBeVisible()
  const book = await stored('.fanotes/schulnetz/grade-book.json')
  expect(book).toContain('"archived":["fremd"]')
  expect(book).toContain('E2E Note Xi')
  expect(book).toContain('E2E Note Lambda')
  expect(problems).toEqual([])
})

test('notes: library, sanitised markdown, handwriting, PDF, image, audio, story, search and a safe text edit', async ({ page }) => {
  const problems = watch(page)
  const { email, client } = await vaultAccount(base(), noteFiles())
  await signIn(page, email)
  await page.goto('/notizen')
  // The library lists the folders; the app's own files and the internal folder never show.
  await expect(page.getByRole('button', { name: /E2E Fach/ })).toBeVisible()
  await expect(page.getByText('Hausaufgaben')).toHaveCount(0)
  await expect(page.getByText('grade-book')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /E2E Geschichte/ })).toBeVisible()
  await page.getByRole('button', { name: /E2E Fach/ }).click()

  // Markdown: rendered, and a script in the text stays text.
  await page.getByRole('button', { name: /E2E Notiz Iota/ }).click()
  await expect(page.locator('.md h1')).toHaveText('E2E Überschrift Kappa')
  await expect(page.locator('.md strong')).toHaveText('fetter')
  await expect(page.locator('.md a[href="https://example.test"]')).toHaveAttribute('rel', /noopener/)
  await expect(page.locator('.md')).toContainText('<script>alert(1)</script>')
  await expect(page.locator('.md script')).toHaveCount(0)

  // An image in a note comes from the vault; a wiki link opens the other note.
  await page.getByRole('button', { name: /E2E Bildnotiz/ }).click()
  const embedded = page.locator('.md img.md-image')
  await expect(embedded).toBeVisible()
  expect(await embedded.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(2)
  await page.locator('.md a.wikilink').click()
  await expect(page.locator('.md h1')).toHaveText('E2E Überschrift Kappa')

  // Handwriting: the strokes are drawn on a canvas.
  await page.getByRole('button', { name: /E2E Handschrift/ }).click()
  const ink = page.locator('.ink-pages canvas')
  await expect(ink).toBeVisible()
  const red = await ink.evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let count = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 60 && data[i + 2] < 60) count += 1
    return count
  })
  expect(red).toBeGreaterThan(50)

  // PDF: pdf.js draws it from the same origin (CSP script-src and worker-src 'self'), with zoom.
  await page.getByRole('button', { name: /E2E Skript/ }).click()
  const pdfCanvas = page.locator('.pdf-page canvas').first()
  await expect(pdfCanvas).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => pdfCanvas.evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let dark = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] < 100 && data[i + 1] < 100 && data[i + 2] < 100) dark += 1
    return dark
  }), { timeout: 15_000 }).toBeGreaterThan(30)
  const before = await pdfCanvas.evaluate((canvas: HTMLCanvasElement) => canvas.clientWidth)
  await page.getByRole('button', { name: 'Vergrössern' }).click()
  await expect.poll(() => pdfCanvas.evaluate((canvas: HTMLCanvasElement) => canvas.clientWidth)).toBeGreaterThan(before)

  // Image and audio.
  await page.getByRole('button', { name: /E2E Bild\b/ }).first().click()
  await expect(page.locator('img.note-image')).toBeVisible()
  await page.getByRole('button', { name: /E2E Ton/ }).click()
  await expect(page.locator('audio.note-media')).toBeVisible()
  await expect.poll(() => page.locator('audio.note-media').evaluate((audio: HTMLAudioElement) => audio.readyState)).toBeGreaterThan(0)

  // A story, read only.
  await page.goto('/notizen')
  await page.getByRole('button', { name: /E2E Geschichte/ }).click()
  await expect(page.locator('.story')).toContainText(STORY_TEXT)
  await expect(page.locator('.story')).toContainText('Szene Pi')

  // Search by title and by text.
  await page.getByRole('searchbox', { name: 'Alle Notizen durchsuchen' }).fill('Skript')
  await expect(page.getByRole('button', { name: /E2E Skript/ })).toBeVisible()
  await page.getByRole('searchbox', { name: 'Alle Notizen durchsuchen' }).fill('fetter')
  await expect(page.getByRole('button', { name: /E2E Notiz Iota/ })).toBeVisible()
  await page.getByRole('searchbox', { name: 'Alle Notizen durchsuchen' }).fill('')

  // Editing the text: saved with the revision that was read.
  await page.goto('/notizen?ordner=E2E%20Fach&notiz=E2E%20Fach%2FE2E%20Notiz%20Iota.md')
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  await page.getByRole('textbox', { name: 'Bearbeiten' }).fill('# Neu geschrieben\n')
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.locator('.md h1')).toHaveText('Neu geschrieben')
  await client.sync()
  expect(new TextDecoder().decode((await client.read('E2E Fach/E2E Notiz Iota.md')).bytes!)).toBe('# Neu geschrieben\n')

  // Edit while another device changes the note: nothing is overwritten.
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  await page.getByRole('textbox', { name: 'Bearbeiten' }).fill('# Meine Fassung\n')
  await client.update('E2E Fach/E2E Notiz Iota.md', () => new TextEncoder().encode('# Fassung vom Handy\n'))
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.getByText('woanders geändert')).toBeVisible()
  await client.sync()
  expect(new TextDecoder().decode((await client.read('E2E Fach/E2E Notiz Iota.md')).bytes!)).toBe('# Fassung vom Handy\n')
  await page.getByRole('button', { name: 'Neu laden', exact: true }).click()
  await expect(page.locator('.md h1')).toHaveText('Fassung vom Handy')
  expect(problems).toEqual([])
})

test('own data: tasks and calendar kept as .fanote archives are not shown as empty and nothing is written beside them', async ({ page }) => {
  const { email, client } = await vaultAccount(base())
  await signIn(page, email)
  await expect(page.getByText(TASK_TITLE).first()).toBeVisible()
  const read = async (path: string) => { await client.sync(); return new TextDecoder().decode((await client.read(path)).bytes ?? new Uint8Array()) }
  const before = await read('Hausaufgaben.md')
  // Another device makes the archives while this tab is open: the next save is refused with a sentence.
  for (const path of ['Hausaufgaben.fanote', 'Kalender.fanote']) await client.update(path, () => new TextEncoder().encode('PK made-up archive'))
  await page.getByRole('button', { name: /Neue Aufgabe/ }).click()
  await page.getByLabel('Was ist zu tun?').fill('E2E Aufgabe Ny')
  await page.getByRole('button', { name: 'Aufgabe speichern' }).click()
  await expect(page.getByRole('dialog').getByText('Die Aufgabendatei lässt sich nicht lesen.', { exact: false })).toBeVisible()
  expect(await read('Hausaufgaben.md')).toBe(before)
  // Loaded afresh, both pages say so and offer no form.
  await page.reload()
  await skipTour(page)
  await expect(page.getByText('Die Aufgabendatei lässt sich nicht lesen.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: /Neue Aufgabe/ })).toHaveCount(0)
  await page.goto('/termine')
  await expect(page.getByText('Der Kalender lässt sich nicht lesen.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Neuer Termin' })).toHaveCount(0)
})

test('a save whose answer is lost and is pressed again changes the same entry, it adds no second one', async ({ page }) => {
  const { email, client } = await vaultAccount(base())
  const stored = async (path: string) => { await client.sync(); return new TextDecoder().decode((await client.read(path)).bytes ?? new Uint8Array()) }
  let lose = false
  // The server takes the upload, the answer never arrives.
  await page.route(/\/api\/v1\/sync\/files\//u, async (route) => {
    if (!lose || route.request().method() !== 'PUT') return route.fallback()
    lose = false
    await route.fetch()
    await route.abort()
  })
  const twice = async (save: string) => {
    lose = true
    const button = page.getByRole('dialog').getByRole('button', { name: save, exact: true })
    await button.click()
    await expect(button).toBeEnabled()
    await button.click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  const times = async (path: string, title: string) => (await stored(path)).split(`"${title}"`).length - 1
  await signIn(page, email)
  await page.getByRole('button', { name: /Neue Aufgabe/ }).click()
  await page.getByLabel('Was ist zu tun?').fill('E2E Einmal Aufgabe')
  await twice('Aufgabe speichern')
  expect(await times('Hausaufgaben.md', 'E2E Einmal Aufgabe')).toBe(1)

  await page.goto('/termine')
  await page.getByRole('button', { name: 'Neuer Termin' }).first().click()
  await page.getByLabel('Titel des Termins').fill('E2E Einmal Termin')
  await twice('Termin speichern')
  expect(await times('Kalender.md', 'E2E Einmal Termin')).toBe(1)

  await page.goto('/noten?fach=ALPHA-1')
  await page.getByRole('button', { name: 'Deine Note hinzufügen' }).click()
  await page.getByLabel('Name', { exact: true }).fill('E2E Einmal Note')
  await page.getByLabel('Note · 1 bis 6').fill('4')
  await twice('Speichern')
  expect(await times('.fanotes/schulnetz/grade-book.json', 'E2E Einmal Note')).toBe(1)
  await page.getByRole('button', { name: 'Was wäre wenn?', exact: true }).click()
  await page.getByLabel('Note · 1 bis 6').fill('6')
  await twice('Hinzufügen')
  expect((await stored('.fanotes/schulnetz/hypothetical.json')).split('"courseId"').length - 1).toBe(1)
})

test('notes: unsaved text stays when the list no longer has the note, and when another note was looked at', async ({ page }) => {
  const { email, client } = await vaultAccount(base(), { 'E2E Fach/Zweite.md': 'E2E andere Notiz' })
  await signIn(page, email)
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent(NOTE_PATH)}`)
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  const editor = page.locator('textarea.note-editor')
  await editor.fill('E2E nur hier getippt')
  await page.getByRole('button', { name: /^Zweite/ }).click()
  await expect(page.getByText('E2E andere Notiz')).toBeVisible()
  await page.getByRole('button', { name: /^E2E Notiz Iota/ }).click()
  await expect(editor).toHaveValue('E2E nur hier getippt')

  // Deleted on another device; an upload makes the page load its list again.
  await client.remove(NOTE_PATH)
  await page.locator('input[type=file]').setInputFiles({ name: 'neu.md', mimeType: 'text/markdown', buffer: Buffer.from('x') })
  await expect(page.getByRole('button', { name: /^neu/ })).toBeVisible()
  await expect(page.getByText('Diese Notiz ist nicht mehr da')).toBeVisible()
  await expect(editor).toHaveValue('E2E nur hier getippt')
  // Saving does not bring the deleted note back.
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.getByText('woanders geändert')).toBeVisible()
  await expect(editor).toHaveValue('E2E nur hier getippt')
  expect((await client.list()).map((entry) => entry.path)).not.toContain(NOTE_PATH)
  await page.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(editor).toHaveCount(0)
  await expect(page.getByText('Diese Notiz ist nicht mehr da')).toHaveCount(0)
})

test('notes: a picture is read when it comes near the screen', async ({ page }) => {
  const picture = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  const long = `${Array.from({ length: 150 }, (_, at) => `Absatz ${at}`).join('\n\n')}\n\n![E2E Bild](unten.png)\n`
  const { email } = await vaultAccount(base(), { 'E2E Fach/Lang.md': long, 'E2E Fach/unten.png': picture })
  await signIn(page, email)
  await page.waitForLoadState('networkidle')
  let files = 0
  page.on('request', (request) => { if (request.url().includes('/api/v1/sync/files/')) files += 1 })
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent('E2E Fach/Lang.md')}`)
  await expect(page.getByText('Absatz 149')).toBeAttached()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('img.md-image')).toHaveCount(0)
  const before = files
  await page.getByText('Absatz 149').scrollIntoViewIfNeeded()
  await expect(page.locator('img.md-image')).toHaveCount(1)
  expect(files).toBe(before + 1)
})

/** A PDF from the bodies of its objects, numbered from 1; the first is the catalog. */
const pdfOf = (objects: string[]) => {
  let out = '%PDF-1.5\n'
  const offsets = objects.map((body, index) => { const at = out.length; out += `${index + 1} 0 obj\n${body}\nendobj\n`; return at })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}
const pdfStream = (dictionary: string, data: string) => `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`
const onePage = (resources: string, content: string, ...more: string[]) => pdfOf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${resources} /Contents 4 0 R >>`,
  pdfStream('', content),
  ...more,
])

/** One page: a rectangle in a spot colour (red, through a PostScript function) and a line of text. */
const spotColourPdf = () => onePage(
  '<< /Font << /F1 7 0 R >> /ColorSpace << /CS0 5 0 R >> >>',
  '/CS0 cs 1 scn 0 421 595 421 re f 0 g BT /F1 24 Tf 60 200 Td (E2E Sonderfarbe) Tj ET',
  '[ /Separation /E2ESpot /DeviceRGB 6 0 R ]',
  pdfStream('/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]', '{ 0 0 }'),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
)

// ---- Scanned pages. Every picture is 64 x 64, white in its upper half and black in its lower one. ----

const hex = (bytes: number[] | Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const bytesOfBits = (bits: string) => (bits.padEnd(Math.ceil(bits.length / 8) * 8, '0').match(/.{8}/gu) ?? []).map((byte) => Number.parseInt(byte, 2))
/**
 * Fax coding (CCITT group 4): 32 white lines ("as the line above"), one black line (a white run of 0 and a black run
 * of 64, spelled out), then 31 lines like it.
 */
const FAX = bytesOfBits('1'.repeat(32) + '001' + '00110101' + '0000001111' + '0000110111' + '11'.repeat(31))
const bigEndian = (value: number) => [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff)
/** The same picture as JBIG2: the page's description and one generic region, fax coded. */
const jbig2 = () => {
  const segment = (number: number, type: number, data: number[]) => [...bigEndian(number), type, 0, 1, ...bigEndian(data.length), ...data]
  return [
    ...segment(0, 48, [...bigEndian(64), ...bigEndian(64), ...bigEndian(0), ...bigEndian(0), 0, 0, 0]),
    ...segment(1, 38, [...bigEndian(64), ...bigEndian(64), ...bigEndian(0), ...bigEndian(0), 0, 1, ...FAX]),
  ]
}
/** The same picture as JPEG 2000, lossless: the codestream OpenJPEG wrote for it. */
const JPEG2000 = Buffer.from('/0//UQApAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAABBwEB/1IADAAAAAEAAAQEAAH/XAAEQED/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjP/kAAKAAAAAACcAAH/k9+FFvEyhA0r/34urgJaoN2IgAAAAAAAMJCX/2l0F0AAAAAAAAwkJf9vpEAAAAAAAwkJf/fUcAAAAAABhIS/++o4AAAAAADCQl/99RwAAAAAAGEhL/76jgAAAAAAMJCX/z6jgAAAAAAMJCX/b6jgAAAAAAMJCX/31HAAAAAAAYSEv/vqOAAAAAAAwkJf/3//2Q==', 'base64')
/** A page that is nothing but the picture, as a scanner writes it. */
const scanPdf = (picture: string, filter: string, data: number[] | Uint8Array, mask = false) => onePage(
  '<< /XObject << /Scan 5 0 R >> >>',
  `${mask ? '0 g ' : ''}q 595 0 0 842 0 0 cm /Scan Do Q`,
  pdfStream(`/Type /XObject /Subtype /Image /Width 64 /Height 64 ${picture} /Filter [/ASCIIHexDecode ${filter}`, `${hex(data)}>`),
)
const FAX_FILTER = '/CCITTFaxDecode] /DecodeParms [null << /K -1 /Columns 64 /Rows 64 >>]'
const SCANS = {
  'Fax': scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 1', FAX_FILTER, FAX),
  'Fax als Schablone': scanPdf('/ImageMask true /BitsPerComponent 1', FAX_FILTER, FAX, true),
  'JBIG2': scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 1', '/JBIG2Decode]', jbig2()),
  'JPEG 2000': scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 8', '/JPXDecode]', JPEG2000),
}
/** Japanese text in a font that is not in the file, coded through one of pdf.js's character maps. */
const japanesePdf = () => onePage(
  '<< /Font << /F1 5 0 R >> >>',
  'BT /F1 48 Tf 60 400 Td <304230443046304865E5672C8A9E> Tj ET',
  '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
  '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
  '<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [-92 -250 1010 922] /ItalicAngle 0 /Ascent 752 /Descent -221 /CapHeight 737 /StemV 114 >>',
)

/**
 * What the page and the PDF worker complain about: errors, pdf.js's warnings and everything the CSP blocks. A block
 * inside a worker reaches no console by itself, and pdf.js catches the error: both say it here.
 */
const pdfComplaints = async (page: Page) => {
  const messages: string[] = []
  page.on('console', (message) => { if (message.type() === 'error' || /^Warning:|Content Security Policy/u.test(message.text())) messages.push(message.text()) })
  page.on('pageerror', (error) => messages.push(error.message))
  const report = "addEventListener('securitypolicyviolation', (event) => console.error(`Content Security Policy: ${event.violatedDirective} ${event.blockedURI}`));"
  await page.addInitScript(report)
  const listening = { workers: 0 }
  await page.route('**/assets/pdf.worker.min-*.js', async (route) => {
    const response = await route.fetch()
    listening.workers += 1
    await route.fulfill({ response, body: `${report}\n${await response.text()}` })
  })
  return { messages, listening }
}

const openPdf = async (page: Page, name: string) => {
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent(`E2E Fach/${name}.pdf`)}`)
  const canvas = page.locator('.pdf-page canvas').first()
  await expect(canvas).toBeVisible({ timeout: 15_000 })
  return canvas
}
/** The colour at the middle of the page's width, `down` of the way down. */
const pixel = (canvas: Locator, down: number) => canvas.evaluate((node: HTMLCanvasElement, at) => [...node.getContext('2d')!.getImageData(node.width / 2, node.height * at, 1, 1).data], down)
const darkBetween = (canvas: Locator, from: number, to: number) => canvas.evaluate((node: HTMLCanvasElement, [top, bottom]) => {
  const { data } = node.getContext('2d')!.getImageData(0, node.height * top, node.width, node.height * (bottom - top))
  return data.some((value, index) => index % 4 === 0 && value < 80 && data[index + 3] === 255)
}, [from, to])

test('notes: a PDF is drawn under the live CSP, without a message that something was blocked', async ({ page }) => {
  const { messages, listening } = await pdfComplaints(page)
  const { email } = await vaultAccount(base(), { 'E2E Fach/Farbe.pdf': spotColourPdf() })
  await signIn(page, email)
  const drawing = page.waitForEvent('worker')
  const fetched: string[] = []
  page.on('request', (request) => fetched.push(new URL(request.url()).pathname))
  const canvas = await openPdf(page, 'Farbe')
  // The worker is a file of the site.
  expect((await drawing).url()).toMatch(/\/assets\/pdf\.worker\.min-[^/]+\.js$/u)
  // Red above (the spot colour), dark letters below.
  await expect.poll(() => pixel(canvas, 0.25)).toEqual([255, 0, 0, 255])
  await expect.poll(() => darkBetween(canvas, 0.7, 0.82)).toBe(true)
  await page.waitForLoadState('networkidle')
  // A PDF that needs no decoder and no character map loads none.
  expect(fetched.filter((path) => path.startsWith('/assets/pdfjs-'))).toEqual([])
  expect(listening.workers).toBeGreaterThan(0)
  // pdf.js says that it computes this colour in JavaScript: that is what useWasm: false asks for.
  expect(messages.filter((message) => !message.includes('PostScript function to wasm'))).toEqual([])
})

for (const [name, bytes] of Object.entries(SCANS)) {
  test(`notes: a scanned page is drawn with the site's decoder (${name})`, async ({ page }) => {
    const { messages, listening } = await pdfComplaints(page)
    const { email } = await vaultAccount(base(), { [`E2E Fach/${name}.pdf`]: bytes })
    await signIn(page, email)
    const canvas = await openPdf(page, name)
    await expect.poll(() => pixel(canvas, 0.75), { message: 'black below' }).toEqual([0, 0, 0, 255])
    expect(await pixel(canvas, 0.25), 'white above').toEqual([255, 255, 255, 255])
    await page.waitForLoadState('networkidle')
    await expect(page.locator('.pdf-page-note')).toHaveCount(0)
    expect(listening.workers).toBeGreaterThan(0)
    expect(messages).toEqual([])
  })
}

test('notes: Japanese text in a font that is not in the PDF is drawn', async ({ page }) => {
  const { messages } = await pdfComplaints(page)
  const { email } = await vaultAccount(base(), { 'E2E Fach/Japanisch.pdf': japanesePdf() })
  await signIn(page, email)
  const map = page.waitForResponse((response) => response.url().endsWith('/cmaps/UniJIS-UCS2-H.bcmap'))
  const canvas = await openPdf(page, 'Japanisch')
  expect((await map).status()).toBe(200)
  await expect.poll(() => darkBetween(canvas, 0.45, 0.55)).toBe(true)
  await page.waitForLoadState('networkidle')
  // The font itself is the device's business.
  expect(messages.filter((message) => !message.includes('Cannot load system font'))).toEqual([])
})

test('notes: a picture that cannot be decoded is said on its page', async ({ page }) => {
  // The start of a JPEG 2000 picture and nothing that can be read after it.
  const broken = scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 8', '/JPXDecode]', [0xff, 0x4f, 0xff, 0x51, ...new Array<number>(40).fill(0)])
  const { email } = await vaultAccount(base(), { 'E2E Fach/Kaputt.pdf': broken })
  await signIn(page, email)
  await openPdf(page, 'Kaputt')
  await expect(page.locator('.pdf-page-note')).toHaveText('Ein Bild auf dieser Seite konnte nicht gezeichnet werden.')
})

const NOT_SAVED_LARGE = 'Nicht gespeichert: Die Datei würde damit grösser als 16 MB'

test('a file of the largest size is uploaded, one byte more is refused before it is sent', async ({ page }) => {
  const largest = syncBodyLimit() - 28
  const { email } = await vaultAccount(base())
  const sent: number[] = []
  page.on('request', (request) => { if (request.method() === 'PUT' && request.url().includes('/api/v1/sync/files/')) sent.push(Number(request.headers()['content-length'] ?? request.postDataBuffer()?.length)) })
  await signIn(page, email)
  await page.goto('/notizen')
  const picker = page.locator('input[type=file]')
  await picker.setInputFiles({ name: 'zuviel.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(largest + 1) })
  await expect(page.getByText('«zuviel.bin» ist grösser als 16 MB und wurde nicht hochgeladen. Grössere Dateien kannst du in der FaNotes-App hinzufügen.')).toBeVisible()
  expect(sent).toEqual([])
  await picker.setInputFiles({ name: 'voll.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(largest) })
  await expect(page.getByText('1 Datei hochgeladen')).toBeVisible({ timeout: 30_000 })
  // The server, limited as nginx is, took it.
  expect(sent).toHaveLength(1)
})

test('a task list that would grow over the limit, and a 413: said clearly, what was typed stays', async ({ page }) => {
  const { email, client } = await vaultAccount(base(), { 'E2E Fach/Kurz.md': 'E2E kurz' })
  // The list is just under the limit: long text beside the entries.
  await client.update('Hausaufgaben.md', (current) => new Uint8Array(Buffer.concat([Buffer.from(current!), Buffer.alloc(syncBodyLimit() - 28 - current!.length - 20, 'x')])))
  await signIn(page, email)
  await page.getByRole('button', { name: /Neue Aufgabe/ }).click()
  const title = page.getByLabel('Was ist zu tun?')
  await title.fill('E2E zu viel')
  await page.getByRole('button', { name: 'Aufgabe speichern' }).click()
  await expect(page.getByRole('dialog').getByText(NOT_SAVED_LARGE)).toBeVisible({ timeout: 30_000 })
  await expect(title).toHaveValue('E2E zu viel')

  await page.route(/\/api\/v1\/sync\/files\//u, (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 413, contentType: 'text/html', body: '<h1>413</h1>' }) : route.fallback()))
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent('E2E Fach/Kurz.md')}`)
  await page.getByRole('button', { name: 'Bearbeiten' }).click()
  const editor = page.locator('textarea.note-editor')
  await editor.fill('E2E mein Entwurf')
  await page.getByRole('button', { name: 'Notiz speichern' }).click()
  await expect(page.getByText(NOT_SAVED_LARGE)).toBeVisible()
  await expect(editor).toHaveValue('E2E mein Entwurf')
})

/** What another device of the account does with one file: read, change the text, write. */
const elsewhere = async (client: Awaited<ReturnType<typeof vaultAccount>>['client'], path: string, change: (text: string) => string) => {
  await client.sync()
  await client.update(path, (current) => new TextEncoder().encode(change(new TextDecoder().decode(current!))))
  return async () => { await client.sync(); return new TextDecoder().decode((await client.read(path)).bytes!) }
}
/** A day some days from now, far enough ahead that it is in the agenda whenever the test runs. */
const inDays = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const weeklyCalendar = () => serializeCalendar({ ...emptyCalendar(), events: [{ id: 'e2e-series', calendarId: 'personal', title: 'E2E Serie My', start: `${inDays(2)}T16:00`, end: `${inDays(2)}T17:00`, allDay: false, location: 'Raum 1', notes: 'vorher', notePath: '', recurrence: 'weekly', recurrenceUntil: null, exceptionDates: [] }] })

test('a form that was open while the phone changed the entry writes only what was changed in it', async ({ page }) => {
  const problems = watch(page)
  const { email, client } = await vaultAccount(base(), { [CALENDAR_NOTE_PATH]: weeklyCalendar() })
  await signIn(page, email)
  const save = async (name: string) => {
    await page.getByRole('dialog').getByRole('button', { name, exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }

  // An event: the tab has the form open, the phone changes notes, place and skips a day, the tab changes the title.
  await page.goto('/termine')
  await page.locator('.tl-item', { hasText: 'E2E Serie My' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Bearbeiten' }).click()
  await expect(page.getByLabel('Titel des Termins')).toHaveValue('E2E Serie My')
  const calendarNow = await elsewhere(client, CALENDAR_NOTE_PATH, (text) => serializeCalendar({ ...loadCalendar(text)!, events: loadCalendar(text)!.events.map((event) => ({ ...event, notes: 'vom Handy', location: 'Halle 3', exceptionDates: [inDays(16)] })) }, text))
  await page.getByLabel('Titel des Termins').fill('E2E Serie neu')
  await save('Termin speichern')
  expect(loadCalendar(await calendarNow())!.events).toMatchObject([{ title: 'E2E Serie neu', notes: 'vom Handy', location: 'Halle 3', exceptionDates: [inDays(16)] }])

  // A task.
  await page.goto('/')
  await page.locator('.vault-tasks').getByRole('button', { name: new RegExp(TASK_TITLE) }).filter({ has: page.locator('.task-title') }).click()
  const tasksNow = await elsewhere(client, HOMEWORK_NOTE_PATH, (text) => serializeHomework({ ...loadHomework(text)!, tasks: loadHomework(text)!.tasks.map((task) => ({ ...task, notes: 'vom Handy', priority: 'high' as const })) }, text))
  await page.getByLabel('Was ist zu tun?').fill('E2E Aufgabe neu')
  await save('Aufgabe speichern')
  expect(loadHomework(await tasksNow())!.tasks).toMatchObject([{ title: 'E2E Aufgabe neu', notes: 'vom Handy', priority: 'high' }])

  // An own mark, then a school mark's adjustment.
  await page.goto('/noten?fach=ALPHA-1')
  await page.getByRole('button', { name: 'Deine Note bearbeiten' }).click()
  const bookNow = await elsewhere(client, GRADE_BOOK_PATH, (text) => serializeGradeBook({ ...parseGradeBook(text), own: parseGradeBook(text).own.map((mark) => ({ ...mark, weight: 2 })) }))
  await page.getByLabel('Name', { exact: true }).fill('E2E Note neu')
  await save('Speichern')
  expect(parseGradeBook(await bookNow()).own).toMatchObject([{ title: 'E2E Note neu', weight: 2 }])
  await page.getByRole('button', { name: 'Schulnote anpassen' }).click()
  await page.getByLabel('Deine Note', { exact: true }).fill('4')
  await save('Speichern')
  await page.getByRole('button', { name: 'Schulnote anpassen' }).click()
  await elsewhere(client, GRADE_BOOK_PATH, (text) => serializeGradeBook({ ...parseGradeBook(text), adjustments: parseGradeBook(text).adjustments.map((item) => ({ ...item, weight: 3 })) }))
  await page.getByLabel('Deine Note', { exact: true }).fill('3')
  await save('Speichern')
  expect(parseGradeBook(await bookNow()).adjustments).toMatchObject([{ mark: 3, weight: 3 }])
  expect(problems).toEqual([])
})

test('an entry deleted elsewhere while its form is open: said so, the form and its text stay, a second save adds it back', async ({ page }) => {
  const problems = watch(page)
  const { email, client } = await vaultAccount(base(), { [CALENDAR_NOTE_PATH]: weeklyCalendar() })
  await signIn(page, email)
  await page.goto('/termine')
  await page.locator('.tl-item', { hasText: 'E2E Serie My' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Bearbeiten' }).click()
  const stored = await elsewhere(client, CALENDAR_NOTE_PATH, (text) => serializeCalendar({ ...loadCalendar(text)!, events: [] }, text))
  await page.getByLabel('Titel des Termins').fill('E2E Serie zurück')
  const form = page.getByRole('dialog')
  await form.getByRole('button', { name: 'Termin speichern' }).click()
  await expect(form.getByText('auf einem anderen Gerät gelöscht', { exact: false })).toBeVisible()
  // The list no longer has the entry; the form stays with what was typed.
  await expect(page.locator('.tl-item', { hasText: 'E2E Serie' })).toHaveCount(0)
  await expect(page.getByLabel('Titel des Termins')).toHaveValue('E2E Serie zurück')
  expect(loadCalendar(await stored())!.events).toEqual([])
  await form.getByRole('button', { name: 'Termin speichern' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(loadCalendar(await stored())!.events).toMatchObject([{ id: 'e2e-series', title: 'E2E Serie zurück', notes: 'vorher', recurrence: 'weekly' }])
  await expect(page.locator('.tl-item', { hasText: 'E2E Serie zurück' }).first()).toBeVisible()
  expect(problems).toEqual([])
})

test('notes: a file with a time no date can hold is listed without a date, the page stays', async ({ page }) => {
  const problems = watch(page)
  const { email, client } = await vaultAccount(base())
  const options = (client as unknown as { options: { now?: () => number } }).options
  options.now = () => 1e20
  await client.update('E2E Zeitlos.pdf', () => new TextEncoder().encode('%PDF-1.4 made-up'))
  options.now = undefined
  await signIn(page, email)
  await page.goto('/notizen')
  const row = page.locator('.note-row-main', { hasText: 'E2E Zeitlos' })
  await expect(row).toBeVisible()
  await expect(row.locator('small')).toHaveText('PDF')
  expect(problems).toEqual([])
})
