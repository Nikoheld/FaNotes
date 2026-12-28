// An older version of a shared note is restored as a change in the live document: everybody gets exactly that version, once, and
// it can be undone. On a new board behind the document, as in a note that is not shared, the handwriting came twice (24 strokes became
// 44), also in a share that the others may only read. Without a connection it is refused, also when the app was started without
// one: the version would be gone as soon as the note is joined.
// Real desktop app, two people, both note formats.
// Run: npx vite build && node scripts/check-version-restore-live-e2e.mjs (needs Xvfb; FORMAT=famd|fanote with
// PART=read|edit|friend|busy|nobody|offer|offline|cold for one case, SHOTS=<folder> for pictures)
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { createProfile, createReporter, sleep, startSite, startSyncFront, still, until } from './lib/desktop-flow.mjs'
import { Device, acceptShare, openShared, shareWith } from './lib/share-device.mjs'
import { registerAccount } from './lib/user-share-steps.mjs'

const { emptyFamdPayload, parseFamd, serializeFamd, stripFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1500, previewIdleMs: 600_000 })
if (process.env.SHOTS) fs.mkdirSync(process.env.SHOTS, { recursive: true })
const AT = '2026-12-01T10:00:00.000Z'
const PAGE = 1273
const COUNT = 20
const REFUSED = /ist geteilt und gerade nicht verbunden/u
const stroke = (index) => ({ color: '#111827', baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 12 + index }, (_, k) => ({ x: (90 + (index % 4) * 90 + k * 3) / 900, y: (420 + Math.floor(index / 4) * 50 + Math.sin(k / (2 + index % 5)) * 9) / PAGE, t: index * 900 + k * 9, pressure: 0.5 })) })

/** `part`: 'read' and 'edit' are the right of the other person while both have the note open; 'friend': the other person, who may edit, restores it;
 * 'busy': the other person writes all the time while it is restored; 'nobody': shared to edit, both are in
 * another note and the owner restores it from there; 'offer': shared, not accepted yet; 'offline': the owner has it open without a
 * connection, until the app no longer tries to join; 'cold': the owner's app was started without one. */
