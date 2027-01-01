// QA desktop file handling (findings-d.md): D-11 window load retry, D-31 session-end flush, D-33 folder linking,
// D-35 saves keep the file mode (never write through a hard link), D-36 large .md saves off the main thread, D-37 hidden names, D-38 name bytes
// and the Windows path budget, D-39 8.3 short names. Node part first; the app part (Electron under Xvfb, temp
// profile, synthetic vault) covers D-35, D-37 and D-11. FANOTES_QA_FILES_NODE_ONLY=1 runs the node part only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const names = require(path.join(root, 'electron', 'entry-names.cjs'))
const locations = require(path.join(root, 'electron', 'folder-locations.cjs'))
const { composeMarkdownSave } = require(path.join(root, 'electron', 'markdown-save.cjs'))
const pool = require(path.join(root, 'electron', 'famdOpenPool.cjs'))
const famd = require(path.join(root, 'electron', 'famd.cjs'))
const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')

// ---- D-37 / D-38 / D-39 names -------------------------------------------------------------------------------
assert.throws(() => names.safeEntryName('.todo', 'x'), /Punkt/u, 'a leading dot is refused')
assert.throws(() => names.safeEntryName('.x', 'x'), /Punkt/u)
assert.equal(names.safeEntryName('.versteckt', 'x', { hidden: 'strip' }), 'versteckt', 'imported names lose the dots')
assert.equal(names.safeEntryName('...', 'Fallback', { hidden: 'strip' }), 'Fallback')
assert.equal(names.safeEntryName('Mathe v1.2', 'x'), 'Mathe v1.2')
assert.throws(() => names.safeEntryName('ä'.repeat(120), 'x'), /zu lang/u, 'bytes count, not UTF-16 units')
assert.throws(() => names.safeEntryName('😀'.repeat(60), 'x'), /zu lang/u)
assert.equal(names.safeEntryName('a'.repeat(180), 'x').length, 180)
assert.equal(names.isWindowsShortAlias('FANOTE~1'), true)
assert.equal(names.isWindowsShortAlias('Mathe'), false)
assert.equal(names.exceedsWindowsPathBudget(`C:\\${'a'.repeat(250)}.md`, 'win32'), true)
assert.equal(names.exceedsWindowsPathBudget(`C:\\Users\\u\\Notes\\${'a'.repeat(100)}.md`, 'win32'), false)
assert.equal(names.exceedsWindowsPathBudget(`/home/u/${'a'.repeat(400)}`, 'linux'), false)
assert.match(mainSource, /process\.platform === 'win32' && isWindowsShortAlias\(segments\[0\]\)/u, 'normalizeRelativePath refuses 8.3 aliases of the internal folder')
assert.match(mainSource, /exceedsWindowsPathBudget\(destination\)/u, 'rename checks the Windows path budget')
console.log('PASS names (D-37, D-38, D-39)')

