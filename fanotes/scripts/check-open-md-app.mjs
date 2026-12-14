// Markdown files from the file manager in the real app (Electron under Xvfb, temp profile, synthetic vault). The owner's
// gestures: `fanotes file.md` as the first start and as a second instance (one file and three, relative paths, a link),
// a file of the vault and one of a linked folder (they open as the normal note, same tab), editing in place (bytes on
// disk compared), a change by another program (reload / conflict), a deleted file, a binary file, and the pen asking
// before FaNotes' own format is put anywhere. The file is somebody else's: nothing may appear beside it or in the vault.
// Needs `npx vite build` first. Screenshots (set FANOTES_QA_DIR) for the QA folder.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const { connect, createProfile, createReporter, electronBinary, launch, quit, root, sleep, stop, until } = await import('./lib/desktop-flow.mjs')

const { ok, failed } = createReporter()
const profile = createProfile('fanotes-open-md-')
const qa = process.env.FANOTES_QA_DIR || ''
if (qa) fs.mkdirSync(qa, { recursive: true })

const outside = path.join(profile.temporary, 'Projekt mit Leerzeichen & Ümläute ☕')
const linked = path.join(profile.temporary, 'Verknüpfter Ordner')
fs.mkdirSync(path.join(outside, 'docs'), { recursive: true })
fs.mkdirSync(linked, { recursive: true })
const fixed = new Date('2026-01-02T03:04:05.000Z')
const put = (file, data, mode = 0o644) => { fs.writeFileSync(file, data); fs.chmodSync(file, mode); fs.utimesSync(file, fixed, fixed); return file }
const readme = put(path.join(outside, 'README #1 ü.md'), '---\r\ntitle: Projekt\r\n---\r\n# Projekt\r\n\r\nErste Zeile\r\nLetzte Zeile ohne Zeilenende', 0o640)
const other = put(path.join(outside, 'andere.markdown'), '# Andere\n\nText\n')
const upper = put(path.join(outside, 'GROSS.MD'), '# Gross\n')
const nested = put(path.join(outside, 'docs', 'Tief.md'), '# Tief\n')
const binary = put(path.join(outside, 'kaputt.md'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1, 2, 3]))
const link = path.join(outside, 'Verweis.md')
fs.symlinkSync(readme, link)
const vaultNote = path.join(profile.vault, 'Im Tresor.md')
put(vaultNote, '# Im Tresor\n\nNormale Notiz\n')
put(path.join(linked, 'Verknüpft.md'), '# Verknüpft\n\nText im verknüpften Ordner\n')
fs.writeFileSync(path.join(profile.userData, 'folder-locations.json'), JSON.stringify({ version: 1, vaults: { [path.resolve(profile.vault)]: { Verknuepft: [linked] } } }))

const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort()
const vaultFiles = () => snapshot(profile.vault).filter((name) => !name.startsWith('.fanotes'))
const outsideBefore = snapshot(outside)
const vaultBefore = vaultFiles()
const bytesOf = (file) => fs.readFileSync(file)

const secondInstance = (args, cwd) => spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electronBinary, '-r', path.join(root, 'scripts', 'electron-test-stub.cjs'), root, '--no-sandbox', ...args], {
  cwd,
  env: { ...process.env, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime, FANOTES_TEST_DIALOGS: profile.dialogs, FANOTES_TEST_EXTERNAL: profile.external },
  timeout: 60_000,
  encoding: 'utf8',
})
const tabs = (page) => page.evaluate(() => [...document.querySelectorAll('.note-tab')].map((tab) => ({
  title: tab.querySelector('.note-tab-main span')?.textContent ?? '', active: tab.classList.contains('active'), outside: tab.classList.contains('is-outside'), tooltip: tab.getAttribute('title') ?? '',
})))
const editorText = (page) => page.evaluate(() => document.querySelector('.cm-content')?.innerText ?? '')
const shot = async (page, name) => { if (qa) await page.screenshot({ path: path.join(qa, `${name}.png`) }) }

