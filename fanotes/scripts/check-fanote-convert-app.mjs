// The conversion in the real app (docs/FANOTE_FORMAT.md 11.3-11.5): a local vault with the flag on converts at start,
// every note stays readable under its old path, an edit after the conversion is packed into the archive, and
// "convert back" restores the old files (byte-identical where nothing was edited, with the edit where it was).
// A linked folder ("Ordnerpfad") converts where it lives, never into the vault folder of that name, and archives
// 2026.12.1-beta.5 wrote into that hidden vault folder are repaired at start (another version of a linked note becomes
// a conflict copy beside it; in a vault that never synced the only copy moves in) with one notice.
// Electron under Xvfb, temp profile, synthetic vault. Needs `npx vite build` first.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const { connect, createProfile, createReporter, describeApp, launch, makePdf, quit, stop, until } = await import('./lib/desktop-flow.mjs')

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-fanote-convert-app-', { experimentalFanoteFormat: true })
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const legacy = {
  'Mathe/Vektoren.md': '# Vektoren\n\nSkalarprodukt\n',
  'Mathe/Skizze.famd': '# Skizze\n\nParabel\n',
  'Hausaufgaben.md': '# Hausaufgaben\n\nVokabeln\n',
  'Deutsch/Roman.story/story.json': '{"title":"Roman","binder":[]}\n',
  'Deutsch/Roman.story/scenes/abc123.json': '{"paragraphs":[]}\n',
}
let app = null
let browser = null
let page = null
try {
  for (const [relative, content] of Object.entries(legacy)) {
    const target = path.join(profile.vault, ...relative.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  fs.writeFileSync(path.join(profile.vault, 'Mathe', 'Blatt.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
  const hashes = Object.fromEntries([...Object.keys(legacy), 'Mathe/Blatt.pdf'].map((relative) => [relative, sha(path.join(profile.vault, ...relative.split('/')))]))

  // The linked folder `Physik` and the beta.5 state of its hidden vault folder.
  const external = path.join(profile.temporary, 'extern', 'Physik')
  fs.mkdirSync(path.join(external, 'Unter'), { recursive: true })
  fs.writeFileSync(path.join(external, 'Kraft.md'), '# Kraft\n\nF = m a\n')
  fs.writeFileSync(path.join(external, 'Unter', 'Energie.md'), '# Energie\n\nE = mc2\n')
  const linkedHashes = { 'Kraft.md': sha(path.join(external, 'Kraft.md')), 'Unter/Energie.md': sha(path.join(external, 'Unter', 'Energie.md')) }
  const hiddenDir = path.join(profile.vault, 'Physik')
  fs.mkdirSync(hiddenDir, { recursive: true })
  fs.writeFileSync(path.join(hiddenDir, 'Versteckt.md'), '# Versteckt\n\nalte Kopie\n')
  const mainStore = (await import('../electron/fanote-store.cjs')).default
  /** The content without the preview: the app renders the missing previews of these archives as soon as it sees them. */
  const contentHash = async (file) => (await mainStore.readFanoteFile(file)).archive.manifest.contentHash
  const leftover = async (name, text) => {
    const entries = new Map([['note.md', new TextEncoder().encode(text)], ['preview.pdf', mainStore.placeholderPreviewPdf()]])
    const { bytes } = await mainStore.core.writeFanote({ kind: 'markdown', title: name, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: mainStore.generatorFor('2026.12.1-beta.5'), entries, preview: { source: mainStore.PLACEHOLDER_PREVIEW_SOURCE } })
    fs.writeFileSync(path.join(hiddenDir, `${name}.fanote`), bytes)
    return contentHash(path.join(hiddenDir, `${name}.fanote`))
  }
  const twinHash = await leftover('Kraft', '# Kraft\n\nALT\n')
  const onlyHash = await leftover('Allein', '# Allein\n\nnur hier\n')
  fs.writeFileSync(path.join(profile.userData, 'folder-locations.json'), JSON.stringify({ version: 1, vaults: { [path.resolve(profile.vault)]: { Physik: [external] } } }))
  profile.answerDialogs({ message: [0] })

  app = launch(profile)
  ;({ browser, page } = await connect(app))
  const archives = ['Mathe/Vektoren.fanote', 'Mathe/Skizze.fanote', 'Mathe/Blatt.fanote', 'Hausaufgaben.fanote', 'Deutsch/Roman.fanote']
  const converted = await until(() => archives.every((relative) => fs.existsSync(path.join(profile.vault, ...relative.split('/')))), 'conversion', 90_000, 500).catch(() => false)
  ok('a local vault converts at the first start with the flag on', converted, `${describeApp(app)} | ${JSON.stringify(await page.evaluate(() => window.fanotes.fanoteConvert?.status()).catch((error) => String(error)))}`)
  ok('the old files are gone from the vault', !fs.existsSync(path.join(profile.vault, 'Mathe', 'Vektoren.md')) && !fs.existsSync(path.join(profile.vault, 'Deutsch', 'Roman.story')))
  ok('notes read under their old paths', (await page.evaluate(() => window.fanotes.readFile('Mathe/Vektoren.md'))).includes('Skalarprodukt'))
  ok('handwriting note reads', (await page.evaluate(() => window.fanotes.readFile('Mathe/Skizze.famd'))).includes('Parabel'))

  // The linked folder converted in place; nothing new in the hidden vault folder.
  const linkedConverted = await until(() => fs.existsSync(path.join(external, 'Kraft.fanote')) && fs.existsSync(path.join(external, 'Unter', 'Energie.fanote')), 'linked conversion', 30_000, 250).catch(() => false)
  ok('notes in a linked folder are converted in the linked folder', linkedConverted, JSON.stringify(fs.readdirSync(external)))
  ok('their legacy files are gone from the linked folder', !fs.existsSync(path.join(external, 'Kraft.md')) && !fs.existsSync(path.join(external, 'Unter', 'Energie.md')))
  ok('the hidden vault folder holds no archive, and its leftover legacy copy is untouched',
    fs.readdirSync(hiddenDir).join(',') === 'Versteckt.md', fs.readdirSync(hiddenDir).join(','))
  ok('a linked note reads under its old path', (await page.evaluate(() => window.fanotes.readFile('Physik/Kraft.md'))).includes('F = m a'))
  // The repair: another version beside the linked note, the only copy moved in (the vault never synced), one notice.
  const conflictCopy = fs.readdirSync(external).find((name) => /^Kraft \(Konflikt .+\)\.fanote$/u.test(name))
  ok('a beta.5 archive with other content than the linked note becomes a conflict copy beside it', Boolean(conflictCopy) && await contentHash(path.join(external, conflictCopy)) === twinHash, fs.readdirSync(external).join(','))
  ok('a beta.5 archive with no twin moves into the linked folder in a vault that never synced', fs.existsSync(path.join(external, 'Allein.fanote')) && await contentHash(path.join(external, 'Allein.fanote')) === onlyHash)
  const backupRoot = path.join(profile.vault, '.fanotes', 'legacy-backup')
  ok('nothing of the repair is a backup Settings could restore', fs.readdirSync(backupRoot).every((id) => !fs.existsSync(path.join(backupRoot, id, 'linked-leftovers'))))
  ok('the linked note is the converted linked file, not the twin', (await page.evaluate(() => window.fanotes.readFile('Physik/Kraft.md'))).includes('F = m a'))
  const notices = (() => { try { return fs.readFileSync(`${profile.dialogs}.messages`, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) } catch { return [] } })()
  ok('one notice tells what moved in and what became a conflict copy', notices.filter((item) => /verknüpften Ordner/u.test(item.message ?? '')).length === 1 && notices.some((item) => /Allein\.fanote/u.test(item.detail ?? '') && /Kraft \(Konflikt/u.test(item.detail ?? '')), JSON.stringify(notices))
  ok('homework reads', (await page.evaluate(() => window.fanotes.readFile('Hausaufgaben.md'))).includes('Vokabeln'))
  ok('story reads', (await page.evaluate(() => window.fanotes.storyRead('Deutsch/Roman.story/story.json')))?.includes('Roman'))
  ok('PDF document reads', (await page.evaluate(async () => (await window.fanotes.readAssetBytes('Mathe/Blatt.pdf'))?.byteLength ?? 0)) > 100)

  // Every way a NEW note is created makes an archive once the vault is converted: nothing is left for the next
  // straggler pass to convert (the owner's "old file types keep getting converted").
  fs.mkdirSync(path.join(profile.vault, 'Neu'), { recursive: true })
  const policyOn = await until(async () => (await page.evaluate(() => window.fanotes.createNote('Neu', 'Probe.md')))?.relativePath === 'Neu/Probe.md' && fs.existsSync(path.join(profile.vault, 'Neu', 'Probe.fanote')), 'new-note policy', 20_000, 500).catch(() => false)
  ok('createNote creates a .fanote (also with the calendar/daily-note name pattern)', policyOn && !fs.existsSync(path.join(profile.vault, 'Neu', 'Probe.md')))
  const dated = await page.evaluate(() => window.fanotes.createNote('Neu', '2026-12-07 Mathe.md'))
  ok('a note named like the calendar hour note is an archive', dated?.relativePath === 'Neu/2026-12-07 Mathe.md' && fs.existsSync(path.join(profile.vault, 'Neu', '2026-12-07 Mathe.fanote')) && !fs.existsSync(path.join(profile.vault, 'Neu', '2026-12-07 Mathe.md')), JSON.stringify(dated))
  const pdfBytes = [...makePdf(['[0 0 595 842]'], 'Import')]
  const pdfNote = await page.evaluate((bytes) => window.fanotes.createPdfNoteFromBytes({ bytes: new Uint8Array(bytes), name: 'Import.pdf', parentPath: 'Neu' }), pdfBytes)
  ok('a PDF note is a .fanote, with no .pdf or .famd beside it', pdfNote?.relativePath === 'Neu/Import.pdf' && fs.existsSync(path.join(profile.vault, 'Neu', 'Import.fanote')) && !fs.existsSync(path.join(profile.vault, 'Neu', 'Import.pdf')) && !fs.existsSync(path.join(profile.vault, 'Neu', 'Import.famd')), JSON.stringify(pdfNote))
  ok('the new PDF note reads under its old path', (await page.evaluate(async () => (await window.fanotes.readAssetBytes('Neu/Import.pdf'))?.byteLength ?? 0)) > 100)
  const dropped = await page.evaluate(() => window.fanotes.importDroppedFile({ name: 'Notizen.txt', parentPath: 'Neu', bytes: new TextEncoder().encode('Hallo aus einer Textdatei\n') }))
  ok('a dropped text file becomes a .fanote with its text', dropped?.relativePath === 'Neu/Notizen.md' && fs.existsSync(path.join(profile.vault, 'Neu', 'Notizen.fanote')) && !fs.existsSync(path.join(profile.vault, 'Neu', 'Notizen.md')) && (await page.evaluate(() => window.fanotes.readFile('Neu/Notizen.md'))).includes('Hallo aus einer Textdatei'), JSON.stringify(dropped))
  fs.writeFileSync(path.join(profile.vault, 'Neu', 'Bild.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const office = await page.evaluate((bytes) => window.fanotes.importOfficeDocument('Neu/Bild.png', { pdf: new Uint8Array(bytes) }), [...makePdf(['[0 0 200 200]'], 'Bild')])
  ok('a picture converted to a PDF note is a .fanote', office?.created === true && fs.existsSync(path.join(profile.vault, 'Neu', 'Bild.fanote')) && !fs.existsSync(path.join(profile.vault, 'Neu', 'Bild.pdf')), JSON.stringify(office))
  await new Promise((resolve) => { setTimeout(resolve, 3000) })
  ok('no legacy note file is left anywhere after the imports', (() => { const out = []; const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { if (entry.name.startsWith('.')) continue; const full = path.join(dir, entry.name); if (entry.isDirectory()) { if (!/\.story$/u.test(entry.name)) walk(full) } else if (/\.(md|famd|pdf)$/iu.test(entry.name) && dir.endsWith(`${path.sep}Neu`)) out.push(full) } }; walk(path.join(profile.vault, 'Neu')); return out.length === 0 })())

  // An edit after the conversion is packed into the archive...
  await page.evaluate(() => window.fanotes.writeFile('Mathe/Vektoren.md', '# Vektoren\n\nSkalarprodukt und Kreuzprodukt\n'))
  const store = await import('../electron/fanote-store.cjs')
  const packed = await until(async () => {
    const read = await store.default.readFanoteFile(path.join(profile.vault, 'Mathe', 'Vektoren.fanote')).catch(() => null)
    return read && (await read.archive.readText('note.md')).includes('Kreuzprodukt')
  }, 'pack', 20_000, 250).catch(() => false)
  ok('an edit after the conversion is packed into the archive', packed)

  // ...and convert back restores every old file: the edited one with the edit, the others byte-identical.
  const reverted = await page.evaluate(() => window.fanotes.fanoteConvert.revert(null))
  ok('convert back answers without an error', reverted && !reverted.error, JSON.stringify(reverted))
  ok('the archives are gone after convert back', archives.every((relative) => !fs.existsSync(path.join(profile.vault, ...relative.split('/')))))
  const back = (relative) => path.join(profile.vault, ...relative.split('/'))
  ok('the edited note comes back with the edit', fs.existsSync(back('Mathe/Vektoren.md')) && fs.readFileSync(back('Mathe/Vektoren.md'), 'utf8').includes('Kreuzprodukt'))
  for (const relative of Object.keys(hashes).filter((item) => item !== 'Mathe/Vektoren.md')) {
    ok(`${relative} comes back byte-identical`, fs.existsSync(back(relative)) && sha(back(relative)) === hashes[relative])
  }
  ok('linked notes come back in the linked folder, byte-identical', Object.entries(linkedHashes).every(([relative, hash]) => fs.existsSync(path.join(external, ...relative.split('/'))) && sha(path.join(external, ...relative.split('/'))) === hash))
  ok('the archives in the linked folder are gone after convert back', !fs.existsSync(path.join(external, 'Kraft.fanote')) && !fs.existsSync(path.join(external, 'Unter', 'Energie.fanote')))
  ok('nothing was converted back into the hidden vault folder', fs.readdirSync(hiddenDir).join(',') === 'Versteckt.md', fs.readdirSync(hiddenDir).join(','))
  ok('the app still reads the reverted note', (await page.evaluate(() => window.fanotes.readFile('Mathe/Vektoren.md'))).includes('Kreuzprodukt'))
  await quit(app, page)
  ok('no archive came back after quit (no working copy outlived its archive)', archives.every((relative) => !fs.existsSync(back(relative))))
} catch (error) {
  console.log('FAIL', error?.stack ?? error)
  if (app) console.log(describeApp(app))
  process.exitCode = 1
} finally {
  if (app) await stop(app, browser)
  profile.dispose()
}
if (failed()) {
  console.log(`${failed()} check(s) failed`)
  process.exit(1)
}
if (process.exitCode) process.exit(process.exitCode)
console.log('fanote conversion in the app: all checks passed')