const run = async (format, part) => {
  const ok = (name, pass, detail) => report(`${format}, ${part}: ${name}`, pass, detail)
  const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'version-restore-live-'))
  const site = await startSite(base)
  const profiles = [createProfile('vrl-owner-', { diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote', shapeSnapSensitivity: 0 }), createProfile('vrl-friend-', { diagnosticsNoticeSeen: true, shapeSnapSensitivity: 0 })]
  fs.mkdirSync(path.join(profiles[0].vault, 'Fach'), { recursive: true })
  fs.writeFileSync(path.join(profiles[0].vault, 'Fach', 'Heft.famd'), serializeFamd('# Heft\n\nSkalarprodukt\n', { ...emptyFamdPayload(AT), textFields: [], ink: { schemaVersion: 1, title: 'Heft', paperStyle: 'lines', sourceWidth: 900, sourceHeight: PAGE, createdAt: AT, updatedAt: AT, strokes: Array.from({ length: COUNT }, (_, index) => stroke(index)) } }, 'v1'))
  // Not a file somebody is still writing: it is converted at the start.
  const old = new Date(Date.now() - 3_600_000)
  fs.utimesSync(path.join(profiles[0].vault, 'Fach', 'Heft.famd'), old, old)
  fs.writeFileSync(path.join(profiles[0].vault, 'Andere.md'), '# Andere\n')
  fs.writeFileSync(path.join(profiles[1].vault, 'Privat.md'), '# Privat\n')
  profiles[0].answerDialogs({ message: [0, 0, 0] })
  const front = await startSyncFront(site, base)
  const [owner, friend] = [new Device(profiles[0], front.args), new Device(profiles[1], (await startSyncFront(site, base)).args)]
  const counts = async (devices) => (await Promise.all(devices.flatMap((device) => [device.board(), device.file().then(({ spots }) => spots.length)]))).join(' ')
  const everywhere = async (name, want, devices) => {
    const wanted = devices.flatMap(() => [want, want]).join(' ')
    await until(async () => await counts(devices) === wanted, name, 40_000).catch(() => undefined)
    const now = await counts(devices)
    ok(name, now === wanted, `board and file ${now}, wanted ${want}`)
  }
  /** The text of the note without what else its file holds (backups have the text too). */
  const hasOldText = async (device) => !/Zeile 40/u.test(stripFamdPayload((await device.file()).text ?? 'Zeile 40'))
  const texts = async (name, wanted, devices) => {
    await until(async () => (await Promise.all(devices.map(hasOldText))).every((is) => is === wanted), name, 40_000).catch(() => undefined)
    const now = await Promise.all(devices.map(hasOldText))
    ok(name, now.every((is) => is === wanted), `the old text: ${now.join(' ')}`)
  }
  /** Restores the oldest version of the note, from the dialog of whichever note is open; answers what the dialog says when it refuses. */
  const restoreOldest = async (by = owner) => {
    const { page } = by
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem]', { hasText: 'Versionsverlauf' }).click()
    const row = page.locator('.backup-browser .bb-pane--notes .bb-note', { hasText: 'Heft' }).first()
    await row.waitFor({ timeout: 20_000 }); await row.click()
    await page.waitForSelector('.backup-browser .bb-entry', { timeout: 15_000 })
    const list = () => page.locator('.backup-browser .bb-entry').allInnerTexts().then((rows) => rows.join('|'))
    await still(list, 300, 800)
    await page.locator('.backup-browser .bb-chips button', { hasText: /Version|Automatisch/u }).first().click().catch(() => undefined)
    await page.locator('.backup-browser .bb-entry').last().click(); await still(() => page.locator('.backup-browser').innerText(), 400, 1200)
    await page.locator('.backup-browser .bb-footer button', { hasText: 'Wiederherstellen…' }).click()
    await page.locator('.backup-browser .bb-footer button', { hasText: 'Ja, wiederherstellen' }).click()
    await until(async () => !await page.locator('.backup-browser .bb-footer button', { hasText: 'Ja, wiederherstellen' }).count() || await page.locator('.backup-browser .bb-notice').count(), 'the restore ends', 40_000).catch(() => undefined)
    await sleep(1500)
    const said = await page.locator('.backup-browser .bb-notice').first().innerText({ timeout: 1000 }).catch(() => '')
    if (process.env.SHOTS) await by.shoot(`${format}-${part}-restore-${said ? 'refused' : 'done'}.png`)
    await page.keyboard.press('Escape'); await sleep(500)
    if (await page.locator('.backup-browser').count()) await page.keyboard.press('Escape')
    return said
  }
  try {
    await Promise.all([owner.start(), friend.start()])
    await registerAccount(owner.page, 'anna.f'); await registerAccount(friend.page, 'ben.k')
    if (format === 'fanote') await until(() => fs.existsSync(path.join(profiles[0].vault, 'Fach', 'Heft.fanote')), 'the note is converted', 60_000)
    await owner.open('Heft', 'Fach'); await owner.pen(true)
    await owner.draw(520, 330, 1)
    await everywhere('the owner wrote, the version before is kept', COUNT + 1, [owner])
    // The page gets taller: strokes of the old version are fractions of another page.
    await owner.type(`\n${Array.from({ length: 40 }, (_, line) => `Zeile ${line + 1}`).join('\n')}`)
    await until(async () => !await hasOldText(owner), 'the lines are in the file', 2500).catch(() => undefined)
    await owner.pen(true)
    if (part === 'nobody') {
      // The dialog of another note lists the notes with a backup.
      await owner.page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
      await owner.page.locator('[role=menuitem]', { hasText: 'Versionsverlauf' }).click()
      await owner.page.locator('.backup-browser button', { hasText: 'Jetzt sichern' }).click(); await sleep(1500)
      await owner.page.keyboard.press('Escape'); await sleep(500)
    }
    const mayEdit = part !== 'read' && part !== 'offer'
    const friendOpens = async () => { await openShared(friend); if (mayEdit) await friend.pen(true) }
    await shareWith(owner, 'ben.k', mayEdit)
    if (part === 'offer') {
      ok('not accepted yet: the older version is restored', !await restoreOldest())
      await acceptShare(friend); await friendOpens(); await owner.pen(true)
      await everywhere('accepted afterwards: both have that version', COUNT, [owner, friend])
      await texts('with its text', true, [owner, friend])
      return
    }
    await acceptShare(friend)
    await friendOpens(); await owner.pen(true)
    await (mayEdit ? friend : owner).draw(520, 600, 3)
    await everywhere('open together', COUNT + 4, [owner, friend])

    if (part === 'offline' || part === 'cold') {
      await friend.open('Privat')
      if (part === 'cold') { await owner.end(); front.setOnline(false); await owner.start(); await sleep(3000) }
      else { await owner.open('Andere'); await sleep(4000); front.setOnline(false) }
      await owner.open('Heft', 'Fach'); await sleep(part === 'cold' ? 5000 : 45_000)
      const said = await restoreOldest()
      ok('restoring an older version is refused, and the dialog says why', REFUSED.test(said), said)
      front.setOnline(true); await sleep(35_000)
      await friendOpens(); await sleep(5000); await owner.pen(true)
      await everywhere('connected again, nothing changed', COUNT + 4, [owner, friend])
      await texts('the text is the one from before', false, [owner, friend])
      return
    }

    if (part === 'busy') {
      // Whatever is written meanwhile is on the page afterwards or in the version that was kept: strokes first, then text.
      const { page } = owner
      const shown = () => page.evaluate(async () => {
        const list = await window.fanotes.listNoteHistory('Fach/Heft.famd').catch(() => window.fanotes.listNoteHistory('Fach/Heft.md'))
        return list.map((entry) => entry.id)
      })
      const read = (id) => page.evaluate(async (at) => { const entry = await window.fanotes.readNoteHistory('Fach/Heft.famd', at).catch(() => window.fanotes.readNoteHistory('Fach/Heft.md', at)); return entry.companion || entry.content }, id)
      const before = new Set(await shown())
      let writing = true
      let drawn = 0
      const draws = (async () => { while (writing) { await friend.draw(300 + (drawn % 8) * 50, 420 + Math.floor(drawn / 8) * 24, 1); drawn += 1 } })()
      const said = await restoreOldest()
      await sleep(1500); writing = false; await draws
      ok('restored while the other person draws', !said, said)
      await until(async () => { const [a, b, c, d] = (await counts([owner, friend])).split(' '); return a === b && b === c && c === d }, 'both have the same', 25_000).catch(() => undefined)
      const now = (await counts([owner, friend])).split(' ').map(Number)
      ok('both have the same strokes', now.every((count) => count === now[0]), now.join(' '))
      const kept = await Promise.all((await shown()).filter((id) => !before.has(id)).map(read))
      const most = Math.max(0, ...kept.map((text) => parseFamd(text).payload?.ink?.strokes?.length ?? 0))
      ok('every stroke drawn meanwhile is on the page or in the version that was kept', now[0] - COUNT + most - (COUNT + 4) >= drawn, `${drawn} drawn, ${now[0] - COUNT} on the page, ${most - COUNT - 4} kept`)

      writing = true
      let typed = 0
      await friend.type('\n')
      const types = (async () => { while (writing) { typed += 1; await friend.page.keyboard.type(`wort${typed}x `, { delay: 15 }) } })()
      const again = await restoreOldest()
      await sleep(1500); writing = false; await types
      ok('restored while the other person types', !again, again)
      const inFiles = () => Promise.all([owner, friend].map(async (device) => stripFamdPayload((await device.file()).text ?? '')))
      // An archive is packed 10 s after the last change of its note.
      const last = `wort${typed}x`
      await until(async () => { const [left, right] = await inFiles(); return left === right && left.includes(last) }, 'both files have the same text', 40_000).catch(() => undefined)
      const bodies = await inFiles()
      ok('both have the same text, up to the last word', bodies[0] === bodies[1] && bodies[0].includes(last), `${bodies[0].length} and ${bodies[1].length} characters`)
      const texts = [...bodies, ...(await Promise.all((await shown()).map(read))), ...(await page.evaluate(() => window.fanotes.readNoteBackups('Fach/Heft.famd').catch(() => window.fanotes.readNoteBackups('Fach/Heft.md')))).map((entry) => entry.content)]
      const lost = Array.from({ length: typed }, (_, index) => `wort${index + 1}x`).filter((word) => !texts.some((text) => text.includes(word)))
      ok('every word typed meanwhile is in the note or in what was kept', !lost.length, `${typed} typed, lost: ${lost.slice(0, 6).join(' ') || 'none'}`)
      return
    }

    if (part === 'nobody') { await friend.open('Privat'); await owner.open('Andere'); await sleep(6000) }
    // The oldest version the other person has is the note as it came: the owner's strokes and the text without this line.
    const by = part === 'friend' ? friend : owner
    const count = part === 'friend' ? COUNT + 1 : COUNT
    const wrote = async (device) => /Vom Freund/u.test(stripFamdPayload((await device.file()).text ?? ''))
    if (part === 'friend') {
      await friend.type('\nVom Freund')
      await until(async () => await wrote(owner) && await wrote(friend), 'the line of the friend on both sides', 40_000)
      await friend.pen(true)
    }
    const said = await restoreOldest(by)
    ok('the older version is restored', !said, said)
    /** Whether both have the text of the version, or the one from before. */
    const textIs = async (name, version) => {
      if (part !== 'friend') { await texts(name, version, [owner, friend]); return }
      const now = () => Promise.all([owner, friend].map(wrote))
      await until(async () => (await now()).every((is) => is !== version), name, 40_000).catch(() => undefined)
      const is = await now()
      ok(name, is.every((line) => line !== version) && !await hasOldText(owner) && !await hasOldText(friend), `the line of the friend: ${is.join(' ')}`)
    }
    if (part === 'nobody') await friendOpens()
    await owner.pen(true)
    await everywhere('both have exactly its strokes', count, [owner, friend])
    await textIs('and its text', true)
    if (part !== 'nobody') {
      await by.pen(true)
      await by.page.keyboard.press('Control+z')
      await everywhere('one step back: the strokes from before are there again', COUNT + 4, [owner, friend])
      await by.page.keyboard.press('Control+y')
      await everywhere('and forward', count, [owner, friend])
      await by.pen(false); await by.page.locator('.cm-content').first().focus()
      await by.page.keyboard.press('Control+z')
      await textIs('with the keyboard, one step back: the text from before is there again', false)
      await by.page.keyboard.press('Control+y')
      await textIs('and forward, the text too', true)
      await everywhere('the strokes stayed', count, [owner, friend])
      await by.pen(true)
    }
    await (mayEdit ? friend : owner).draw(520, 330, 1)
    await everywhere('writing goes on', count + 1, [owner, friend])
    await friend.open('Privat'); await owner.open('Andere'); await sleep(4000)
    await owner.open('Heft', 'Fach'); await friendOpens(); await sleep(5000); await owner.pen(true)
    await everywhere('opened again by both, still the same', count + 1, [owner, friend])
    await textIs('also the text', true)
  } catch (error) {
    ok('ran to its end', false, String(error?.message ?? error).split('\n')[0])
    await owner.shoot(`${format}-${part}-owner-error.png`); await friend.shoot(`${format}-${part}-friend-error.png`)
  } finally {
    await owner.kill().catch(() => undefined); await friend.kill().catch(() => undefined)
    await site.stop()
    for (const profile of profiles) profile.dispose()
    fs.rmSync(base, { recursive: true, force: true })
  }
}

// Each takes about two minutes. CI has the live restore in both formats and both rights, and one start without a connection.
const wanted = process.env.FORMAT || process.env.PART ? [[process.env.FORMAT || 'famd', process.env.PART || 'read']] : [['famd', 'read'], ['fanote', 'edit'], ['famd', 'cold']]
for (const [format, part] of wanted) await run(format, part)
console.log(failed() ? `version restore live: ${failed()} failed` : 'version restore live ok')
process.exit(failed() ? 1 : 0)
