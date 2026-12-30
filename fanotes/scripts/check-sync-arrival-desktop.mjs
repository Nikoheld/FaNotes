// "I add a file on the phone: when does it stand in the file tree of the laptop?" — the real desktop app (Electron under
// Xvfb, temp profile, synthetic vault) against the real fanotes-site/server.mjs on a spare local port with temp data.
// The time runs from the phone's "file added" to the row in the sidebar, without touching the desktop.
// The phone is the Kotlin engine in its own process when ARRIVAL_PHONE_CP holds the test class path of android/core
// (ch.fasrv.fanotes.sync.ArrivalPhone), else the desktop's own engine in this process.
//   ARRIVAL_BASELINE=1       only report the times, assert nothing (an older build)
//   ARRIVAL_VAULT_FILES=2000 notes already in the vault
//   ARRIVAL_FULL=1           also 50 MB and 150 MB files
// Needs a built renderer (`vite build`), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomFillSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { connect, createProfile, dismissNotices, electronBinary, launch, root, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'
import { startTlsFront } from './lib/tls-front.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) {
  console.log(`sync arrival (desktop): skipped (${skip})`)
  process.exit(77)
}
const baseline = process.env.ARRIVAL_BASELINE === '1'
const full = process.env.ARRIVAL_FULL === '1'
const vaultFiles = Number(process.env.ARRIVAL_VAULT_FILES) || 0
const GIVE_UP_MS = Number(process.env.ARRIVAL_GIVE_UP_MS) || (baseline ? 100_000 : 45_000)
const MB = 1024 * 1024
const USER = `arrival.${Date.now().toString(36)}`
const PASSWORD = 'korrektes pferd batterie'

const profile = createProfile('sync-arrival-', { syncAutomatic: true })
const site = await startSite(profile.temporary)
const front = await startTlsFront(profile.temporary, site.origin)
const phoneRoot = path.join(profile.temporary, 'phone')
const picks = path.join(profile.temporary, 'picks')
fs.mkdirSync(picks, { recursive: true })
let pickCount = 0
const pick = (size, head = '') => {
  const bytes = Buffer.alloc(size)
  randomFillSync(bytes)
  bytes.write(head, 0, 'latin1')
  const file = path.join(picks, `pick-${pickCount += 1}`)
  fs.writeFileSync(file, bytes)
  return file
}

