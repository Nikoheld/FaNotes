// .fanote in the desktop app (docs/FANOTE_FORMAT.md 7): with experimentalFanoteFormat on, archives show up in the tree
// under their logical names, open, edit and save through working copies, are packed after idle and on quit, survive a
// killed app (crash recovery), reload when changed on disk, get a rendered preview.pdf, are found by search, and new
// notes are archives. Electron under Xvfb, temp profile, synthetic vault. Needs `npx vite build` first.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const store = require(path.join(root, 'electron', 'fanote-store.cjs'))
const { connect, createProfile, createReporter, describeApp, launch, makePdf, quit, sleep, stop, until } = await import('./lib/desktop-flow.mjs')

// Short idle/preview timings (honoured only by an unpackaged app).
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 1_000, previewRetryMs: 2_000, closeCleanAfterMs: 600_000 })

const { ok, failed } = createReporter()
const profile = createProfile('fanotes-fanote-app-', { experimentalFanoteFormat: true })
const generator = { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }
const text = (value) => new TextEncoder().encode(value)
const decode = (bytes) => (bytes ? new TextDecoder().decode(bytes) : null)

const writeArchive = async (relative, kind, entries, extra = {}) => {
  const { bytes } = await store.core.writeFanote({
    kind,
    title: path.basename(relative, '.fanote'),
    created: '2026-12-01T08:00:00.000Z',
    modified: '2026-12-01T08:00:00.000Z',
    generator,
    entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() },
    preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    ...extra,
  })
  const target = path.join(profile.vault, ...relative.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, bytes)
  return target
}
const archiveNote = async (target, entry = 'note.md') => {
  const read = await store.readFanoteFile(target)
  return { text: read.archive.has(entry) ? decode(await read.archive.read(entry)) : null, manifest: read.archive.manifest, sha256: read.sha256 }
}

let app = null
let browser = null
let page = null
const relaunch = async () => {
  app = launch(profile)
  ;({ browser, page } = await connect(app))
}