// ---- D-33 folder links -------------------------------------------------------------------------------------
{
  const linux = { home: '/home/u', userData: '/home/u/.config/FaNotes', platform: 'linux' }
  for (const blocked of ['/', '/home/u', '/home/u/.ssh', '/home/u/.config/x', '/etc', '/usr/share/x', '/proc/1']) {
    assert.ok(locations.sensitiveLocationReason(blocked, linux), `${blocked} must be refused`)
  }
  for (const allowed of ['/home/u/Schule/Mathe', '/run/media/u/USB/Notizen', '/mnt/nas/Schule', '/srv/share/.team']) {
    assert.equal(locations.sensitiveLocationReason(allowed, linux), null, `${allowed} must be allowed`)
  }
  const win = { home: 'C:\\Users\\u', userData: 'C:\\Users\\u\\AppData\\Roaming\\FaNotes', platform: 'win32', env: { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' } }
  for (const blocked of ['C:\\', 'D:\\', 'c:\\windows\\system32', 'C:\\Users\\u', 'C:\\Users\\u\\AppData\\Local\\x', 'C:\\Program Files\\App']) {
    assert.ok(locations.sensitiveLocationReason(blocked, win), `${blocked} must be refused`)
  }
  for (const allowed of ['C:\\Users\\u\\Documents\\Schule', 'D:\\Schule', '\\\\nas\\share', '\\\\nas\\share\\Mathe']) {
    assert.equal(locations.sensitiveLocationReason(allowed, win), null, `${allowed} must be allowed`)
  }
  const handler = mainSource.slice(mainSource.indexOf('handle(IPC.setFolderLocations'), mainSource.indexOf('handle(IPC.renameEntry'))
  assert.match(handler, /sensitiveLocationReason\(real/u)
  assert.match(handler, /pickedFolderLocations\.has/u, 'typed paths need the native confirmation')
  assert.match(handler, /dialog\.showMessageBox/u)
  assert.match(mainSource, /pickedFolderLocations\.add\(path\.resolve\(result\.filePaths\[0\]\)\)/u)
  console.log('PASS folder links (D-33)')
}

// ---- D-36 markdown save composition -------------------------------------------------------------------------
{
  assert.equal(composeMarkdownSave(null, '# A\n\nB'), '# A\n\nB\n')
  assert.equal(composeMarkdownSave('# Alt\r\n', '# A\n\nB\n'), '# A\r\n\r\nB\r\n', 'CRLF notes stay CRLF')
  assert.equal(composeMarkdownSave('\uFEFF# Alt\n', '# A\n'), '\uFEFF# A\n', 'a BOM stays')
  const ink = { strokes: [{ points: [[1, 1, 0.5], [2, 2, 0.5]], color: '#000', width: 2 }] }
  const legacy = famd.serializeFamd('# Alt\n', { ink }, 'v1')
  const kept = composeMarkdownSave(legacy, '# Neu\n')
  assert.ok(famd.famdLooksStored(kept), 'embedded handwriting of a legacy note is kept')
  assert.equal(famd.stripFamdPayload(kept), '# Neu')
  // A save nobody typed (page statistics) leaves the file alone to the last byte, whatever its end looks like.
  for (const text of ['# A\n\nB', '# A\n\nB\n\n', '# A\n\nB  \n', '# A\r\n\r\nB\nC\r\n\r\n', '\uFEFF# A\n\n\n', '\n']) {
    const sent = famd.serializeFamd(text, { pageStats: { dwellMs: 4_000, strokeCount: 1 } })
    assert.equal(composeMarkdownSave(text, sent, undefined, true), text, JSON.stringify(text))
    assert.equal(await pool.composeMarkdown(text, sent, null, null, true), text, `worker: ${JSON.stringify(text)}`)
  }
  assert.equal(composeMarkdownSave('# A\n\n', '# A\n'), '# A\n', 'an edit at the end is written')
  assert.equal(composeMarkdownSave('# Neu\n\n', '# A\n', undefined, true), '# A\n', 'another version in the file is not mistaken for it')
  // The worker gives the same text as the main thread.
  const big = `# Groß\r\n\r\n${'Zeile mit Text, Integrale.\n'.repeat(20_000)}`
  const existing = 'Alt\r\nText\r\n'
  assert.equal(await pool.composeMarkdown(existing, big), composeMarkdownSave(existing, big))
  assert.equal(await pool.composeMarkdown(null, '# A'), '# A\n')
  await pool.close()
  const writeHandler = mainSource.slice(mainSource.indexOf('handle(IPC.writeFile'), mainSource.indexOf('handle(IPC.convertFamdNotes'))
  assert.match(writeHandler, /content\.length >= FAMD_ASYNC_CHARS\s*\? await composeMarkdownOffThread/u, 'large .md saves are composed in the worker')
  console.log('PASS markdown save (D-36)')
}

// ---- D-31 / D-11 wiring -------------------------------------------------------------------------------------
assert.match(mainSource, /mainWindow\.on\('query-session-end', closeForSessionEnd\)/u)
assert.match(mainSource, /mainWindow\.on\('session-end', closeForSessionEnd\)/u)
assert.match(mainSource, /powerMonitor\.on\('shutdown', \(event\) => \{[\s\S]{0,200}event\.preventDefault\(\)/u)
assert.match(mainSource, /await mainWindow\.loadURL\(pageUrl\)[\s\S]{0,200}attempt >= 3\) throw error/u)
console.log('PASS session end and load retry wiring (D-31, D-11)')

if (process.env.FANOTES_QA_FILES_NODE_ONLY === '1') process.exit(0)

// ---- app part -----------------------------------------------------------------------------------------------
const { connect, createProfile, createReporter, describeApp, launch, sleep, stop, until } = await import('./lib/desktop-flow.mjs')
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-qa-files-')
let app = null
let browser = null
try {
  const note = path.join(profile.vault, 'Mathe', 'Geteilt.md')
  const link = path.join(profile.temporary, 'Geteilt-link.md')
  fs.mkdirSync(path.dirname(note), { recursive: true })
  fs.writeFileSync(note, '# Geteilt\n\nalt\n')
  fs.chmodSync(note, 0o664)
  fs.linkSync(note, link)
  const plain = path.join(profile.vault, 'Mathe', 'Gruppe.md')
  fs.writeFileSync(plain, '# Gruppe\n')
  fs.chmodSync(plain, 0o664)

  // D-11: the renderer is killed while the first page loads; the start must recover instead of quitting.
  app = launch(profile)
  const rendererOf = () => {
    try {
      const out = execFileSync('ps', ['-eo', 'pid=,pgid=,args='], { encoding: 'utf8' })
      const pgid = String(app.child.pid)
      return out.split('\n').map((line) => line.trim().split(/\s+/u)).filter((cols) => cols[1] === pgid && cols.slice(2).join(' ').includes('--type=renderer')).map((cols) => Number(cols[0]))[0] ?? 0
    } catch {
      return 0
    }
  }
  const renderer = await until(rendererOf, 'first renderer', 30_000, 20).catch(() => 0)
  if (renderer) {
    try { process.kill(renderer, 'SIGKILL') } catch { /* already gone */ }
  }
  ok('first renderer killed during load', renderer > 0)
  ;({ browser } = await connect(app))
  const page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !candidate.isClosed() && /index\.html/u.test(candidate.url()))
  ok('app recovered after the renderer died during the first load', Boolean(page) && app.child.exitCode === null, describeApp(app))

  // D-35: a save keeps the permission bits; it never writes through a hard link.
  const saved = await page.evaluate(async () => {
    await window.fanotes.writeFile('Mathe/Geteilt.md', '# Geteilt\n\nneu\n')
    await window.fanotes.writeFile('Mathe/Gruppe.md', '# Gruppe\n\nneu\n')
    return true
  }).catch((error) => String(error))
  ok('saves ran', saved === true, saved)
  const info = fs.statSync(note)
  ok('mode 0664 kept', (info.mode & 0o777) === 0o664, (info.mode & 0o777).toString(8))
  // A save is always an atomic replace: a hard link (e.g. in a backup snapshot) keeps the previous version.
  ok('hard-linked copy keeps the previous version', fs.readFileSync(link, 'utf8') === '# Geteilt\n\nalt\n' && fs.readFileSync(note, 'utf8').includes('neu') && info.nlink === 1, `nlink=${info.nlink}`)
  ok('mode 0664 kept on a plain note', (fs.statSync(plain).mode & 0o777) === 0o664, (fs.statSync(plain).mode & 0o777).toString(8))
  ok('no temporary files left', !fs.readdirSync(path.dirname(note)).some((name) => name.endsWith('.tmp')))

  // Handwriting inside an older `.md` that nobody can read stays byte for byte behind the saved text.
  const blocks = ['v1', 'v2'].map((encoding) => {
    const whole = famd.serializeFamd('# Alt', { ink: { strokes: [{ points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }] } }, encoding)
    return [`Mathe/Alt ${encoding}.md`, whole.slice('# Alt'.length, -20)]
  })
  for (const [name, block] of blocks) fs.writeFileSync(path.join(profile.vault, name), `# Alt${block}`)
  const damaged = await page.evaluate(async (names) => {
    for (const name of names) for (const text of ['# Neu\n', '# Neuer\n']) await window.fanotes.writeFile(name, text)
    return true
  }, blocks.map(([name]) => name)).catch((error) => String(error))
  ok('a damaged page inside a .md stays as it is', damaged === true && blocks.every(([name, block]) => fs.readFileSync(path.join(profile.vault, name), 'utf8') === `# Neuer${block}`), damaged)

  // D-37: hidden names are refused instead of vanishing.
  const hidden = await page.evaluate(async () => {
    const results = []
    for (const run of [() => window.fanotes.createNote('', '.todo'), () => window.fanotes.createFolder('', '.x'), () => window.fanotes.renameEntry('Mathe/Gruppe.md', '.gruppe')]) {
      try { await run(); results.push('accepted') } catch (error) { results.push(String(error?.message ?? error)) }
    }
    return results
  })
  ok('hidden names refused (note, folder, rename)', hidden.every((message) => /Punkt/u.test(message)), JSON.stringify(hidden))
  ok('nothing hidden created', !fs.existsSync(path.join(profile.vault, '.todo.md')) && !fs.existsSync(path.join(profile.vault, '.x')) && fs.existsSync(plain))
} catch (error) {
  ok('flow ran', false, `${error?.stack ?? error} ${app ? describeApp(app) : ''}`)
} finally {
  if (app) await stop(app, browser)
  await sleep(200)
  profile.dispose()
}
if (failed()) {
  console.log(`${failed()} check(s) failed`)
  process.exit(1)
}
console.log('qa desktop files: all checks passed')