/** The Kotlin engine in its own process. */
const kotlinPhone = () => {
  const child = spawn('java', ['-Xmx1500m', '-cp', process.env.ARRIVAL_PHONE_CP, 'ch.fasrv.fanotes.sync.ArrivalPhone', site.origin, phoneRoot], { stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = []
  const ended = new Promise((resolve) => { child.once('exit', resolve) })
  readline.createInterface({ input: child.stdout }).on('line', (line) => { if (line.startsWith('{')) waiting.shift()?.(JSON.parse(line)) })
  const call = async (op, args = {}) => {
    const answer = await new Promise((resolve, reject) => {
      waiting.push(resolve)
      ended.then(() => reject(new Error('the phone process ended')))
      child.stdin.write(`${JSON.stringify({ op, ...args })}\n`)
    })
    if (!answer.ok) throw new Error(`phone ${op}: ${answer.error}`)
    return answer
  }
  return { name: 'Kotlin engine', login: () => call('login', { user: USER, password: PASSWORD }), add: (files) => call('add', { files }), sync: () => call('sync'), status: () => call('state'), stop: () => child.kill() }
}

/** The desktop's engine as the other device. */
const nodePhone = async () => {
  globalThis.window = Object.assign(Object.create(null), {
    setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
    addEventListener: () => undefined, removeEventListener: () => undefined,
    fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
  })
  const { createServer } = await import('vite')
  const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const files = new Map()
  const state = new Map()
  const secrets = new Map()
  const engine = new SyncEngine(new SyncApi(site.origin))
  engine.attach({
    async vaultId() { return 'vault-arrival-phone' },
    async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    async readState(id) { return state.get(id) ?? null },
    async writeState(id, json) { if (json === null) state.delete(id); else state.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }, { platform: 'android', deviceName: () => 'Phone', automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  await engine.start()
  const status = () => ({ status: engine.getState().status, error: engine.getState().error })
  return {
    name: 'desktop engine in this process',
    text: (file) => new TextDecoder().decode(files.get(file)?.bytes),
    names: () => [...files.keys()],
    login: async () => { await engine.login(USER, PASSWORD); await engine.syncNow('manual') },
    add: async (list) => { for (const item of list) files.set(item.path, { bytes: new Uint8Array(fs.readFileSync(item.from)), mtimeMs: Date.now() }); void engine.syncNow('manual') },
    sync: async () => { await engine.syncNow('manual') },
    status: async () => status(),
    stop: () => { engine.dispose(); void vite.close() },
  }
}

const app = launch(profile, front.args)
let browser = null
let phone = null
const rows = []
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"], .settings-nav button[aria-label="Sync"]').first().click()
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(USER)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await cloud.waitFor({ timeout: 60_000 })
  await sleep(1500)
  if ((await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
  await sleep(1500)
  await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => page.keyboard.press('Escape'))
  await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 10_000 })

  phone = process.env.ARRIVAL_PHONE_CP ? kotlinPhone() : await nodePhone()
  await phone.login()

  const rowShown = (file) => page.evaluate((wanted) => [...document.querySelectorAll('.file-tree__entry-button')].some((button) => button.dataset.path.normalize('NFC') === wanted.normalize('NFC')), file)
  const onDisk = (file) => [file, file.normalize('NFC'), file.normalize('NFD')].some((name) => fs.existsSync(path.join(profile.vault, name)))
  const errorOf = async () => (await phone.status().catch((error) => ({ error: String(error) }))).error ?? ''

  if (process.env.FANOTES_TEST_WINDOWS_NAMES === '1') {
    assert.equal(await page.evaluate(() => window.fanotes.platform), 'win32')
    const file = 'Wo ist der Mond?.md'
    const before = phone.names().filter((name) => name.endsWith('.md'))
    const from = path.join(picks, 'moon')
    fs.writeFileSync(from, '# Mond\n\nNacht am See\n')
    await phone.add([{ path: file, from }])
    await phone.sync()
    const row = page.locator('.file-tree__entry-button', { hasText: 'Wo ist der Mond?' }).first()
    const shot = async (name) => { if (process.env.ARRIVAL_SHOTS) await page.screenshot({ path: path.join(process.env.ARRIVAL_SHOTS, name + '.png') }) }
    try {
      await row.click({ timeout: 25000 })
      await page.locator('.cm-content', { hasText: 'Nacht am See' }).first().click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(' Neue Zeile')
      await page.keyboard.press('Control+s')
      await until(async () => { await phone.sync(); return phone.text(file).includes('Neue Zeile') }, 'Windows edit under the original name', 35000, 750)
      assert.deepEqual(phone.names().filter((name) => name.endsWith('.md')).sort(), [...before, file].sort())
      // Pins, colours and the like are shared: they name the note as every device does, and nothing of another device goes.
      const shared = (name) => JSON.parse(phone.text('.fanotes/' + name) || '{}')
      const pins = '.fanotes/tree-pins.json'
      const colors = '.fanotes/file-colors.json'
      const other = 'Nur drüben?.md'
      fs.writeFileSync(from + '.pins', JSON.stringify({ [other]: true, [file]: true }))
      fs.writeFileSync(from + '.colors', JSON.stringify({ version: 1, colors: { [other]: '#00aa00' } }))
      await phone.add([{ path: pins, from: from + '.pins' }, { path: colors, from: from + '.colors' }])
      await phone.sync()
      const pinned = (text) => page.locator('.file-tree__entry-button', { hasText: text }).first().locator('.file-tree__pin')
      await pinned('Wo ist der Mond?').waitFor({ timeout: 25000 })
      const action = async (label) => {
        await row.click({ button: 'right' })
        await page.getByRole('menuitem', { name: label, exact: true }).click()
      }
      await action('Nicht mehr oben anheften')
      await until(async () => { await phone.sync(); return !(file in shared('tree-pins.json')) }, 'unpinned everywhere', 35000, 750)
      assert.deepEqual(shared('tree-pins.json'), { [other]: true })
      // Written before the pin, whose menu entry starts the sync.
      const here = await row.getAttribute('data-path')
      await page.evaluate((path) => window.fanotes.setFileColor(path, '#aa0000'), here)
      await page.evaluate(async () => {
        const profile = await window.fanotes.readToolbarProfiles()
        await window.fanotes.writeToolbarProfiles({ ...profile, folders: { '.fnw-Fach？': { profile: 'x' } } })
      })
      // The window works with the names on this disk, the shared file with the original ones.
      assert.deepEqual(Object.keys((await page.evaluate(() => window.fanotes.readToolbarProfiles())).folders), ['.fnw-Fach？'])
      await action('Oben anheften')
      await until(async () => { await phone.sync(); return file in shared('tree-pins.json') }, 'pinned everywhere', 35000, 750)
      assert.deepEqual(shared('tree-pins.json'), { [other]: true, [file]: true })
      await until(async () => { await phone.sync(); return shared('file-colors.json').colors[file] }, 'colour under the original name', 35000, 750)
      assert.deepEqual(shared('file-colors.json').colors, { [other]: '#00aa00', [file]: '#aa0000' })
      await until(async () => { await phone.sync(); return shared('toolbar.json').folders?.['Fach?'] }, 'toolbar folder under the original name', 35000, 750)
      const seen = await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('[title],[aria-label]')].map((node) => node.title + node.getAttribute('aria-label')).join(' '))
      assert.ok(!seen.includes('.fnw'), seen.slice(Math.max(0, seen.indexOf('.fnw') - 80), seen.indexOf('.fnw') + 80))
      await shot('edited')
      await row.click({ button: 'right' })
      await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
      const input = page.locator('.file-tree__rename-input')
      assert.ok((await input.inputValue()).includes('Mond?'))
      await input.fill('Nacht: Vollmond?')
      await input.press('Enter')
      const renamed = 'Nacht: Vollmond?.md'
      await until(async () => {
        await phone.sync()
        return !phone.names().includes(file) && phone.text(renamed).includes('Neue Zeile')
      }, 'rename from the Windows sidebar', 35000, 750)
      await pinned('Nacht: Vollmond?').waitFor()
      await until(async () => { await phone.sync(); return renamed in shared('tree-pins.json') && shared('file-colors.json').colors[renamed] }, 'pin and colour follow the rename', 35000, 750)
      assert.deepEqual(shared('tree-pins.json'), { [other]: true, [renamed]: true })
      assert.deepEqual(shared('file-colors.json').colors, { [other]: '#00aa00', [renamed]: '#aa0000' })
      await shot('renamed')
      const renamedRow = page.locator('.file-tree__entry-button', { hasText: 'Nacht: Vollmond?' }).first()
      await renamedRow.click({ button: 'right' })
      await page.locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).first().click()
      await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
      await renamedRow.waitFor({ state: 'hidden' })
      await page.locator('.toast', { hasText: 'Papierkorb' }).locator('button', { hasText: 'Rückgängig' }).click()
      await renamedRow.waitFor({ state: 'visible' })
      await renamedRow.click()
      await page.locator('.cm-content', { hasText: 'Neue Zeile' }).first().waitFor()
      await phone.sync()
      assert.deepEqual(phone.names().filter((name) => name.endsWith('.md')).sort(), [...before, renamed].sort())
      await pinned('Nacht: Vollmond?').waitFor()
      for (const name of phone.names().filter((item) => item.endsWith('.json'))) assert.ok(!phone.text(name).includes('.fnw') || name.startsWith('.fanotes/page-text/'), name)
      await shot('restored')

      // Through the app's own functions: a number goes on the original name, what is written into a note names the original one.
      const small = path.join(picks, 'small')
      fs.writeFileSync(small, '# Klein\n')
      const picture = path.join(picks, 'picture.png')
      fs.writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
      await phone.add([...['End./x.md', 'Ziel/End./y.md', 'Plan~2.md', 'Wo~3.md'].map((name) => ({ path: name, from: small })), { path: 'Bild?.png', from: picture }])
      await until(async () => ['.fnw-End．/x.md', 'Ziel/.fnw-End．/y.md', '.fnw-Plan～2.md', '.fnw-Wo～3.md', '.fnw-Bild？.png'].every((name) => fs.existsSync(path.join(profile.vault, name))), 'the other names on this disk', 35000, 500)
      const call = (name, ...args) => page.evaluate(([method, values]) => window.fanotes[method](...values), [name, args])
      const texts = () => phone.names().filter((name) => name.endsWith('.md')).sort()
      const beforeMove = texts()
      const moved = await call('moveEntry', '.fnw-End．', 'Ziel')
      assert.ok(moved && fs.existsSync(path.join(profile.vault, ...String(moved.relativePath ?? moved).split('/'), 'x.md')), JSON.stringify(moved))
      const created = await call('createNote', '', 'Plan~2')
      assert.match(created.relativePath, /^\.fnw-Plan～2 2\.md$/u)
      const there = await call('moveEntry', '.fnw-Plan～2.md', 'Ziel')
      const back = await call('moveEntry', String(there.relativePath ?? there), '', undefined, 'Plan~2.md')
      assert.match(String(back.relativePath ?? back), /Plan[~～]2\.md$/u)
      await call('writeNoteLinks', '.fnw-Wo～3.md', [{ id: 'nl-1', sourcePath: '.fnw-Wo～3.md', targetPath: 'Ziel.md', page: 1, x: 0.5, y: 0.5, style: 'symbol' }])
      const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'
      const converted = await page.evaluate((text) => window.fanotes.importOfficeDocument('.fnw-Bild？.png', { pdf: new TextEncoder().encode(text) }), pdf)
      const officeSource = await call('readOfficeSource', converted.pdfPath)
      assert.deepEqual([officeSource.sourcePath, officeSource.missing], ['.fnw-Bild？.png', false])
      assert.equal((await page.evaluate(() => window.fanotes.importOfficeDocument('.fnw-Bild？.png', { lookupOnly: true }))).pdfPath, converted.pdfPath)
      const wanted = [...beforeMove.filter((name) => name !== 'End./x.md'), 'Ziel/End 2./x.md', 'Plan~2 2.md'].sort()
      await until(async () => { await phone.sync(); return JSON.stringify(texts()) === JSON.stringify(wanted) }, 'the notes are everywhere under their new names', 45000, 750)
      await until(async () => { await phone.sync(); return phone.names().some((name) => name.endsWith('.famd') && phone.text(name).includes('Bild?.png')) && phone.text('Wo~3.famd').includes('Wo~3.md') }, 'links in the notes name the original', 45000, 750)
      for (const name of phone.names()) assert.ok(!/\.fnw/u.test(name) && (name.startsWith('.fanotes/page-text/') || !phone.text(name).includes('.fnw')), name)
    } catch (error) {
      await shot('missing')
      throw error
    }
    console.log('Windows name, open and edit: ok')
  }
  if (process.env.FANOTES_TEST_WINDOWS_NAMES !== '1') {
  if (vaultFiles) {
    const note = path.join(picks, 'note')
    fs.writeFileSync(note, `# Notiz\n\n${'Text '.repeat(200)}\n`)
    await phone.add(Array.from({ length: vaultFiles }, (_, index) => ({ path: `Archiv/Notiz ${index + 1}.md`, from: note })))
    const started = Date.now()
    await until(async () => { await phone.sync(); return fs.existsSync(path.join(profile.vault, 'Archiv')) && fs.readdirSync(path.join(profile.vault, 'Archiv')).length >= vaultFiles }, 'the big vault reaches the desktop', 900_000, 2000)
    console.log(`vault of ${vaultFiles} notes on the desktop after ${Math.round((Date.now() - started) / 1000)} s`)
    await sleep(5000)
  }

  /** Adds `files` on the phone at once and waits for each one's row. `target` in seconds, null: reported only. */
  const arrive = async (label, files, target = 5) => {
    const list = files.map((item) => ({ ...item, from: item.from ?? pick(item.size, item.head) }))
    const started = Date.now()
    const disk = new Map()
    const seen = new Map()
    await phone.add(list.map(({ path: file, from }) => ({ path: file, from })))
    const opened = new Set()
    while (seen.size < list.length && Date.now() - started < GIVE_UP_MS * Math.max(1, list.reduce((sum, item) => sum + (item.size ?? 0), 0) / (60 * MB))) {
      for (const { path: file } of list) {
        if (!disk.has(file) && onDisk(file)) disk.set(file, Date.now() - started)
        if (seen.has(file)) continue
        const parts = file.split('/')
        for (let depth = 1; depth < parts.length; depth += 1) {
          const folder = parts.slice(0, depth).join('/')
          if (opened.has(folder) || !await rowShown(folder)) continue
          opened.add(folder)
          // The folder itself standing in the tree is what the user sees first; then it is opened like a user would.
          const button = page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(folder)}]`).first()
          if (await button.evaluate((node) => node.closest('[role=treeitem]')?.getAttribute('aria-expanded') !== 'true' && !node.querySelector('.lucide-folder-open'))) await button.click()
        }
        if (await rowShown(file)) seen.set(file, Date.now() - started)
      }
      await sleep(100)
    }
    for (const { path: file, size } of list) {
      const row = { label, file, size: size ?? 0, diskMs: disk.get(file) ?? null, rowMs: seen.get(file) ?? null, target }
      rows.push(row)
      const shown = (ms) => (ms === null ? 'never' : `${(ms / 1000).toFixed(1)} s`)
      console.log(`${label.padEnd(34)} ${`${((size ?? 0) / MB).toFixed(1)} MB`.padStart(9)}  disk ${shown(row.diskMs).padStart(7)}  tree ${shown(row.rowMs).padStart(7)}  ${file}${row.rowMs === null ? `  [phone: ${await errorOf()}]` : ''}`)
    }
  }

  console.log(`phone: ${phone.name}; vault: ${vaultFiles} notes`)
  const PDF = '%PDF-1.4\n'
  await arrive('PDF 100 KB', [{ path: 'Blatt.pdf', size: 100 * 1024, head: PDF }])
  await arrive('PDF 5 MB', [{ path: 'Skript.pdf', size: 5 * MB, head: PDF }])
  await arrive('file types', [
    { path: 'Aufsatz.docx', size: 300 * 1024, head: 'PK' },
    { path: 'Foto.jpg', size: 2 * MB },
    { path: 'Foto iPhone.heic', size: 2 * MB },
    { path: 'Abgabe.zip', size: 1 * MB, head: 'PK' },
    { path: 'Notizen.txt', size: 4096 },
    { path: 'LIESMICH', size: 4096 },
    { path: 'Messwerte.csv', size: 4096 },
  ])
  await arrive('names', [
    { path: 'Übung für Französisch 🎓.pdf', size: 200 * 1024, head: PDF },
    { path: 'Prüfung Älplermagronen.pdf'.normalize('NFD'), size: 200 * 1024, head: PDF },
    { path: 'Blatt (2).pdf', size: 100 * 1024, head: PDF },
  ])
  await arrive('a new folder', [{ path: 'Physik/Semester 1/Optik.pdf', size: 1 * MB, head: PDF }])
  await arrive('small beside 40 MB', [{ path: 'Film.mp4', size: 40 * MB }, { path: 'Klein nach Film.pdf', size: 50 * 1024, head: PDF }], null)
  if (full) {
    await arrive('JPG 50 MB', [{ path: 'Gross.jpg', size: 50 * MB }], null)
    await arrive('ZIP 150 MB', [{ path: 'Riesig.zip', size: 150 * MB, head: 'PK' }], null)
  }
  // A file another program puts into the vault, while something else in the app (the search, the statistics) reads the
  // tree before the watcher looked: it was taken for shown and never appeared.
  const dropped = path.join(profile.vault, 'Vom Explorer.pdf')
  fs.copyFileSync(pick(50 * 1024, PDF), dropped)
  for (let round = 0; round < 8; round += 1) {
    await page.evaluate(() => window.fanotes.getTree())
    await sleep(200)
  }
  const droppedShown = await until(() => rowShown('Vom Explorer.pdf'), 'the file shows up', 15_000).then(() => true, () => false)
  console.log(`a file put into the vault folder while the app reads the tree: ${droppedShown ? 'shown' : 'never'}`)
  if (!baseline) assert.ok(droppedShown, 'a file put into the vault folder shows up')
  if (!baseline) {
    // A click on a file FaNotes cannot show: its default app, or only the folder for a type that could be a program.
    const outside = () => (fs.existsSync(profile.external) ? fs.readFileSync(profile.external, 'utf8').split('\n') : [])
    for (const [file, how] of [['Abgabe.zip', 'open'], ['LIESMICH', 'show']]) {
      await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`).first().click()
      await until(() => outside().some((line) => line.startsWith(`${how} `) && line.endsWith(`/${file}`)), `${file}: ${how}`)
    }
    assert.ok(!outside().some((line) => line.startsWith('open ') && line.endsWith('/LIESMICH')))
  }
  if (process.env.ARRIVAL_SHOTS) await page.screenshot({ path: path.join(process.env.ARRIVAL_SHOTS, 'tree.png') })
  if (!baseline) {
    const late = rows.filter((row) => row.rowMs === null || (row.target && row.rowMs > row.target * 1000 * (process.env.CI ? 2 : 1)))
    assert.deepEqual(late, [], 'every file stands in the tree in time')
  }
  console.log('sync arrival (desktop): ok')
  }
} finally {
  phone?.stop()
  await stop(app, browser)
  await front.stop()
  await site.stop()
  profile.dispose()
}
process.exit(0)
