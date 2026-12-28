// A note shared while it is open with the pen out reaches the other person although the pen is never put away. Its file counted as
// busy all that time, so the first version was not sent: the friend had a name in the list, nothing to open and no message
// (2026-12-26). Forced here: the pen is out from before the share, and the live session, whose start could let the file through, is
// held back. Afterwards both draw together: every stroke once, no conflict copy. And an owner who quits before anything was sent
// starts again with the pen out. Real desktop app, two people, a page with handwriting, the same in the .fanote format, a PDF.
// Run: npx vite build && node scripts/check-share-first-upload-electron.mjs (needs Xvfb; ONLY=famd|fanote|pdf|restart for one)
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { createProfile, createReporter, sleep, startSite, startSyncFront, until } from './lib/desktop-flow.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'
import { Device, acceptShare, shareToEdit } from './lib/share-device.mjs'
import { registerAccount } from './lib/user-share-steps.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1500, previewIdleMs: 600_000 })
const { emptyFamdPayload, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()

const AT = '2026-12-01T10:00:00.000Z'
const COUNT = 12
/** Longer than the wait for the friend's file: what arrives by then came without the live session. */
const HOLD_MS = 25_000
const ARRIVES_MS = 12_000
const wave = (index) => ({ color: '#111827', baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 30 }, (_, k) => ({ x: (90 + (index % 4) * 170 + 4 * k) / 900, y: (300 + Math.floor(index / 4) * 70 + Math.sin(k / 3) * 2) / 1273, t: k * 8, pressure: 0.3 + index / 100 })) })
const inkOf = (strokes) => ({ schemaVersion: 1, title: 'Heft', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes })
/** How many of the first strokes there are, and how often the same one is there twice. */
const tally = (strokes) => {
  const seen = strokes.map(({ points }) => `${points.length}|${Math.round((points[0]?.pressure ?? 0) * 100)}|${Math.round((points[0]?.x ?? 0) * 100)}|${Math.round((points[0]?.y ?? 0) * 100)}`)
  return { all: strokes.length, twice: seen.length - new Set(seen).size }
}

