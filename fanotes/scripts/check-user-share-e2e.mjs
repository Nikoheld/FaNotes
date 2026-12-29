// End to end: sharing a note with another FaNotes user, in the real desktop app (Electron under Xvfb, two temp
// profiles, synthetic vaults) against fanotes-site run locally with temp data.
//   owner: a converted .fanote note (and a PDF note, a handwriting page) is shared with a username; the other side
//   accepts, edits, the owner sees it; declining/removing works. Also the link-share route for the same notes.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && node scripts/check-user-share-e2e.mjs
// FANOTES_USERSHARE_SHOTS=<dir> writes screenshots. FANOTES_USERSHARE_FLAG=0 keeps the owner's notes legacy.
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'
import { vaultFiles } from './lib/vault-files.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const shots = process.env.FANOTES_USERSHARE_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const flag = process.env.FANOTES_USERSHARE_FLAG !== '0'
const base = tempFolder('user-share-e2e-')
const PASSWORD = 'correct horse battery staple'
const site = await startSite(base)
const owner = createProfile('us-owner-', { experimentalFanoteFormat: flag })
const friend = createProfile('us-friend-', { experimentalFanoteFormat: false })
fs.mkdirSync(path.join(owner.vault, 'Mathe'), { recursive: true })
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Vektoren.md'), '# Vektoren\n\nSkalarprodukt\n')
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Skizze.famd'), '# Skizze\n\nParabel\n')
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Blatt.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
fs.writeFileSync(path.join(owner.vault, 'Plain.md'), '# Plain\n\nnur Text\n')
if (flag) owner.answerDialogs({ message: [0] })
const apps = []
const shoot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }).catch(() => undefined) }
const toasts = (page) => page.locator('.toast, [role="status"], [role="alert"]').allInnerTexts().catch(() => [])
const registerAccount = async (page, name) => {
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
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
const snap = (label) => { const list = (dir) => { try { return fs.readdirSync(dir) } catch { return null } }; console.log('SNAP', label, 'owner', JSON.stringify(list(path.join(owner.vault, 'Mathe'))), 'friend', JSON.stringify(list(path.join(friend.vault, 'Mit mir geteilt', 'anna.f', 'Vektoren')))) }
const rowFor = (page, name) => page.locator('.file-tree__row', { hasText: name }).first()
const contextOn = async (page, name) => {
  const row = rowFor(page, name)
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
}
const shareDialogState = async (page) => (await page.locator('.share-user-dialog').innerText().catch(() => '')).replace(/\s+/gu, ' ')

try {
  const frontO = await startSyncFront(site, base)
  const frontF = await startSyncFront(site, base)
  const appO = launch(owner, frontO.args)
  apps.push(appO)
  const connectedO = await connect(appO)
  const pageO = connectedO.page
  await dismissNotices(pageO)
  await registerAccount(pageO, 'anna.f')
  const appF = launch(friend, frontF.args)
  apps.push(appF)
  const connectedF = await connect(appF)
  const pageF = connectedF.page
  await dismissNotices(pageF)
  await registerAccount(pageF, 'ben.k')
  const onDisk = (name) => fs.readdirSync(path.join(owner.vault, 'Mathe')).includes(name)
  if (flag) ok('owner: the notes were converted to .fanote', await until(async () => onDisk('Vektoren.fanote') && !onDisk('Vektoren.md'), 'converted', 60_000).then(() => true, () => false), fs.readdirSync(path.join(owner.vault, 'Mathe')).join(','))
  // `Plain` is the last one, and the share takes the file that the list knows when its dialog opens. So it is shared once it is
  // converted and the list knows that: only the menu of an archive has the export.
  const inVault = (name) => fs.readdirSync(owner.vault).includes(name)
  const listed = async () => {
    await rowFor(pageO, 'Plain').click({ button: 'right' })
    const known = await pageO.locator('.file-tree__context-menu [role="menuitem"]', { hasText: 'Im alten Format exportieren' }).isVisible()
    await pageO.keyboard.press('Escape')
    await pageO.locator('.file-tree__context-menu').waitFor({ state: 'detached', timeout: 5000 })
    return known
  }
  if (flag) ok('owner: Plain too, and the file list knows it', await until(async () => inVault('Plain.fanote') && !inVault('Plain.md') && await listed(), 'Plain converted', 60_000).then(() => true, () => false), fs.readdirSync(owner.vault).join(','))

  const target = process.env.FANOTES_USERSHARE_NOTE || 'Vektoren'
  const folder = target === 'Plain' ? null : 'Mathe'
  if (folder) await pageO.locator('.file-tree__row[data-kind="folder"]', { hasText: folder }).first().click().catch(() => undefined)
  const linkMode = process.env.FANOTES_USERSHARE_LINK || ''
  if (linkMode) {
    // ---- route 2: public link (Kopie / Live), for each note in FANOTES_USERSHARE_NOTE (comma separated) ----
    for (const name of (process.env.FANOTES_USERSHARE_NOTE || 'Vektoren').split(',')) {
      for (const mode of linkMode.split(',')) {
        if (name !== 'Plain' && !(await rowFor(pageO, name).isVisible().catch(() => false))) await pageO.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Mathe' }).first().click().catch(() => undefined)
        await contextOn(pageO, name)
        await pageO.locator('.file-tree__share-choice', { hasText: new RegExp(`^\\s*${mode}`, 'u') }).first().click()
        await sleep(5000)
        const texts = await toasts(pageO)
        const dialog = await pageO.locator('[role="dialog"]').allInnerTexts().catch(() => [])
        console.log('LINK', name, mode, 'toasts:', JSON.stringify(texts).slice(0, 300), 'dialog:', JSON.stringify(dialog).slice(0, 200))
        ok(`link share ${mode} of ${name}`, /Die Freigabe wurde erstellt/u.test(JSON.stringify(dialog)) && !/nicht gefunden/u.test(JSON.stringify(texts) + JSON.stringify(dialog)))
        await pageO.keyboard.press('Escape')
        await sleep(500)
      }
    }
    throw new Error('link route done')
  }
  const foundFriend = () => pageO.locator('.share-user-dialog .share-user-status', { hasText: 'Gefunden: ben.k' }).waitFor({ timeout: 30_000 })
  /** The share is at the server once the app says so; how long that takes depends on the machine. */
  const shared = () => until(async () => (await toasts(pageO)).some((text) => /wurde mit ben\.k geteilt/u.test(text)), 'shared', 60_000)
    .catch(async (error) => { throw new Error(`${error.message}; dialog: ${(await shareDialogState(pageO)).slice(0, 300)}; toasts: ${JSON.stringify(await toasts(pageO)).slice(0, 300)}`) })
  // ---- decline first (an unknown sender needs approval): the friend declines, the owner sees it and removes the entry ----
  await contextOn(pageO, 'Plain')
  await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await pageO.locator('.share-user-dialog input[type=text]').fill('ben.k')
  await foundFriend()
  await pageO.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await shared()
  await pageO.keyboard.press('Escape')
  ok('friend sees the request', await until(async () => (await pageF.locator('.shared-with-me__request').count()) > 0, 'request 1', 90_000).then(() => true, () => false))
  await pageF.locator('.shared-with-me__request .secondary-button', { hasText: 'Ablehnen' }).first().click()
  ok('declined: no request left on the friend side', await until(async () => (await pageF.locator('.shared-with-me__request').count()) === 0, 'declined', 20_000).then(() => true, () => false))
  await contextOn(pageO, 'Plain')
  await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  ok('owner sees that it was declined', await until(async () => /abgelehnt/u.test(await shareDialogState(pageO)), 'declined shown', 90_000).then(() => true, () => false), (await shareDialogState(pageO)).slice(0, 300))
  await pageO.locator('.share-user-list button', { hasText: 'Entfernen' }).first().click().catch(() => undefined)
  await sleep(1500)
  ok('the declined entry is removed', !/abgelehnt/u.test(await shareDialogState(pageO)), (await shareDialogState(pageO)).slice(0, 200))
  await pageO.keyboard.press('Escape')

  // ---- the note is converted while the dialog is open: the same note is shared, without opening the dialog again ----
  if (flag) {
    // A file written a moment ago waits before it is converted; on a slow machine that can be over before the dialog is there.
    let name = ''
    for (let round = 1; round <= 4 && !name; round += 1) {
      const next = `Neu${round}`
      fs.writeFileSync(path.join(owner.vault, `${next}.md`), `# ${next}\n\nwird umgewandelt\n`)
      await contextOn(pageO, next)
      await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
      await pageO.locator('.share-user-dialog input[type=text]').waitFor()
      await sleep(500)
      if (inVault(`${next}.md`) && !inVault(`${next}.fanote`)) name = next
      else await pageO.keyboard.press('Escape')
    }
    ok('dialog open: the note is still an old file', Boolean(name), fs.readdirSync(owner.vault).join(','))
    ok('dialog open: it is converted meanwhile', await until(async () => inVault(`${name}.fanote`) && !inVault(`${name}.md`), 'converted behind the dialog', 90_000).then(() => true, () => false), fs.readdirSync(owner.vault).join(','))
    await pageO.locator('.share-user-dialog input[type=text]').fill('ben.k')
    await foundFriend()
    await pageO.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
    ok('dialog open: the first click shares it', await until(async () => /wartet auf Annahme/u.test(await shareDialogState(pageO)), 'shared from the open dialog', 60_000).then(() => true, () => false), (await shareDialogState(pageO)).slice(0, 300))
    await pageO.locator('.share-user-list button', { hasText: 'Widerrufen' }).first().click()
    await until(async () => !/wartet auf Annahme/u.test(await shareDialogState(pageO)), 'taken back', 20_000)
    await pageO.keyboard.press('Escape')
    await until(async () => (await pageF.locator('.shared-with-me__request').count()) === 0, 'no request left', 60_000)
  }

  // ---- the link form in the settings, with a note chosen: renamed meanwhile, then replaced by another one of its name ----
  const abs = (name) => path.join(owner.vault, name)
  for (const name of ['Erste', 'Zweite']) fs.writeFileSync(abs(`${name}.md`), `# ${name}\n\nzum Teilen\n`)
  await rowFor(pageO, 'Zweite').waitFor({ timeout: 15_000 })
  await pageO.keyboard.press('Control+,')
  await pageO.waitForSelector('.settings-nav', { timeout: 15_000 })
  await pageO.locator('.settings-nav nav button[aria-label="Teilen"]').first().click()
  const choice = pageO.locator('select[aria-label="Notiz oder Ordner"]')
  const publishLink = async (name, change) => {
    await choice.selectOption(`${name}.md`)
    await sleep(1_000)
    change()
    await pageO.locator('.settings-content button', { hasText: 'Link erstellen' }).click()
    const notice = pageO.locator('.settings-content .share-notice[role="status"]')
    await until(async () => (await notice.count()) > 0, `an answer for ${name}`, 30_000).catch(() => undefined)
    return `${await notice.innerText().catch(() => '')} | ${await choice.inputValue()} | ${await pageO.locator('input[aria-label="Freigabe-Link"]').count()}`
  }
  const replaced = await publishLink('Erste', () => { fs.renameSync(abs('Erste.md'), path.join(base, 'Erste.md')); fs.writeFileSync(abs('Erste.md'), '# Andere\n\ngeht niemanden etwas an\n') })
  ok('link form: another note has the name, no link is made and the note has to be chosen again', replaced === 'Die Notiz hat sich gerade geändert. Bitte erneut teilen. |  | 0', replaced)
  const renamed = await publishLink('Zweite', () => fs.renameSync(abs('Zweite.md'), abs('Zweite neu.md')))
  // (The list gets the new name a moment later.)
  const chosenNow = await until(async () => (await choice.inputValue()) === 'Zweite neu.md', 'the new name in the list', 15_000).then(() => true, () => false)
  ok('link form: a renamed note is shared under its new name', renamed.startsWith('Die Freigabe wurde erstellt. | ') && renamed.endsWith(' | 1') && chosenNow, `${renamed} ${await choice.inputValue()}`)
  await pageO.keyboard.press('Escape')
  await pageO.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 }).catch(() => undefined)

  // ---- route 1: with a user -------------------------------------------------------------------------------
  await contextOn(pageO, target)
  await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await pageO.locator('.share-user-dialog input[type=text]').fill(process.env.FANOTES_USERSHARE_TYPED || 'ben.k')
  await sleep(1500)
  console.log('dialog:', (await shareDialogState(pageO)).slice(0, 300))
  await shoot(pageO, 'dialog-found.png')
  if (process.env.FANOTES_USERSHARE_EDIT !== '0') await pageO.locator('.share-user-permission label', { hasText: 'Bearbeiten' }).click()
  await pageO.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await sleep(2500)
  const afterShare = await shareDialogState(pageO)
  console.log('after share:', afterShare.slice(0, 400))
  await shoot(pageO, 'after-share.png')
  ok('user share: no "nicht gefunden" error', !/nicht gefunden/u.test(afterShare), afterShare.slice(0, 300))
  ok('user share: the person is listed', /ben\.k/u.test(afterShare) && /wartet auf Annahme/u.test(afterShare), afterShare.slice(0, 300))
  await pageO.keyboard.press('Escape')
  // friend accepts
  await until(async () => (await pageF.locator('.shared-with-me__request').count()) > 0 || (await pageF.locator('.shared-with-me__head').count()) > 0, 'friend panel', 20_000).catch(() => undefined)
  if (await pageF.locator('.shared-with-me__head[aria-expanded="false"]').count()) await pageF.locator('.shared-with-me__head').click()
  ok('friend sees the request', await until(async () => (await pageF.locator('.shared-with-me__request').count()) > 0, 'request', 90_000).then(() => true, () => false))
  await shoot(pageF, 'friend-request.png')
  await pageF.locator('.shared-with-me__request .primary-button').first().click()
  await sleep(4000)
  await shoot(pageF, 'friend-accepted.png')
  const received = vaultFiles(friend.vault)
  console.log('friend files:', received.join(', '))
  ok('friend received the note files', received.some((file) => /Mit mir geteilt/u.test(file) && /\.(md|famd|pdf|fanote)$/u.test(file)), received.join(', '))
  const editorText = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((line) => {
    const copy = line.cloneNode(true)
    for (const widget of copy.querySelectorAll('.cm-ySelectionInfo, .cm-ySelectionCaret, .cm-ySelectionCaretDot')) widget.remove()
    return copy.textContent.replace(/[\u200b-\u200d\u2060\ufeff]/gu, '')
  }).join('\n'))
  const locked = (page) => page.locator('.cm-content').first().getAttribute('contenteditable', { timeout: 1000 }).then((value) => value !== 'true', () => true)
  const type = async (page, text) => {
    // The editor is locked while the note is being joined; the step for typing meanwhile is its own (below).
    await until(async () => !(await locked(page)), 'the editor can be edited', 30_000)
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(text)
  }
  // ---- friend opens the shared note and sees the owner's text ----
  snap('before after-accept')
  await pageF.locator('.shared-with-me__item').first().click()
  snap('after-accept')
  ok('friend opens the shared note and sees the text', await until(async () => /Skalarprodukt/u.test(await editorText(pageF)), 'friend text', 30_000).then(() => true, () => false), (await editorText(pageF)).slice(0, 100))
  await shoot(pageF, 'friend-open.png')
  // ---- friend edits, the owner sees it ----
  snap('before after-friend-typed')
  await type(pageF, '\nvon Ben')
  await sleep(1000)
  snap('after-friend-typed')
  await rowFor(pageO, 'Vektoren').click()
  ok('owner sees the friend edit', await until(async () => /von Ben/u.test(await editorText(pageO)), 'owner sees edit', 90_000).then(() => true, () => false), (await editorText(pageO)).slice(0, 120))
  await shoot(pageO, 'owner-after-friend-edit.png')
  // ---- owner edits, the friend sees it ----
  snap('before after-owner-typed')
  await type(pageO, '\nvon Anna')
  snap('after-owner-typed')
  snap('owner edit visible?')
  ok('friend sees the owner edit', await until(async () => /von Anna/u.test(await editorText(pageF)), 'friend sees edit', 90_000).then(() => true, () => false), (await editorText(pageF)).slice(0, 120))
  await shoot(pageF, 'friend-after-owner-edit.png')
  // ---- the owner opens the note again and types at once, while it is still being joined ----
  // The files of both sides settle before and after the note is left: left right after an edit and joined again on a slow
  // connection, the share's file sync can make a conflict copy, with or without typing. That is not what this step is about.
  await sleep(10_000)
  await rowFor(pageO, 'Plain').click()
  await until(async () => /nur Text/u.test(await editorText(pageO)) && !(await locked(pageO)), 'another note is open', 30_000)
  await sleep(8000)
  frontO.setLiveDelay(3000)
  await rowFor(pageO, 'Vektoren').click()
  await until(async () => /Skalarprodukt/u.test(await editorText(pageO)) && await locked(pageO), 'locked during the join', 20_000, 50)
  await pageO.locator('.cm-content .cm-line', { hasText: 'Skalarprodukt' }).first().click()
  await pageO.keyboard.press('End')
  await pageO.keyboard.type(' sofort getippt')
  const stillLocked = await locked(pageO)
  const during = await pageO.locator('.live-people').innerText({ timeout: 1000 }).catch(() => '')
  ok('typed while the note was being joined (still locked, the page says so)', stillLocked && /Verbinden/u.test(during), `locked ${stillLocked} "${during}"`)
  await until(async () => !(await locked(pageO)), 'joined', 30_000).catch(() => undefined)
  frontO.setLiveDelay(0)
  ok('the text typed during the join is in the note, at the caret', await until(async () => /^Skalarprodukt sofort getippt$/mu.test(await editorText(pageO)), 'held typing', 10_000).then(() => true, () => false), (await editorText(pageO)).slice(0, 160))
  await pageO.keyboard.type(' und weiter')
  const whole = /^Skalarprodukt sofort getippt und weiter$/mu
  ok('typing goes on without another click', await until(async () => whole.test(await editorText(pageO)), 'typing goes on', 5_000).then(() => true, () => false), (await editorText(pageO)).slice(0, 160))
  ok('the friend gets it exactly once', await until(async () => whole.test(await editorText(pageF)), 'friend sees it', 60_000).then(() => true, () => false) && (await editorText(pageF)).split('sofort getippt').length === 2, (await editorText(pageF)).slice(0, 160))
  await sleep(8000)
  snap('8s later')
  ok('no conflict copy was made on either side', ![path.join(owner.vault, 'Mathe'), path.join(friend.vault, 'Mit mir geteilt', 'anna.f', 'Vektoren')].some((dir) => fs.readdirSync(dir).some((name) => /Konflikt/u.test(name))), fs.readdirSync(path.join(owner.vault, 'Mathe')).join(','))
  console.log('owner problems:', await pageO.evaluate(() => window.__fanotesShareProblems ?? null))
  // ---- finding a person: harmless variants find them, the rest says what to do ----
  await pageO.keyboard.press('Escape')
  await contextOn(pageO, 'Plain')
  await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  const typed = async (value) => { await pageO.locator('.share-user-dialog input[type=text]').fill(value); await sleep(1800); return (await pageO.locator('.share-user-status').innerText().catch(() => '')).replace(/\s+/gu, ' ') }
  for (const variant of ['@ben.k', '  Ben.K  ', 'BEN.K', 'https://fanotes.fasrv.ch/user/ben.k', 'ben. k', '＠ben.k']) {
    const status = await typed(variant)
    ok(`variant "${variant}" finds ben.k`, /Gefunden: ben\.k/u.test(status), status.slice(0, 100))
  }
  const emailStatus = await typed('ben.k@example.com')
  ok('an e-mail address gets a clear hint and no lookup', /E-Mail-Adresse/u.test(emailStatus) && !/Gefunden/u.test(emailStatus), emailStatus.slice(0, 160))
  const missingStatus = await typed('niemand.hier')
  ok('a missing name says what the other person has to do', /Konto & Sicherheit/u.test(missingStatus) && /Kein Konto/u.test(missingStatus), missingStatus.slice(0, 260))
  await shoot(pageO, 'lookup-missing.png')
  await pageO.keyboard.press('Escape')
  await contextOn(pageO, 'Vektoren')
  await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await pageO.locator('.share-user-list').waitFor({ timeout: 20_000 }).catch(async () => { console.log('no share list; dialog:', (await shareDialogState(pageO)).slice(0, 300)); await shoot(pageO, 'revoke-no-list.png')
    const { execFileSync } = await import('node:child_process')
    console.log('LISTING owner-root', JSON.stringify(fs.readdirSync(owner.vault)))
    for (const [who, dir] of [['owner', path.join(owner.vault, 'Mathe')], ['friend', path.join(friend.vault, 'Mit mir geteilt', 'anna.f', 'Vektoren')]]) {
      console.log('LISTING', who, JSON.stringify(fs.readdirSync(dir)))
      for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.fanote'))) {
        const text = (() => { try { return execFileSync('unzip', ['-p', path.join(dir, file), 'note.md'], { encoding: 'utf8' }) } catch { return '(unreadable)' } })()
        console.log('CONFLICT-DEBUG', who, file, JSON.stringify(text), fs.statSync(path.join(dir, file)).mtime.toISOString())
      }
    }
  })
  await pageO.locator('.share-user-list button', { hasText: 'Widerrufen' }).first().click()
  await sleep(2500)
  ok('owner revoked the first share', !/darf bearbeiten/u.test(await shareDialogState(pageO)), (await shareDialogState(pageO)).slice(0, 300))
  ok('friend loses the share', await until(async () => (await pageF.locator('.shared-with-me__item').count()) === 0, 'friend share gone', 90_000).then(() => true, () => false))
  await shoot(pageF, 'friend-after-revoke.png')
  if (shots) await shoot(pageF, 'friend-final.png')
  await quit(appF, pageF)
  await quit(appO, pageO)
} catch (error) {
  console.log('ERROR', error?.stack || error)
  ok('script ran to the end', false, String(error).slice(0, 300))
} finally {
  for (const app of apps) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  owner.dispose()
  friend.dispose()
  removeFolder(base)
}
process.exit(failed() ? 1 : 0)
