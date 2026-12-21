// The real desktop app (Electron under Xvfb, temp profile, synthetic vault, fanotes-site run locally): a live link of a
// converted note never publishes another note that gets its old name, the settings say when a share is paused, and the
// link goes on once the shared note is back. The rule itself, with every other case: check-share-wrong-note.mjs.
// Not in CI (needs Xvfb and a vite build): npx vite build && node scripts/check-share-wrong-note-e2e.mjs
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'wrong-note-'))
const site = await startSite(base)
const profile = createProfile('wn-', { experimentalFanoteFormat: true })
const at = (name) => path.join(profile.vault, 'Mathe', name)
const inVault = () => fs.readdirSync(path.join(profile.vault, 'Mathe')).sort()
fs.mkdirSync(path.join(profile.vault, 'Mathe'), { recursive: true })
fs.writeFileSync(at('X.md'), '# Vektoren\n\nSkalarprodukt\nKreuzprodukt\nBetrag\n')
fs.writeFileSync(at('Andere.md'), '# Andere\n\nText\n')
profile.answerDialogs({ message: [0] })
/** Every text the page of the link ever showed. */
const seen = []
let shareId = ''
const look = async () => {
  if (!shareId) return ''
  const body = await fetch(`${site.origin}/api/v1/share/${shareId}`, { headers: { Accept: 'application/json', 'X-FaNotes-Share': '1' } }).then((response) => response.json()).catch(() => null)
  const text = (body?.notes ?? []).map((note) => note.content).join('\n')
  if (text && text !== seen.at(-1)) seen.push(text)
  return text
}
const watch = setInterval(() => { void look() }, 200)
let app = null
try {
  const front = await startSyncFront(site, base)
  app = launch(profile, front.args)
  const { page } = await connect(app)
  await dismissNotices(page)
  await until(() => fs.existsSync(at('X.fanote')) && fs.existsSync(at('Andere.fanote')), 'the notes are converted', 90_000)
  const row = (name, kind) => page.locator(`.file-tree__row${kind ? `[data-kind="${kind}"]` : ''}`, { hasText: name }).first()
  if (!await row('Andere').isVisible().catch(() => false)) await row('Mathe', 'folder').click()
  await row('X').waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('.file-tree__row', { hasText: /^\s*X\s*$/u }).first().click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: /^\s*Live/u }).first().click()
  const settings = () => page.evaluate(() => window.fanotes.bootstrap().then((data) => JSON.parse(data.settings.shareRecent || '{"shares":[]}').shares))
  await until(async () => { shareId = (await settings())[0]?.id ?? ''; return Boolean(shareId) }, 'the live link', 20_000)
  for (let count = 0; count < 3; count += 1) { await page.keyboard.press('Escape'); await sleep(150) }
  ok('the link shows the shared note', (await look()).includes('Skalarprodukt'))
  ok('the share remembers its archive', (await settings())[0].source?.archive === 'Mathe/X.fanote', JSON.stringify((await settings())[0].source))

  /** Typing in another note is what sends every live link. */
  const typeElsewhere = async (text) => {
    await row('Andere').click()
    const editor = page.locator('.cm-content').first()
    await editor.waitFor({ state: 'visible', timeout: 15_000 })
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(text)
    await sleep(4_500)
  }
  const pausedLine = async () => {
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav nav button[aria-label="Teilen"]').first().click()
    await sleep(1_500)
    const line = await page.locator('[data-share-paused]').first().innerText({ timeout: 1_000 }).catch(() => '')
    for (let count = 0; count < 2; count += 1) { await page.keyboard.press('Escape'); await sleep(200) }
    await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5_000 }).catch(() => undefined)
    return line
  }

  // The reported case: another X.md arrives; the converter gives it a conflict name.
  fs.writeFileSync(at('X.md'), '# Tagebuch\n\nGEHEIM eins\n')
  await typeElsewhere(' eins')
  await until(() => !fs.existsSync(at('X.md')), 'the other note is converted', 60_000).catch(() => undefined)
  await typeElsewhere(' zwei')
  ok('another X.md arrived: nothing of it was ever on the page', seen.every((text) => !text.includes('GEHEIM')), inVault().join())

  // The shared note gets another name outside the app, another one takes its name.
  fs.renameSync(at('X.fanote'), at('Umbenannt.fanote'))
  await sleep(2_500)
  fs.writeFileSync(at('X.md'), '# Tagebuch\n\nGEHEIM zwei\n')
  await typeElsewhere(' drei')
  await until(() => fs.existsSync(at('X.fanote')), 'the new note took the name', 60_000).catch(() => undefined)
  await typeElsewhere(' vier')
  ok('another note took the name: nothing of it was ever on the page', seen.every((text) => !text.includes('GEHEIM')) && (await look()).includes('Skalarprodukt'), inVault().join())
  const line = await pausedLine()
  ok('the settings say that the share is paused', line.startsWith('Wird nicht aktualisiert'), line)

  // The shared note comes back under its name.
  fs.renameSync(at('X.fanote'), at('Tagebuch.fanote'))
  await sleep(1_500)
  fs.renameSync(at('Umbenannt.fanote'), at('X.fanote'))
  await sleep(3_500)
  await typeElsewhere(' fuenf')
  const after = await pausedLine()
  ok('the note is back: the share is no longer paused', after === '', after)
  ok('and still nothing of the other notes was on the page', seen.length > 0 && seen.every((text) => !text.includes('GEHEIM')))
  await quit(app, page)
  app = null
} catch (error) {
  ok('script ran to the end', false, String(error?.stack || error).slice(0, 500))
} finally {
  clearInterval(watch)
  if (app) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  profile.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
