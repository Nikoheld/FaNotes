// The conversion in the real app (docs/FANOTE_FORMAT.md 11.3-11.5): a local vault with the flag on converts at start,
// every note stays readable under its old path, an edit after the conversion is packed into the archive, and
// "convert back" restores the old files (byte-identical where nothing was edited, with the edit where it was).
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

  app = launch(profile)
  ;({ browser, page } = await connect(app))
  const archives = ['Mathe/Vektoren.fanote', 'Mathe/Skizze.fanote', 'Mathe/Blatt.fanote', 'Hausaufgaben.fanote', 'Deutsch/Roman.fanote']
  const converted = await until(() => archives.every((relative) => fs.existsSync(path.join(profile.vault, ...relative.split('/')))), 'conversion', 90_000, 500).catch(() => false)
  ok('a local vault converts at the first start with the flag on', converted, `${describeApp(app)} | ${JSON.stringify(await page.evaluate(() => window.fanotes.fanoteConvert?.status()).catch((error) => String(error)))}`)
  ok('the old files are gone from the vault', !fs.existsSync(path.join(profile.vault, 'Mathe', 'Vektoren.md')) && !fs.existsSync(path.join(profile.vault, 'Deutsch', 'Roman.story')))
  ok('notes read under their old paths', (await page.evaluate(() => window.fanotes.readFile('Mathe/Vektoren.md'))).includes('Skalarprodukt'))
  ok('handwriting note reads', (await page.evaluate(() => window.fanotes.readFile('Mathe/Skizze.famd'))).includes('Parabel'))
  ok('homework reads', (await page.evaluate(() => window.fanotes.readFile('Hausaufgaben.md'))).includes('Vokabeln'))
  ok('story reads', (await page.evaluate(() => window.fanotes.storyRead('Deutsch/Roman.story/story.json')))?.includes('Roman'))
  ok('PDF document reads', (await page.evaluate(async () => (await window.fanotes.readAssetBytes('Mathe/Blatt.pdf'))?.byteLength ?? 0)) > 100)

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