try {
  const vektoren = await writeArchive('Mathe/Vektoren.fanote', 'markdown', { 'note.md': text('# Vektoren\n\nalt\n') })
  const ende = await writeArchive('Zuletzt/Ende.fanote', 'markdown', { 'note.md': text('# Ende\n\nalt\n') })
  const blatt = await writeArchive('Mathe/Blatt.fanote', 'pdf', { 'document.pdf': new Uint8Array(makePdf(['[0 0 595 842]'], 'Blatt')) })
  fs.writeFileSync(path.join(profile.vault, 'Alt.md'), '# Alt\n\nlegacy\n')
  const skizze = await writeArchive('Kurs/Skizze.fanote', 'famd', { 'note.famd': text('# Skizze\n\nErste Zeile\n') })
  const story = await writeArchive('Geschichte.fanote', 'story', { 'story.json': text('{"title":"Geschichte"}\n'), 'scenes/abc123.json': text('{"text":"Es war einmal."}\n') })

  await writeArchive('Zuletzt/Anhang.fanote', 'markdown', { 'note.md': text('# Anhang\n\n#gemerkt\n'), 'assets/anhang.bin': new Uint8Array(3_000_000).fill(5) }, { preview: 'current' })

  await relaunch()

  // ---- tree: logical names, archive path kept -----------------------------------------------------------------
  const tree = await page.evaluate(() => window.fanotes.getTree())
  const flat = []
  const walk = (entries) => { for (const entry of entries) { flat.push(entry); if (entry.children) walk(entry.children) } }
  walk(tree)
  const byPath = new Map(flat.map((entry) => [entry.relativePath, entry]))
  ok('markdown archive listed as Mathe/Vektoren.md', byPath.get('Mathe/Vektoren.md')?.archivePath === 'Mathe/Vektoren.fanote', JSON.stringify([...byPath.keys()]))
  ok('PDF archive listed as Mathe/Blatt.pdf', byPath.get('Mathe/Blatt.pdf')?.archivePath === 'Mathe/Blatt.fanote')
  // The app turns it into an archive by itself after a while; on a runner where connecting takes half a minute that has happened by now.
  const converted = !fs.existsSync(path.join(profile.vault, 'Alt.md')) && fs.existsSync(path.join(profile.vault, 'Alt.fanote'))
  ok('legacy note still listed', byPath.has('Alt.md') && (byPath.get('Alt.md').archivePath ?? '') === (converted ? 'Alt.fanote' : ''), JSON.stringify(byPath.get('Alt.md')))
  ok('no raw .fanote entry in the tree', !flat.some((entry) => entry.relativePath.endsWith('.fanote')))

  // ---- open + edit + idle pack -------------------------------------------------------------------------------
  ok('read through the working copy', (await page.evaluate(() => window.fanotes.readFile('Mathe/Vektoren.md'))).includes('alt'))
  await page.evaluate(() => window.fanotes.writeFile('Mathe/Vektoren.md', '# Vektoren\n\nneu geschrieben\n'))
  ok('read-after-write sees the edit', (await page.evaluate(() => window.fanotes.readFile('Mathe/Vektoren.md'))).includes('neu geschrieben'))
  const packStart = Date.now()
  const packed = await until(async () => {
    const note = await archiveNote(vektoren).catch(() => null)
    return note?.text?.includes('neu geschrieben') ? note : null
  }, 'archive packed after idle', 20_000, 200).catch(() => null)
  ok('archive packed after idle', Boolean(packed), describeApp(app))
  if (packed) console.log(`  idle pack visible after ${Date.now() - packStart} ms`)
  ok('no stray Vektoren.md written into the vault', !fs.existsSync(path.join(profile.vault, 'Mathe', 'Vektoren.md')))

  // ---- preview: rendered by the export code once the note is idle --------------------------------------------
  const fresh = await until(async () => {
    const note = await archiveNote(vektoren).catch(() => null)
    return note && note.manifest.preview?.source === note.manifest.contentHash && !note.manifest.preview?.stale ? note : null
  }, 'fresh preview', 45_000, 300).catch(() => null)
  ok('preview.pdf rendered for the current content', Boolean(fresh), describeApp(app))
  if (fresh) {
    const preview = await (await store.readFanoteFile(vektoren)).archive.read('preview.pdf')
    ok('preview is a real PDF, not the placeholder', Buffer.from(preview.subarray(0, 5)).toString('latin1') === '%PDF-' && Buffer.compare(Buffer.from(preview), Buffer.from(store.placeholderPreviewPdf())) !== 0)
  }

  // ---- search finds archive text --------------------------------------------------------------------------------
  const hits = await until(async () => {
    const result = await page.evaluate(() => window.fanotes.search('geschrieben')).catch(() => [])
    return result.some((hit) => hit.relativePath === 'Mathe/Vektoren.md' || hit.path === 'Mathe/Vektoren.md') ? result : null
  }, 'search hit', 20_000, 500).catch(() => null)
  ok('search finds text inside an archive under its logical path', Boolean(hits))

  // ---- PDF note: document readable, unmarked preview is the document -------------------------------------------
  const pdfSize = await page.evaluate(async () => (await window.fanotes.readAssetBytes?.('Mathe/Blatt.pdf'))?.byteLength ?? -1).catch(() => -1)
  ok('PDF note document readable through the mount', pdfSize > 100, String(pdfSize))

  // ---- story archive: listed, read and written through the mount -------------------------------------------------
  ok('story archive listed as Geschichte.story', byPath.get('Geschichte.story')?.archivePath === 'Geschichte.fanote', JSON.stringify(byPath.get('Geschichte.story') ?? null))
  const storyFiles = await page.evaluate(() => window.fanotes.storyList('Geschichte.story').catch((error) => String(error?.message || error)))
  ok('storyList lists the archive entries', Array.isArray(storyFiles) && storyFiles.includes('story.json') && storyFiles.includes('scenes/abc123.json'), JSON.stringify(storyFiles))
  ok('storyRead reads a scene', (await page.evaluate(() => window.fanotes.storyRead('Geschichte.story/scenes/abc123.json').catch((error) => String(error?.message || error))))?.includes('Es war einmal'))
  const storyWrite = await page.evaluate(() => window.fanotes.storyWrite('Geschichte.story/scenes/def456.json', '{"text":"Und dann."}').then(() => 'ok', (error) => String(error?.message || error)))
  ok('storyWrite adds a scene', storyWrite === 'ok', storyWrite)
  const storyPacked = await until(async () => ((await archiveNote(story, 'scenes/def456.json').catch(() => null))?.text === '{"text":"Und dann."}' ? true : null), 'story pack', 20_000, 250).catch(() => false)
  ok('the new scene is packed into the story archive', storyPacked)
  ok('no Geschichte.story folder appeared in the vault', !fs.existsSync(path.join(profile.vault, 'Geschichte.story')))

  // ---- new note with the flag on is an archive ----------------------------------------------------------------
  const created = await page.evaluate(() => window.fanotes.createNote('Mathe', 'Neu.md'))
  ok('createNote answers a logical .md path', created?.relativePath === 'Mathe/Neu.md', JSON.stringify(created))
  ok('createNote wrote Neu.fanote and no Neu.md', fs.existsSync(path.join(profile.vault, 'Mathe', 'Neu.fanote')) && !fs.existsSync(path.join(profile.vault, 'Mathe', 'Neu.md')))

  // ---- rename keeps it an archive -------------------------------------------------------------------------------
  const renamed = await page.evaluate(() => window.fanotes.renameEntry('Mathe/Neu.md', 'Umbenannt.md').catch((error) => ({ error: String(error?.message || error) })))
  ok('rename moves the archive', fs.existsSync(path.join(profile.vault, 'Mathe', 'Umbenannt.fanote')) && !fs.existsSync(path.join(profile.vault, 'Mathe', 'Neu.fanote')), JSON.stringify(renamed))

  // ---- external change of a clean archive reloads the working copy ---------------------------------------------
  await sleep(500)
  await writeArchive('Mathe/Vektoren.fanote', 'markdown', { 'note.md': text('# Vektoren\n\nvon aussen\n') })
  const reloaded = await until(async () => ((await page.evaluate(() => window.fanotes.readFile('Mathe/Vektoren.md'))).includes('von aussen') ? true : null), 'reload', 15_000, 250).catch(() => false)
  ok('an archive changed on disk reloads the working copy', reloaded)

  // ---- the core flow on an archive in the UI: open from the tree, type, draw, rename, trash (release review) ----
  {
    const { parseFamd } = require(path.join(root, 'electron', 'famd.cjs'))
    const strokesOf = (payload) => {
      const ink = typeof payload?.ink === 'string' ? JSON.parse(payload.ink) : payload?.ink
      return ink?.strokes?.length ?? 0
    }
    const folder = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Kurs' }).first()
    const row = page.locator('.file-tree__row', { hasText: 'Skizze' }).first()
    for (let attempt = 0; attempt < 3 && !(await row.isVisible().catch(() => false)); attempt += 1) {
      await folder.click().catch(() => {})
      await row.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {})
    }
    await row.click()
    const editor = page.locator('.cm-content', { hasText: 'Erste Zeile' }).first()
    const opened = await editor.waitFor({ timeout: 30_000 }).then(() => true, () => false)
    ok('a handwriting archive opens from the tree', opened)
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' im Archiv getippt', { delay: 15 })
    await page.locator('button[aria-label="Stift"]').first().click().catch(() => {})
    const penOn = await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 }).then(() => true, () => false)
    const board = await page.locator('.lw-drawing-board canvas, .paper-view canvas').first().boundingBox().catch(() => null)
    if (penOn && board) {
      for (const offset of [0, 60]) {
        await page.mouse.move(board.x + 120, board.y + 160 + offset)
        await page.mouse.down()
        for (let step = 1; step <= 20; step += 1) await page.mouse.move(board.x + 120 + step * 9, board.y + 160 + offset + Math.sin(step / 2) * 12)
        await page.mouse.up()
        await sleep(300)
      }
    }
    ok('the pen draws on the archive note', penOn && Boolean(board))
    await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click().catch(() => {})
    const saved = await until(async () => {
      const note = await archiveNote(skizze, 'note.famd')
      const parsed = note.text ? parseFamd(note.text) : null
      return parsed && parsed.markdown.includes('im Archiv getippt') && strokesOf(parsed.payload) >= 2 ? parsed : null
    }, 'typed text and ink packed into the archive', 30_000, 500).catch(() => null)
    ok('typed text and both strokes are packed into the archive', Boolean(saved), describeApp(app))
    ok('no legacy Skizze.famd was written', !fs.existsSync(path.join(profile.vault, 'Kurs', 'Skizze.famd')))
    const renamedSkizze = await page.evaluate(() => window.fanotes.renameEntry('Kurs/Skizze.famd', 'Entwurf.famd').catch((error) => ({ error: String(error?.message || error) })))
    const entwurf = path.join(profile.vault, 'Kurs', 'Entwurf.fanote')
    ok('rename of the open archive note moves the archive with its ink', fs.existsSync(entwurf) && !fs.existsSync(skizze) && strokesOf(parseFamd((await archiveNote(entwurf, 'note.famd')).text ?? '').payload) >= 2, JSON.stringify(renamedSkizze))
    const listed = await until(async () => ((await page.evaluate(() => window.fanotes.getTree())).some(function walk(entry) { return entry.relativePath === 'Kurs/Entwurf.famd' || (entry.children ?? []).some(walk) }) ? true : null), 'renamed in tree', 10_000, 250).catch(() => false)
    ok('the tree lists the renamed archive under its logical name', listed)
    const trashed = await page.evaluate(() => window.fanotes.trashEntry('Kurs/Entwurf.famd').then(() => 'ok', (error) => String(error?.message || error)))
    ok('trash removes the archive from the vault', trashed === 'ok' && !fs.existsSync(entwurf) && !fs.existsSync(path.join(profile.vault, 'Kurs', 'Entwurf.famd')), trashed)
    const gone = await until(async () => (!(await page.evaluate(() => window.fanotes.getTree())).some(function walk(entry) { return /Entwurf|Skizze/u.test(entry.relativePath) || (entry.children ?? []).some(walk) }) ? true : null), 'trashed gone from tree', 10_000, 250).catch(() => false)
    ok('the trashed archive is gone from the tree', gone)
  }

  // ---- the tags for the filter: found in notes nobody opened, and remembered -------------------
  const userData = profile.userData
  const rememberedTags = () => {
    const folder = path.join(userData, 'note-tags-v1')
    const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith('.json')) : []
    return files.length ? JSON.parse(fs.readFileSync(path.join(folder, files[0]), 'utf8')).notes['Zuletzt/Anhang.md']?.[1] ?? null : null
  }
  ok('the tags of a note nobody opened are found and remembered', (await until(() => rememberedTags(), 'remembered tags', 45_000, 250).catch(() => null))?.join() === 'gemerkt', describeApp(app))

  // ---- quit packs ------------------------------------------------------------------------------------------------
  // A note no tab has open: a write behind an open tab's back is overwritten by the tab at quit (legacy notes too).
  ok('the quit note is not open in a tab', !(await page.evaluate(() => document.title + [...document.querySelectorAll('[aria-selected="true"]')].map((node) => node.textContent).join(' '))).includes('Ende'))
  await page.evaluate(() => window.fanotes.writeFile('Zuletzt/Ende.md', '# Ende\n\nvor dem Beenden\n'))
  await quit(app, page)
  ok('app quit', app.child.exitCode !== null || app.exit !== null, describeApp(app))
  const afterQuit = await archiveNote(ende)
  ok('quit packed the last edit', afterQuit.text?.includes('vor dem Beenden'), `${afterQuit.text} | ${app.output().split('\n').filter((line) => line.includes('fanote')).join(' / ').slice(-800)}`)
  await stop(app, browser)

  // ---- crash recovery: edit, SIGKILL before the idle pack, restart --------------------------------------------
  process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 600_000, maxDirtyMs: 600_000, previewIdleMs: 600_000 })
  // Working copies of the first run nobody edited may still lie there; everything was packed. Only what this start unpacks counts.
  const leftOver = fs.readdirSync(path.join(userData, 'fanote-work'), { recursive: true }).filter((name) => String(name).endsWith('anhang.bin'))
  console.log(`  left over by the first run: ${leftOver.join(', ') || 'nothing'}`)
  fs.rmSync(path.join(userData, 'fanote-work'), { recursive: true, force: true })
  await relaunch()

  // The next start knows the tags without opening the notes. No tab holds this one, and the document search begins later.
  const rows = () => page.locator('.file-tree__row').allInnerTexts().then((texts) => texts.join(' ')).catch(() => '')
  // A #word is a filter once its tag is known; typed before that (slow machine) it opens the document search over the field.
  const search = page.getByLabel('Im ganzen Vault suchen')
  const filtered = await until(async () => {
    await search.fill('')
    await search.fill('#gemerkt')
    await sleep(400)
    const shown = await rows()
    return shown.includes('Zuletzt') && !shown.includes('Mathe') && !await page.locator('.search-panel').count()
  }, 'tag filter', 45_000, 600).catch(() => false)
  ok('after a restart the tag filter shows a note nobody opened', filtered, await rows())
  await page.getByLabel('Suche leeren').click()
  const unpacked = fs.readdirSync(path.join(userData, 'fanote-work'), { recursive: true }).filter((name) => String(name).endsWith('anhang.bin'))
  ok('and unpacks nothing for it', unpacked.length === 0, unpacked.join(', '))

  await page.evaluate(() => window.fanotes.writeFile('Mathe/Vektoren.md', '# Vektoren\n\nnach dem Absturz\n'))
  await sleep(300)
  ok('edit is not packed yet', !(await archiveNote(vektoren)).text?.includes('nach dem Absturz'))
  try { process.kill(-app.child.pid, 'SIGKILL') } catch { /* gone */ }
  await sleep(1_000)
  await browser?.close().catch(() => {})
  await relaunch()
  const recovered = await until(async () => ((await archiveNote(vektoren).catch(() => null))?.text?.includes('nach dem Absturz') ? true : null), 'recovery', 20_000, 250).catch(() => false)
  ok('the working copy left by a killed app is packed on the next start', recovered, describeApp(app))
  ok('PDF archive untouched by all of this', (await archiveNote(blatt, 'document.pdf')).manifest.kind === 'pdf')
  await quit(app, page)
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
console.log('fanote desktop app: all checks passed')
