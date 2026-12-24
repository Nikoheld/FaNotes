// Undo and redo of an inserted note while the note is open together with another person. The files must not be written behind
// the live document: it then knows its own strokes no longer and adds each a second time, on both devices and in both files
// (2026-12-24). So nothing changes and a message says why, for the keys and for the button of the message; the editor's own undo
// works as ever, and once the share is over the insertion can be taken out again. Real desktop app, two people, both note formats.
// Run: npx vite build && node scripts/check-note-insert-live-e2e.mjs (needs Xvfb; FORMAT=famd|fanote for one, SHOTS=<folder> for
// pictures, JOIN=<ms,ms> for how long after the friend accepted the undo of the second part is pressed)
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { createProfile, createReporter, sleep, startSite, startSyncFront, until } from './lib/desktop-flow.mjs'
import { Device, acceptShare, shareToEdit } from './lib/share-device.mjs'
import { registerAccount } from './lib/user-share-steps.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1500, previewIdleMs: 600_000 })
const { emptyFamdPayload, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()
const shots = process.env.SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const AT = '2026-12-01T10:00:00.000Z'
const [OWN, PUT] = ['#111827', '#c0392b']
const COUNT = 40
const PAGE = 1273
const pressureOf = (index) => Math.round((0.2007 + index * 0.0015) * 1e4) / 1e4
const topOf = (index) => 300 + Math.floor(index / 5) * 60
const wave = (x, y, width, color, pressure = 0.5) => ({ color, baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 30 }, (_, k) => ({ x: (x + width * k / 29) / 900, y: (y + Math.sin(k / 3) * 2) / PAGE, t: k * 8, pressure })) })
const inkOf = (strokes) => ({ schemaVersion: 1, title: 'Heft', paperStyle: 'lines', sourceWidth: 900, sourceHeight: PAGE, createdAt: AT, updatedAt: AT, strokes })
/** Each own stroke is known by its pressure, wherever it lies. */
const ownIndex = ({ points }) => {
  const index = Math.round(((points[0]?.pressure ?? 0) - 0.2007) / 0.0015)
  return points.length === 30 && index >= 0 && index < COUNT && Math.abs(points[0].pressure - pressureOf(index)) < 3e-4 ? index : -1
}
const tally = (strokes, height) => {
  const seen = new Map()
  let off = 0
  let put = 0
  let drawn = 0
  for (const stroke of strokes) {
    const index = ownIndex(stroke)
    if (stroke.color === PUT) put += 1
    else if (index < 0) drawn += 1
    else { seen.set(index, (seen.get(index) ?? 0) + 1); off = Math.max(off, Math.abs(stroke.points[0].y * height - topOf(index))) }
  }
  return { own: seen.size, twice: [...seen.values()].filter((times) => times > 1).length, off, put, drawn }
}

