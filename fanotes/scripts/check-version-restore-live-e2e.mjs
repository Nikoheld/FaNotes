// An older version is not restored while the note is shared: its handwriting would go to a new board behind the live
// document, which brings back what was drawn since and can add strokes a second time. The dialog says why, and nothing changes on
// either side, whether the note is open with the other person or with nobody; restored without a connection it would be gone again as
// soon as the note is joined. Once the share is over the version can be restored.
// Real desktop app, two people, both note formats.
// Run: npx vite build && node scripts/check-version-restore-live-e2e.mjs (needs Xvfb; FORMAT=famd|fanote
// with PART=together|nobody|offline for one of six, SHOTS=<folder> for pictures)
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { createProfile, createReporter, sleep, startSite, startSyncFront, until } from './lib/desktop-flow.mjs'
import { Device, acceptShare, shareToEdit } from './lib/share-device.mjs'
import { registerAccount } from './lib/user-share-steps.mjs'

const { emptyFamdPayload, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1500, previewIdleMs: 600_000 })
if (process.env.SHOTS) fs.mkdirSync(process.env.SHOTS, { recursive: true })
const AT = '2026-12-01T10:00:00.000Z'
const PAGE = 1273
const COUNT = 20
const REFUSED = /ist geteilt\. Beende zuerst die Freigabe/u
const stroke = (index) => ({ color: '#111827', baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 12 + index }, (_, k) => ({ x: (90 + (index % 4) * 90 + k * 3) / 900, y: (420 + Math.floor(index / 4) * 50 + Math.sin(k / (2 + index % 5)) * 9) / PAGE, t: index * 900 + k * 9, pressure: 0.5 })) })

/** `part`: 'together' while both have the note open, 'nobody' while it is shared and both are in another one,
 * 'offline' the owner has it open without a connection, until the app no longer tries to join, and is back afterwards. */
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
    await until(async () => await counts(devices) === wanted, name, 25_000).catch(() => undefined)
    const now = await counts(devices)
    ok(name, now === wanted, `board and file ${now}, wanted ${want}`)
  }
  /** Restores the oldest version of the note, from the dialog of whichever note is open; answers what the dialog says when it refuses. */
  const restoreOldest = async () => {
    const { page } = owner
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem]', { hasText: 'Versionsverlauf' }).click()
    const row = page.locator('.backup-browser .bb-pane--notes .bb-note', { hasText: 'Heft' }).first()
    await row.waitFor({ timeout: 20_000 }); await row.click()
    await page.waitForSelector('.backup-browser .bb-entry', { timeout: 15_000 })
    await sleep(800)
    await page.locator('.backup-browser .bb-chips button', { hasText: /Version|Automatisch/u }).first().click().catch(() => undefined)
    await page.locator('.backup-browser .bb-entry').last().click(); await sleep(1200)
    await page.locator('.backup-browser .bb-footer button', { hasText: 'Wiederherstellen…' }).click()
    await page.locator('.backup-browser .bb-footer button', { hasText: 'Ja, wiederherstellen' }).click()
    await sleep(6000)
    const said = await page.locator('.backup-browser .bb-notice').first().innerText({ timeout: 1000 }).catch(() => '')
    if (process.env.SHOTS) await owner.shoot(`${format}-${part}-restore-${said ? 'refused' : 'done'}.png`)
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
    await owner.type(`\n${Array.from({ length: 40 }, (_, line) => `Zeile ${line + 1}`).join('\n')}`); await sleep(2500)
    await owner.pen(true)
    if (part !== 'together') {
      // The dialog of another note lists the notes with a backup.
      await owner.page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
      await owner.page.locator('[role=menuitem]', { hasText: 'Versionsverlauf' }).click()
      await owner.page.locator('.backup-browser button', { hasText: 'Jetzt sichern' }).click(); await sleep(1500)
      await owner.page.keyboard.press('Escape'); await sleep(500)
    }
    await shareToEdit(owner, 'ben.k'); await acceptShare(friend); await sleep(4000)
    await friend.page.locator('.shared-with-me__item').first().click(); await sleep(4000)
    await friend.pen(true); await owner.pen(true)
    await friend.draw(520, 600, 3)
    await everywhere('open together', COUNT + 4, [owner, friend])
    if (part === 'together') {
      const said = await restoreOldest()
      ok('restoring an older version is refused, and the dialog says why', REFUSED.test(said), said)
      await owner.pen(true)
      await everywhere('nothing changed on either side', COUNT + 4, [owner, friend])
      ok('the text is the one from before', /Zeile 40/u.test((await friend.file()).text ?? '') && /Zeile 40/u.test((await owner.file()).text ?? ''))
    } else {
      await friend.open('Privat'); await owner.open('Andere'); await sleep(6000)
      if (part === 'offline') { front.setOnline(false); await owner.open('Heft', 'Fach'); await sleep(45_000) }
      const said = await restoreOldest()
      ok('restoring an older version is refused, and the dialog says why', REFUSED.test(said), said)
      if (part === 'offline') { front.setOnline(true); await sleep(10_000) }
      await owner.open('Heft', 'Fach')
      await friend.page.locator('.shared-with-me__item').first().click(); await sleep(4000)
      await friend.pen(true); await owner.pen(true)
      await everywhere('opened again by both, nothing changed', COUNT + 4, [owner, friend])
      ok('the text is the one from before', /Zeile 40/u.test((await friend.file()).text ?? '') && /Zeile 40/u.test((await owner.file()).text ?? ''))
    }

    const { page } = owner
    await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Heft' }).first().click({ button: 'right' })
    await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
    await page.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
    await page.locator('.share-user-list button', { hasText: 'Widerrufen' }).first().click()
    await sleep(3000); await page.keyboard.press('Escape'); await sleep(3000)
    ok('the share is over: the older version is restored', !await restoreOldest())
    await owner.pen(true)
    await everywhere('with its handwriting', COUNT, [owner])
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

// Each takes about two minutes: CI has both formats together and one without a connection.
const wanted = process.env.FORMAT || process.env.PART ? [[process.env.FORMAT || 'famd', process.env.PART || 'together']] : [['famd', 'together'], ['fanote', 'together'], ['famd', 'offline']]
for (const [format, part] of wanted) await run(format, part)
console.log(failed() ? `version restore live: ${failed()} failed` : 'version restore live ok')
process.exit(failed() ? 1 : 0)