const run = async (format, restart) => {
  const ok = (name, pass, detail) => report(`${format}${restart ? ', the owner quits before it was sent' : ''}: ${name}`, pass, detail)
  const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'share-first-upload-'))
  const site = await startSite(base)
  const profiles = [createProfile('sfu-owner-', { diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote', shapeSnapSensitivity: 0 }), createProfile('sfu-friend-', { diagnosticsNoticeSeen: true, shapeSnapSensitivity: 0 })]
  const folder = path.join(profiles[0].vault, 'Fach')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'Heft.famd'), serializeFamd(format === 'pdf' ? '' : '# Heft\n\nSkalarprodukt\n', { ...emptyFamdPayload(AT), ink: inkOf(Array.from({ length: COUNT }, (_, index) => wave(index))) }, 'v1'))
  if (format === 'pdf') fs.writeFileSync(path.join(folder, 'Heft.pdf'), await plainPdf())
  fs.writeFileSync(path.join(profiles[1].vault, 'Privat.md'), '# Privat\n')
  profiles[0].answerDialogs({ message: [0, 0, 0] })
  const fronts = [await startSyncFront(site, base), await startSyncFront(site, base)]
  const [owner, friend] = [new Device(profiles[0], fronts[0].args), new Device(profiles[1], fronts[1].args)]
  /** The strokes in the friend's file; null while there is none (or none that can be read), which is not the same as an empty one. */
  const inFile = async (device) => { const { strokes } = await device.file(); return strokes ? tally(strokes) : null }
  const inboxOf = (device) => fs.readdirSync(device.profile.vault, { recursive: true }).filter((name) => !/(?:^|\/)\./u.test(name))
  try {
    await Promise.all([owner.start(), friend.start()])
    if (format === 'fanote') await until(() => fs.existsSync(path.join(folder, 'Heft.fanote')), 'the note in the new format', 60_000)
    await registerAccount(owner.page, 'anna.f'); await registerAccount(friend.page, 'ben.k')
    await owner.open('Heft', 'Fach'); await owner.pen(true); await sleep(2500)
    fronts[0].setRoomDelay(HOLD_MS)
    // Nothing of a share gets out, as with a connection that breaks off right then.
    if (restart) await owner.page.route(/\/shares\/[^/]+\/files\//u, (route) => route.abort())
    await shareToEdit(owner, 'ben.k')
    ok('the pen is still out after sharing', await owner.penOn())
    await acceptShare(friend)
    if (restart) {
      await sleep(5000)
      ok('nothing was sent yet', await inFile(friend) === null)
      await owner.end()
      // The note opens at once and joins the live session: nothing is held back here, the pen alone is in the way.
      fronts[0].setRoomDelay(0)
      await owner.start()
      if (!await owner.penOn()) { if (!await owner.board()) await owner.open('Heft', 'Fach'); await owner.pen(true) }
    }
    const arrives = Date.now() + ARRIVES_MS
    let there = null
    await until(async () => { there = await inFile(friend); return there?.all === COUNT }, 'the note at the friend', ARRIVES_MS).catch(() => undefined)
    ok('the friend has the note with all its handwriting', there?.all === COUNT && !there.twice, there ? `${there.all} strokes, ${there.twice} twice` : `no file (${inboxOf(friend).join(', ')})`)
    ok('and the pen was never put away', await owner.penOn())
    if (format === 'pdf') {
      // A file of its own, sent after or before the handwriting: it has the rest of the same time.
      const pdfThere = () => inboxOf(friend).some((name) => /Heft\.pdf$/u.test(name))
      await until(pdfThere, 'the PDF at the friend', Math.max(0, arrives - Date.now())).catch(() => undefined)
      ok('the PDF is there too', pdfThere()); return
    }

    // Now the live session: it knows the strokes of the file that just went out.
    fronts[0].setRoomDelay(0)
    await until(() => owner.page.evaluate(() => /\bLive\b/u.test(document.querySelector('.editor-header, .note-header, main, body')?.innerText ?? '')), 'the live session of the owner', HOLD_MS + 20_000)
    await friend.page.locator('.shared-with-me__item').first().click({ timeout: 10_000 }); await friend.pen(true)
    await sleep(3000)
    await owner.draw(560, 640, 2); await friend.draw(560, 760, 2)
    const want = COUNT + 4
    let last = []
    const same = async () => {
      last = [await owner.board(), await friend.board(), await inFile(owner), await inFile(friend)]
      return last[0] === want && last[1] === want && last[2]?.all === want && last[3]?.all === want && !last[2].twice && !last[3].twice
    }
    await until(same, 'the same on both sides', 25_000).catch(() => undefined)
    ok('both draw on together: every stroke once, on the boards and in the files', await same(), JSON.stringify(last))
    await owner.page.keyboard.press('Control+,'); await sleep(500); await owner.page.keyboard.press('Escape')
    await sleep(6000)
    const copies = [owner, friend].flatMap(inboxOf).filter((name) => /Konflikt/u.test(name))
    ok('no conflict copy on either side', !copies.length, copies.join(', '))
  } catch (error) {
    ok('ran to its end', false, String(error?.message ?? error).split('\n')[0])
  } finally {
    if (failed()) { await owner.shoot(`${format}-owner.png`); await friend.shoot(`${format}-friend.png`) }
    await owner.kill().catch(() => undefined); await friend.kill().catch(() => undefined)
    for (const front of fronts) await front.stop().catch(() => undefined)
    await site.stop()
    for (const profile of profiles) profile.dispose()
    fs.rmSync(base, { recursive: true, force: true })
  }
}

const only = process.env.ONLY
for (const [name, format, restart] of [['famd', 'famd', false], ['fanote', 'fanote', false], ['pdf', 'pdf', false], ['restart', 'famd', true]]) if (!only || only === name) await run(format, restart)
console.log(failed() ? `share first upload: ${failed()} failed` : 'share first upload ok')
process.exit(failed() ? 1 : 0)