let app = null
let browser = null
try {
  // 1. First start with a file argument.
  app = launch(profile, [readme])
  let page
  ;({ browser, page } = await connect(app))
  await until(async () => (await tabs(page)).some((tab) => tab.title.startsWith('README')), 'the README tab opens at the first start', 40_000)
  await until(async () => (await editorText(page)).includes('Letzte Zeile'), 'its text shows', 20_000)
  let list = await tabs(page)
  ok('first start: the file opens in its own tab, in front, marked as outside', list.length === 1 && list[0].active && list[0].outside && list[0].tooltip === readme, JSON.stringify(list))
  ok('the vault tree does not list it, and nothing was copied into the vault', vaultFiles().join('|') === vaultBefore.join('|') && !(await page.locator('.file-tree__row', { hasText: 'README' }).count()), vaultFiles().join(','))
  await sleep(4_000)
  ok('opening changed nothing: same bytes, same mtime, nothing beside the file', bytesOf(readme).toString('latin1').startsWith('---\r\ntitle: Projekt') && fs.statSync(readme).mtimeMs === fixed.getTime() && snapshot(outside).join('|') === outsideBefore.join('|'), `${fs.statSync(readme).mtime.toISOString()} ${snapshot(outside)}`)
  await shot(page, 'open-md-tab-light')

  // 2. Edit in place.
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' und mehr')
  await until(() => bytesOf(readme).toString('utf8').endsWith('ohne Zeilenende und mehr'), 'the edit reaches the file', 15_000)
  const edited = bytesOf(readme).toString('utf8')
  ok('saving wrote exactly the edit: CRLF, front matter and the missing final newline stay', edited === '---\r\ntitle: Projekt\r\n---\r\n# Projekt\r\n\r\nErste Zeile\r\nLetzte Zeile ohne Zeilenende und mehr', JSON.stringify(edited))
  ok('permissions and the link survive, nothing new beside the file or in the vault', (fs.statSync(readme).mode & 0o777) === 0o640 && fs.lstatSync(link).isSymbolicLink() && snapshot(outside).join('|') === outsideBefore.join('|') && vaultFiles().join('|') === vaultBefore.join('|'), snapshot(outside).join(','))

  // 3. Second instance: one file (relative to its folder), then three.
  let run = secondInstance(['andere.markdown'], outside)
  await until(async () => (await tabs(page)).some((tab) => tab.title === 'andere'), 'a second instance opens a file', 30_000)
  list = await tabs(page)
  ok('second instance with one relative file: new tab in front, the window is the same process', list.length === 2 && list.find((tab) => tab.active)?.title === 'andere' && run.status === 0, JSON.stringify(list))
  run = secondInstance([upper, 'docs/Tief.md', '--no-sandbox', link], outside)
  await until(async () => (await tabs(page)).length >= 4, 'three more files', 30_000)
  list = await tabs(page)
  ok('second instance with three files (upper case extension, a subfolder, a symbolic link to an open file): two new tabs, the link reuses its target\'s tab', list.length === 4 && list.every((tab) => tab.outside), JSON.stringify(list.map((tab) => tab.title)))

  // 4. A vault file and a linked folder file open as the normal note, once.
  secondInstance([vaultNote], outside)
  await until(async () => (await tabs(page)).some((tab) => tab.title === 'Im Tresor'), 'the vault note opens', 30_000)
  secondInstance([vaultNote], outside)
  secondInstance([path.join(linked, 'Verknüpft.md')], outside)
  await until(async () => (await tabs(page)).some((tab) => tab.title === 'Verknüpft'), 'the linked folder note opens', 30_000)
  await sleep(1_500)
  list = await tabs(page)
  ok('a vault file and a linked folder file are normal notes (not marked outside), the vault file opened twice stays one tab', list.filter((tab) => tab.title === 'Im Tresor').length === 1 && !list.find((tab) => tab.title === 'Im Tresor').outside && !list.find((tab) => tab.title === 'Verknüpft').outside, JSON.stringify(list))

  // 5. Another program edits the open file (no unsaved text): the tab follows.
  await page.locator('.note-tab-main', { hasText: 'GROSS' }).click()
  fs.writeFileSync(upper, '# Gross\n\nVon außen geändert\n')
  await until(async () => (await editorText(page)).includes('Von außen geändert'), 'the tab reloads an outside change', 15_000)
  ok('an outside change without own edits is reloaded', true)
  ok('and not written back', bytesOf(upper).toString('utf8') === '# Gross\n\nVon außen geändert\n')

  // 6. An outside change while the tab holds typed text: a choice, never an overwrite.
  await page.locator('.note-tab-main', { hasText: 'andere' }).click()
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  fs.writeFileSync(other, '# Andere\n\nGeändert von einem anderen Programm\n')
  await page.keyboard.type('Mein Text')
  await page.locator('.external-banner.is-conflict').waitFor({ timeout: 15_000 })
  ok('typed text and an outside edit: the banner asks, the file keeps the other program\'s text', bytesOf(other).toString('utf8') === '# Andere\n\nGeändert von einem anderen Programm\n')
  await shot(page, 'open-md-conflict-light')
  await page.locator('.external-banner button', { hasText: 'Meine Fassung behalten' }).click()
  await until(() => bytesOf(other).toString('utf8').includes('Mein Text'), 'my version is written after the explicit choice', 15_000)
  const recovery = fs.existsSync(path.join(profile.userData, 'external-recovery')) ? fs.readdirSync(path.join(profile.userData, 'external-recovery')) : []
  ok('the other version is kept in the FaNotes data folder, not beside the file or in the vault', recovery.length === 1 && fs.readFileSync(path.join(profile.userData, 'external-recovery', recovery[0]), 'utf8').includes('anderen Programm') && !snapshot(outside).some((name) => /Konflikt/u.test(name)) && !vaultFiles().some((name) => /Konflikt/u.test(name)), recovery.join(','))

  // 7. Deleted file: the text stays, nothing is recreated until the person says so.
  fs.rmSync(upper)
  await page.locator('.note-tab-main', { hasText: 'GROSS' }).click()
  await page.locator('.external-banner.is-deleted').waitFor({ timeout: 15_000 })
  await sleep(2_500)
  ok('a deleted file stays deleted, the tab keeps the text and says so', !fs.existsSync(upper) && (await editorText(page)).includes('Gross'))
  await page.locator('.external-banner button', { hasText: 'Wiederherstellen' }).click()
  await until(() => fs.existsSync(upper), 'restore writes the file again', 10_000)
  ok('"Wiederherstellen" writes the file again where it was', bytesOf(upper).toString('utf8').includes('Gross'))

  // 8. A binary file called .md: a message, no tab, no freeze.
  const tabsBefore = (await tabs(page)).length
  secondInstance([binary], outside)
  await page.locator('.toast', { hasText: 'Binärdaten' }).waitFor({ timeout: 20_000 })
  ok('a binary file gives a clear message and no tab', (await tabs(page)).length === tabsBefore && bytesOf(binary)[0] === 0x89)

  // 9. The pen asks before FaNotes' format is used; "no" changes nothing, "yes" makes a vault note and leaves the file alone.
  await page.locator('.note-tab-main', { hasText: 'README' }).click()
  const beforePen = bytesOf(readme)
  await page.locator('button[aria-label="Stift"]').click()
  await page.locator('.confirm-dialog, [role="alertdialog"], [role="dialog"]').filter({ hasText: 'Handschrift braucht' }).first().waitFor({ timeout: 10_000 })
  await shot(page, 'open-md-pen-ask-light')
  await page.keyboard.press('Escape')
  await sleep(500)
  ok('declining the pen leaves file, vault and tab as they are', bytesOf(readme).equals(beforePen) && vaultFiles().join('|') === vaultBefore.join('|'), vaultFiles().join(','))
  await page.locator('button[aria-label="Stift"]').click()
  await page.locator('[role="dialog"], [role="alertdialog"], .confirm-dialog').filter({ hasText: 'Handschrift braucht' }).first().locator('button', { hasText: 'In FaNotes übernehmen' }).click()
  await until(() => vaultFiles().some((name) => /^README/u.test(name)), 'the vault note is made', 15_000)
  ok('accepting makes a vault note and leaves the original byte for byte', bytesOf(readme).equals(beforePen) && vaultFiles().some((name) => name.startsWith('README')) && snapshot(outside).join('|') === outsideBefore.join('|'), vaultFiles().join(','))
  await quit(app, page)
  await stop(app, browser)
  app = null
} catch (error) {
  ok('check ran', false, error?.stack || error)
} finally {
  if (app) await stop(app, browser).catch(() => {})
  profile.dispose()
}
assert.equal(failed(), 0, `${failed()} check(s) failed`)
console.log('check-open-md-app: ok')
