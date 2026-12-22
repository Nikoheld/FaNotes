// The import of old-format notes in the real app: at the moment the notice appears, the sidebar shows every note once
// and no `.fanote` name, the open note shows the version its path means now, and the importer's own files are not
// announced as new ones. The notice is short, stays while there is something to look at, and leads to Settings, where
// the rest is. A tab of `X.pdf` follows to `X (PDF).pdf`.
// Electron under Xvfb, temp profile, synthetic vault. Needs `npx vite build` first. FANOTES_SHOTS=<folder> keeps pictures.
import fs from 'node:fs'
import path from 'node:path'

const { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFile, quit, sleep, stop, until } = await import('./lib/desktop-flow.mjs')
const store = (await import('../electron/fanote-store.cjs')).default

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const shots = process.env.FANOTES_SHOTS || null
const shot = async (target, name) => { if (shots) await target.screenshot({ path: path.join(shots, `${name}.png`) }) }
if (shots) fs.mkdirSync(shots, { recursive: true })

const archive = async (title, text) => (await store.core.writeFanote({
  kind: 'markdown', title, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1'),
  entries: new Map([['note.md', new TextEncoder().encode(text)], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
const writer = (profile) => (name, data) => {
  const file = path.join(profile.vault, ...name.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const before = new Date(Date.now() - 3600_000)
  fs.writeFileSync(`${file}.tmp`, data)
  fs.utimesSync(`${file}.tmp`, before, before)
  fs.renameSync(`${file}.tmp`, file)
}
/** Notes every toast with what the sidebar and the editor show in the same frame. */
const record = (page) => page.evaluate(() => {
  window.__toasts = []
  const seen = new WeakSet()
  const look = () => {
    for (const node of document.querySelectorAll('.toast')) {
      if (seen.has(node)) continue
      seen.add(node)
      window.__toasts.push({
        text: node.querySelector('span')?.textContent ?? '',
        rows: [...document.querySelectorAll('.file-tree__row:not([data-kind="folder"])')].map((row) => [row.querySelector('[data-path]')?.dataset.path ?? '', row.querySelector('.file-tree__name')?.textContent ?? '']),
        editor: document.querySelector('.cm-content')?.textContent ?? '',
      })
    }
  }
  new MutationObserver(look).observe(document.body, { childList: true, subtree: true })
  look()
})
const toasts = (page) => page.evaluate(() => window.__toasts)
const importToast = (page) => until(async () => (await toasts(page)).find((item) => /ältere Notiz|alte Kopie/u.test(item.text)) ?? null, 'the import notice', 90_000, 200)

/** `node check-fanote-import-app.mjs tabs` runs one part. */
const only = process.argv[2] || null
const run = async (name, settings, body) => {
  if (only && name !== only) return
  const profile = createProfile(`fanotes-import-app-${name}-`, settings)
  const state = { app: null, browser: null, page: null, profile, put: writer(profile) }
  state.start = async () => {
    state.app = launch(profile)
    ;({ browser: state.browser, page: state.page } = await connect(state.app))
    return state.page
  }
  try { await body(state); await quit(state.app, state.page) } catch (error) {
    ok(`${name}: ran through`, false, String(error?.stack || error))
    await state.page?.screenshot({ path: path.join(process.env.TMPDIR || '/tmp', `fanotes-import-app-${name}.png`) }).catch(() => undefined)
  } finally { await stop(state.app, state.browser).catch(() => undefined); profile.dispose() }
}

for (const theme of ['light', 'dark']) {
  await run(theme, { experimentalFanoteFormat: true, theme }, async (state) => {
    state.put('Biologie/Zelle.fanote', await archive('Zelle', '# Zelle\n\nneue Fassung\n'))
    const page = await state.start()
    await dismissNotices(page)
    await openFile(page, 'Zelle', 'Biologie')
    await until(async () => /neue Fassung/u.test(await page.locator('.cm-content').first().innerText().catch(() => '')), 'the open note', 30_000)
    await record(page)
    state.put('Biologie/Zelle.md', '# Zelle\n\nalte Fassung\n')
    state.put('Biologie/Blatt.md', '# Blatt\n\nText\n')
    state.put('Biologie/Blatt.pdf', makePdf(['[0 0 595 842]'], 'Blatt'))
    state.put('Biologie/Wurzel.md', '# Wurzel\n\nText\n')
    state.put('Biologie/Kraft.famd', Buffer.alloc(200))
    state.put('Biologie/Leer.fanote', await archive('Leer', '# Leer\n\nneu\n'))
    state.put('Biologie/Leer.md', '')
    const notice = await importToast(page)
    ok(`${theme}: the notice is two short sentences`, notice.text === '4 ältere Notizen übernommen. 2 brauchen einen Blick.', notice.text)
    const names = notice.rows.map(([, label]) => label)
    ok(`${theme}: no .fanote name in the sidebar when the notice appears`, notice.rows.length > 0 && names.every((label) => !/\.fanote/iu.test(label)), JSON.stringify(names))
    ok(`${theme}: every note is there once, the Konflikt version under its own name, the old file marked as one`,
      new Set(names).size === names.length && names.filter((label) => label === 'Zelle').length === 1 && names.some((label) => /^Zelle \(Konflikt /u.test(label)) && names.includes('Blatt (PDF)') && names.includes('Leer') && names.includes('Leer (alte Datei)'), JSON.stringify(names))
    ok(`${theme}: the open note shows the version its path means`, /neue Fassung/u.test(notice.editor) && !/alte Fassung/u.test(notice.editor), notice.editor)
    const box = page.locator('.toast.is-notice').first()
    const size = await box.evaluate((node) => ({ box: node.getBoundingClientRect().width, lines: Math.round(node.querySelector('span').getBoundingClientRect().height / parseFloat(getComputedStyle(node.querySelector('span')).lineHeight)) }))
    ok(`${theme}: the text is not a narrow column`, size.lines <= 2, JSON.stringify(size))
    await shot(page, `notice-${theme}`)
    await shot(box, `notice-${theme}-close`)
    await sleep(10_500) // longer than a notice with a button stays, and than the watcher needs
    ok(`${theme}: it stays, as there is something to look at`, await box.isVisible())
    const all = (await toasts(page)).map((item) => item.text)
    ok(`${theme}: the importer's own files are not announced`, all.every((text) => !/neue Datei/u.test(text) || !/Konflikt|PDF/u.test(text)) && all.filter((text) => /neue Datei/u.test(text)).length <= 1, JSON.stringify(all))
    ok(`${theme}: and carry no mark for new files`, await page.locator('.file-tree__row[data-new]', { hasText: /Konflikt|Blatt \(PDF\)/u }).count() === 0)
    await box.locator('button', { hasText: 'Ansehen' }).click()
    const list = page.locator('.fanote-format-devices', { hasText: 'brauchen einen Blick' }).first()
    await list.waitFor({ state: 'visible', timeout: 15_000 })
    const text = await list.innerText()
    ok(`${theme}: Settings lists both with the reason`, /Zelle \(Konflikt .+\nAlte Fassung einer Notiz/u.test(text) && /Kraft\.famd\nBleibt im alten Format/u.test(text) && await list.locator('li').count() === 2, text)
    const empty = await page.locator('.fanote-format-devices', { hasText: 'noch leer' }).first().innerText().catch(() => '')
    ok(`${theme}: and the empty note by itself, in plain words`, /Leer\.md\nDie Notiz ist leer\. Sie wird umgewandelt, sobald etwas darin steht\./u.test(empty), empty)
    ok(`${theme}: the folder of the originals opens from there`, await page.locator('.fanote-format-backups button', { hasText: 'Ordner öffnen' }).count() === 1)
    await sleep(400)
    await shot(page, `settings-${theme}`)
  })
}

await run('tabs', { experimentalFanoteFormat: false }, async (state) => {
  state.put('Reise/Plan.pdf', makePdf(['[0 0 595 842]'], 'Plan'))
  let page = await state.start()
  const tabs = () => page.locator('.note-tab').evaluateAll((nodes) => nodes.map((node) => node.title))
  await dismissNotices(page)
  await openFile(page, 'Plan', 'Reise')
  await until(async () => (await tabs()).includes('Reise/Plan.pdf'), 'the tab', 20_000)
  await sleep(1500)
  await quit(state.app, page)
  await stop(state.app, state.browser).catch(() => undefined)
  state.put('Reise/Plan.md', '# Plan\n\nText\n')
  state.put('Reise/Plan.famd', '# Plan\n\nText\n')
  // What is kept by path: the history of all three files, and the colour of the PDF.
  const history = (await import('../electron/note-history.cjs')).default
  for (const name of ['Plan.md', 'Plan.famd', 'Plan.pdf']) await history.recordNoteHistorySnapshot(state.profile.vault, `Reise/${name}`, 'früher\n', { force: true })
  const colors = path.join(state.profile.vault, '.fanotes', 'file-colors.json')
  fs.writeFileSync(colors, JSON.stringify({ version: 1, colors: { 'Reise/Plan.pdf': '#ff0000' } }))
  const config = path.join(state.profile.userData, 'config.json')
  const value = JSON.parse(fs.readFileSync(config, 'utf8'))
  value.settings.experimentalFanoteFormat = true
  fs.writeFileSync(config, JSON.stringify(value))
  page = await state.start()
  const followed = await until(async () => { const open = await tabs(); return open.includes('Reise/Plan (PDF).pdf') && !open.includes('Reise/Plan.pdf') }, 'the tab under its new name', 60_000, 300).catch(() => false)
  ok('tabs: the tab of Plan.pdf follows to Plan (PDF).pdf', Boolean(followed), JSON.stringify(await tabs()))
  const kept = []
  for (const name of ['Plan.md', 'Plan.famd', 'Plan.pdf', 'Plan (PDF).pdf', 'Plan (PDF).famd']) if ((await history.historyFoldersFor(state.profile.vault, `Reise/${name}`)).length) kept.push(name)
  ok('tabs: the history of the PDF follows, that of Plan.famd stays with the text note', kept.join() === 'Plan.md,Plan.famd,Plan (PDF).pdf', kept.join())
  const color = await until(() => { const text = fs.readFileSync(colors, 'utf8'); return text.includes('Plan (PDF).pdf') && !text.includes('Reise/Plan.pdf') }, 'the colour', 10_000).catch(() => false)
  ok('tabs: its colour follows', Boolean(color), fs.readFileSync(colors, 'utf8'))
})

// Handwriting and side pages that come once their PDF is an archive (an older device still had the PDF) go into it, while
// the note is open: no second note, and the open note has them.
await run('leftovers', { experimentalFanoteFormat: true }, async (state) => {
  const { parseFamd, serializeFamd } = (await import('../electron/famd.cjs')).default
  state.put('Fach/Skript.pdf', makePdf(['[0 0 595 842]'], 'Skript'))
  const page = await state.start()
  const archive = path.join(state.profile.vault, 'Fach', 'Skript.fanote')
  await until(() => fs.existsSync(archive) && !fs.existsSync(path.join(state.profile.vault, 'Fach', 'Skript.pdf')), 'the import of the PDF', 60_000)
  await dismissNotices(page)
  await openFile(page, 'Skript', 'Fach')
  await until(async () => await page.locator('[data-pdf-page="1"]').count() > 0, 'the open PDF', 30_000)
  const at = new Date().toISOString()
  const points = Array.from({ length: 20 }, (_, index) => ({ x: 200 + index * 10, y: 300, pressure: 0.5, time: index }))
  const ink = { schemaVersion: 1, title: 'Skript', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [{ id: 's1', tool: 'pen', color: '#111111', width: 3, points }] }
  const before = fs.statSync(archive).size
  state.put('.fanotes/pdf-side/Fach/Skript.pdf.famd', serializeFamd('', { updatedAt: at, ink: { ...ink, title: 'Seite' } }))
  state.put('Fach/Skript.famd', serializeFamd('', { updatedAt: at, pdfFrame: 2, ink }))
  const names = async () => (await store.readFanoteFile(archive)).archive.names
  const joined = await until(async () => { const all = await names().catch(() => []); return all.includes('note.famd') && all.includes('side-pages.famd') }, 'the handwriting in the archive', 90_000, 300).catch(() => false)
  ok('leftovers: both are in the archive of their note', Boolean(joined), `${before} ${JSON.stringify(await names())}`)
  await sleep(2_000)
  ok('leftovers: no second note and no loose file', fs.readdirSync(path.join(state.profile.vault, 'Fach')).join() === 'Skript.fanote' && !fs.existsSync(path.join(state.profile.vault, '.fanotes/pdf-side/Fach/Skript.pdf.famd')), fs.readdirSync(path.join(state.profile.vault, 'Fach')).join())
  const read = await page.evaluate(async () => (await window.fanotes.readFamdInk('Fach/Skript.famd')) ?? null)
  const drawing = (() => { try { return JSON.parse(read?.drawingJson ?? '') } catch { return null } })()
  const strokeIds = Array.isArray(drawing?.strokes) ? drawing.strokes.map((stroke) => stroke?.id) : null
  ok('leftovers: the open note reads its handwriting', strokeIds?.includes('s1') === true, JSON.stringify({ strokeIds, read }))
  await shot(page, 'leftovers')
  await openFile(page, 'Skript', 'Fach')
  await quit(state.app, page)
  const kept = parseFamd(new TextDecoder().decode(await (await store.readFanoteFile(archive)).archive.read('note.famd'))).payload
  ok('leftovers: and it is still there after quitting', JSON.stringify(kept).includes('"s1"'), JSON.stringify(kept)?.slice(0, 300))
})

const bad = failed()
console.log(bad ? `fanote import in the app: ${bad} failed` : 'fanote import in the app: all checks passed')
process.exit(bad ? 1 : 0)