const run = async (format, join) => {
  const ok = (name, pass, detail) => report(`${format}${join === null ? '' : `, undo ${join} ms after the friend accepted`}: ${name}`, pass, detail)
  const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'note-insert-live-'))
  const site = await startSite(base)
  const profiles = [createProfile('nil-owner-', { diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote', shapeSnapSensitivity: 0 }), createProfile('nil-friend-', { diagnosticsNoticeSeen: true, shapeSnapSensitivity: 0 })]
  const own = Array.from({ length: COUNT }, (_, index) => wave(80 + (index % 5) * 150, topOf(index), 120, OWN, pressureOf(index)))
  const write = (name, text, strokes) => fs.writeFileSync(path.join(profiles[0].vault, name), serializeFamd(text, { ...emptyFamdPayload(AT), textFields: [], ink: inkOf(strokes) }, 'v1'))
  fs.mkdirSync(path.join(profiles[0].vault, 'Fach'), { recursive: true })
  write('Fach/Heft.famd', '# Heft\n\nSkalarprodukt\n', own)
  write('Quelle.famd', `# Quelle\n\n${Array.from({ length: 24 }, (_, line) => `Zeile ${line + 1} der Quelle.`).join('\n\n')}\n`, [wave(75, 178, 250, PUT), wave(75, 500, 160, PUT)])
  fs.writeFileSync(path.join(profiles[0].vault, 'Andere.md'), '# Andere\n')
  fs.writeFileSync(path.join(profiles[1].vault, 'Privat.md'), '# Privat\n')
  profiles[0].answerDialogs({ message: [0, 0, 0] })
  const [owner, friend] = [new Device(profiles[0], (await startSyncFront(site, base)).args), new Device(profiles[1], (await startSyncFront(site, base)).args)]
  const boardOf = async (device) => {
    const { strokes, height } = await device.page.evaluate(() => ({ strokes: window.__beautifyStrokes?.() ?? [], height: document.querySelector('.unified-paper')?.offsetHeight ?? 0 }))
    return tally(strokes, height)
  }
  const fileOf = async (device) => { const { strokes = [], height, text = '' } = await device.file(); return { ...tally(strokes, height), text: text.includes('Zeile 24 der Quelle.') } }
  /** Every own stroke once and where it was, the inserted ones there or not, on the boards and in the files that are asked for. */
  const everywhere = async (name, put, drawn, { boards = [owner, friend], files = [owner, friend] } = {}) => {
    let last = []
    const right = async () => {
      last = [...await Promise.all(boards.map(boardOf)), ...await Promise.all(files.map(fileOf))]
      return last.every((item) => item.own === COUNT && !item.twice && item.off <= 1.5 && item.put === put && item.drawn === drawn && (item.text === undefined || item.text === put > 0))
    }
    await until(right, name, 25_000).catch(() => undefined)
    ok(name, await right(), last.map((item) => `${item.own}${item.twice ? ` (${item.twice} TWICE)` : ''}+${item.put}+${item.drawn} off ${item.off.toFixed(1)}`).join(' | '))
  }
  try {
    await Promise.all([owner.start(), friend.start()])
    if (format === 'fanote') await until(() => fs.existsSync(path.join(owner.profile.vault, 'Fach', 'Heft.fanote')), 'the note in the new format', 60_000)
    await registerAccount(owner.page, 'anna.f'); await registerAccount(friend.page, 'ben.k')
    const { page } = owner
    await owner.open('Heft', 'Fach'); await owner.pen(true)
    await page.locator('.menu-trigger[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('.editor-more-menu button', { hasText: 'Notiz einfügen' }).click()
    await page.locator('.insert-note-dialog input[type="search"]').fill('quelle')
    await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
    await until(async () => await page.locator('.insert-note-dialog').count() === 0, 'the note is inserted', 60_000)
    await until(() => page.locator('[class*="toast"] button:has-text("Rückgängig")').count(), 'the message with its button', 20_000)
    // The message goes after some seconds; its button is kept, a person can be that slow or that quick.
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('[class*="toast"] button')].filter((item) => item.textContent.includes('Rückgängig')).at(-1)
      window.__undoIt = button[Object.keys(button).find((key) => key.startsWith('__reactProps'))].onClick
      window.__said = []
      new MutationObserver((changes) => changes.forEach((change) => change.addedNodes.forEach((node) => { const text = node.textContent ?? ''; if (/gemeinsame Bearbeiten/u.test(text)) window.__said.push(text) }))).observe(document.body, { childList: true, subtree: true })
    })
    const button = () => page.evaluate(() => { window.__undoIt({ stopPropagation() {}, preventDefault() {} }) })
    const said = () => page.evaluate(() => window.__said.splice(0).length)
    await sleep(3000)
    await everywhere('inserted, before the share', 2, 0, { boards: [owner], files: [owner] })
    await shareToEdit(owner, 'ben.k')

    if (join !== null) {
      await acceptShare(friend); await sleep(join)
      await page.keyboard.press('Control+z')
      const early = Date.now()
      await sleep(3000)
      await friend.page.locator('.shared-with-me__item').first().click(); await friend.pen(true).catch(() => undefined)
      await sleep(Math.max(0, 9000 - (Date.now() - early)))
      const { put } = await fileOf(owner)
      await everywhere(put ? 'too late, everything stays' : 'taken out before the note was joined', put, 0)
      await owner.end(); await owner.start()
      if (!await owner.board()) await owner.open('Heft', 'Fach')
      await sleep(5000); await owner.pen(true); await sleep(2000)
      await everywhere('the owner started again', put, 0)
      return
    }
    await acceptShare(friend); await sleep(4000)
    await friend.page.locator('.shared-with-me__item').first().click(); await sleep(4000)
    await friend.pen(true); await owner.pen(true)
    await everywhere('open together', 2, 0)

    let drawn = 0
    for (const [name, press] of [['Ctrl+Z', () => page.keyboard.press('Control+z')], ['the button of the message', button]]) {
      await said()
      const drawing = friend.draw(560, 330 + drawn * 20, 3)
      await sleep(350); await press(); await drawing
      drawn += 3
      await sleep(2500)
      await everywhere(`${name} while the friend draws changes nothing`, 2, drawn)
      ok(`${name}: the message says why`, await said() === 1)
    }
    await owner.draw(560, 700, 1)
    await everywhere('a stroke of the owner', 2, drawn + 1)
    await page.keyboard.press('Control+z')
    await everywhere('Ctrl+Z takes that stroke back', 2, drawn)
    ok('and says nothing', await said() === 0)

    await page.locator('.file-tree__entry-button', { hasText: 'Andere' }).first().click()
    await sleep(Number(process.env.LEFT) || 60); await button()
    ok('the button just after the note was left: the message says why', await until(async () => await said() === 1, 'the message', 5000).then(() => true, () => false))
    await sleep(3000); await button()
    ok('and some seconds later', await until(async () => await said() === 1, 'the message', 5000).then(() => true, () => false))
    await owner.open('Heft'); await sleep(4000)
    await everywhere('the note opened again', 2, drawn)

    await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Heft' }).first().click({ button: 'right' })
    await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
    await page.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
    await page.locator('.share-user-list button', { hasText: 'Widerrufen' }).first().click()
    await sleep(3000); await page.keyboard.press('Escape'); await sleep(3000)
    await button(); await sleep(5000)
    await everywhere('the share is over: the button takes the insertion out', 0, drawn, { boards: [owner], files: [owner] })
    await owner.pen(true)
    await page.keyboard.press('Control+Shift+Z'); await sleep(5000)
    await everywhere('and Ctrl+Shift+Z brings it back', 2, drawn, { boards: [owner], files: [owner] })
  } catch (error) {
    ok('ran to its end', false, String(error?.message ?? error).split('\n')[0])
  } finally {
    await owner.shoot(`${format}-${join}-owner.png`); await friend.shoot(`${format}-${join}-friend.png`)
    await owner.kill().catch(() => undefined); await friend.kill().catch(() => undefined)
    await site.stop()
    for (const profile of profiles) profile.dispose()
    fs.rmSync(base, { recursive: true, force: true })
  }
}

const joins = process.env.JOIN === '' ? [] : (process.env.JOIN ?? '500').split(',').map(Number)
for (const format of process.env.FORMAT ? [process.env.FORMAT] : ['famd', 'fanote']) for (const join of [...(process.env.ONLY_JOIN ? [] : [null]), ...joins]) await run(format, join)
console.log(failed() ? `note insert live: ${failed()} failed` : 'note insert live ok')
process.exit(failed() ? 1 : 0)
