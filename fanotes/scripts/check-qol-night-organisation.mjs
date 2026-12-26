// Night QoL round "organisation": move-to dialog targets, Inbox quick capture, tag counts, and the wiring in the app.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { createServer } from 'vite'
import { connectApp } from './lib/connect-app.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(join(root, file), 'utf8')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { moveTargets, filterMoveTargets, formatCaptureEntry, appendCapture, tagCounts } = await server.ssrLoadModule('/src/lib/organise.ts')
  const f = (relativePath, children = []) => ({ kind: 'folder', relativePath, children })
  const n = (relativePath) => ({ kind: 'file', relativePath })
  const tree = [f('Mathe', [f('Mathe/Algebra'), n('Mathe/a.md')]), f('Bio'), n('x.md')]

  // targets: root first, no self/descendants, current parent flagged
  let targets = moveTargets(tree, ['Mathe'])
  assert.deepEqual(targets.map((t) => t.path), ['', 'Bio'], 'a folder cannot move into itself or its children')
  assert.equal(targets[0].current, true, 'a top-level folder is already in the root')
  targets = moveTargets(tree, ['Mathe/a.md'])
  assert.deepEqual(targets.map((t) => t.path), ['', 'Mathe', 'Mathe/Algebra', 'Bio'])
  assert.equal(targets.find((t) => t.path === 'Mathe').current, true)
  assert.equal(targets.find((t) => t.path === 'Bio').current, false)
  assert.equal(moveTargets(tree, ['Mathe/a.md', 'x.md']).some((t) => t.current), false, 'mixed parents: nothing is "already here"')

  // search: all words, name matches first, root hidden while searching
  const all = moveTargets(tree, ['x.md'])
  assert.deepEqual(filterMoveTargets(all, 'alg').map((t) => t.path), ['Mathe/Algebra'])
  assert.deepEqual(filterMoveTargets(all, 'mathe alg').map((t) => t.path), ['Mathe/Algebra'])
  assert.deepEqual(filterMoveTargets(all, 'zzz'), [])
  assert.deepEqual(filterMoveTargets(all, 'a').map((t) => t.path)[0], 'Algebra' === '' ? '' : 'Mathe/Algebra', 'name prefix beats path match')
  assert.equal(filterMoveTargets(all, '').length, all.length)

  // capture
  const when = new Date(2026, 10, 29, 7, 5)
  assert.equal(formatCaptureEntry('  \n Vokabeln lernen \n', when), '- [ ] Vokabeln lernen _(29.11. 07:05)_')
  assert.equal(formatCaptureEntry('a\n\nb', when), '- [ ] a _(29.11. 07:05)_\n  b')
  assert.equal(formatCaptureEntry('   ', when), null)
  assert.equal(appendCapture('', '- [ ] x', 'Inbox'), '# Inbox\n\n- [ ] x\n')
  assert.equal(appendCapture('# Inbox\n\n- [ ] a\n\n\n', '- [ ] b', 'Inbox'), '# Inbox\n\n- [ ] a\n- [ ] b\n')

  // tag counts
  assert.deepEqual(tagCounts({ 'a.md': ['mathe', 'test'], 'b.md': ['mathe', 'mathe'], 'c.md': ['bio'] }), [
    { tag: 'mathe', count: 2 }, { tag: 'bio', count: 1 }, { tag: 'test', count: 1 },
  ])

  // wiring
  const app = read('src/App.tsx')
  const tree2 = read('src/components/FileTree.tsx')
  assert.match(app, /onMoveTo: openMoveTo,/u)
  assert.match(app, /<MoveToDialog/u)
  assert.match(app, /<QuickCaptureDialog/u)
  assert.match(app, /event\.shiftKey && !event\.altKey && (?:event\.key\.toLowerCase\(\)|letterKey) === 'n'/u, 'Ctrl+Shift+N opens the quick capture')
  assert.match(app, /id: 'move-note'/u)
  assert.match(app, /id: 'quick-capture'/u)
  assert.match(tree2, /onMoveTo\(\[\.\.\.selected\]\)/u, 'the multi-selection bar can move too')
  const en = JSON.parse(read('resources/i18n/en.json'))
  for (const key of ['Verschieben nach …', 'Zum Posteingang hinzugefügt.', 'Notiz verschieben nach …']) assert.ok(en[key], `en.json has ${key}`)
  console.log('qol night organisation: checks passed')
} finally {
  await server.close()
}

// ---- Part 2: the real desktop app (FANOTES_QOL_ORG_DESKTOP=1, needs `vite build`, xvfb-run, PLAYWRIGHT_CORE) ----------
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_QOL_ORG_DESKTOP === '1' && fs.existsSync(join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) {
  console.log('qol night organisation: desktop part skipped')
  process.exit(process.env.FANOTES_QOL_ORG_DESKTOP === '1' ? 77 : 0)
}
const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = fs.mkdtempSync(join(process.env.TMPDIR || os.tmpdir(), 'fanotes-qol-org-'))
process.on('exit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* best effort */ } })
const home = join(temporary, 'home'), configHome = join(temporary, 'config'), runtime = join(temporary, 'runtime')
const vault = join(home, 'Notizen'), userData = join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData, join(vault, 'Mathe'), join(vault, 'Biologie')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.writeFileSync(join(vault, 'Alpha.md'), '# Alpha\n\n#mathe #test\n')
fs.writeFileSync(join(vault, 'Beta.md'), '# Beta\n\n#mathe\n')
fs.writeFileSync(join(userData, 'config.json'), `${JSON.stringify({
  version: 3, vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })
const shots = process.env.FANOTES_QOL_ORG_SHOTS || ''
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const port = 19_900 + Math.floor(Math.random() * 90)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
let browser = null
let failed = false
const ok = (name, pass, detail = '') => { if (!pass) failed = true; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 200)}` : ''}`) }
try {
  const deadline = Date.now() + 60_000
  while (!browser && Date.now() < deadline) {
    try { browser = await connectApp(chromium, port) } catch { await pause(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited: ${output.slice(-400)}`)
  }
  assert.ok(browser, 'no debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await pause(250)
  }
  assert.ok(page, 'no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const diagnostics = page.getByRole('button', { name: 'OK', exact: true })
  if (await diagnostics.isVisible().catch(() => false)) await diagnostics.click()
  const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }

  // No tag chip strip in the sidebar; `#tag` in the search filters the tree instead.
  const rowNames = async () => (await page.locator('.file-tree__entry-button').allInnerTexts()).map((text) => text.trim())
  ok('the sidebar has no tag chip strip', (await page.locator('.tag-filter').count()) === 0)
  const search = page.getByRole('textbox', { name: 'Im ganzen Vault suchen' })
  await search.fill('#tes')
  await pause(1200)
  const partial = await rowNames()
  ok('a half-typed #tes keeps the tree (normal search)', partial.length >= 2 && partial.some((name) => /Beta/u.test(name)), partial.join(' | '))
  await search.fill('#test')
  await page.waitForFunction(() => document.querySelectorAll('.file-tree__entry-button').length > 0 && ![...document.querySelectorAll('.file-tree__entry-button')].some((el) => /Beta/u.test(el.textContent ?? '')), null, { timeout: 20_000 }).catch(() => undefined)
  const filtered = await rowNames()
  ok('#tag in the search filters the tree to the tagged notes', filtered.some((name) => /Alpha/u.test(name)) && !filtered.some((name) => /Beta/u.test(name)), filtered.join(' | '))
  await page.locator('.search-clear').click()
  await page.waitForFunction(() => [...document.querySelectorAll('.file-tree__entry-button')].some((el) => /Beta/u.test(el.textContent ?? '')), null, { timeout: 10_000 }).catch(() => undefined)
  ok('clearing the search shows all notes again', (await rowNames()).some((name) => /Beta/u.test(name)))

  // Move to ... from the context menu.
  await page.locator('.file-tree__entry-button', { hasText: 'Alpha' }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Verschieben nach/u }).click()
  const dialog = page.locator('.move-to-dialog')
  await dialog.waitFor({ timeout: 10_000 })
  ok('the dialog lists the folders', (await dialog.locator('li[role=option]').count()) >= 3)
  await shot('move-to-dialog')
  await page.keyboard.type('bio')
  ok('typing filters the folders', (await dialog.locator('li[role=option]').count()) === 1)
  await page.keyboard.press('Enter')
  await pause(1500)
  ok('Enter moves the note into the folder', fs.existsSync(join(vault, 'Biologie', 'Alpha.md')) && !fs.existsSync(join(vault, 'Alpha.md')))

  // Quick capture creates and then extends the Inbox.
  await page.keyboard.press('Escape')
  await page.locator('body').click({ position: { x: 700, y: 500 } }).catch(() => undefined)
  await page.keyboard.press('Control+Shift+N')
  const capture = page.locator('.quick-capture textarea')
  await capture.waitFor({ timeout: 10_000 })
  await capture.fill('Vokabeln Unit 4 lernen')
  await shot('quick-capture')
  await page.keyboard.press('Control+Enter')
  await pause(1500)
  const inbox = () => fs.readFileSync(join(vault, 'Inbox.md'), 'utf8')
  ok('first capture creates Inbox.md', fs.existsSync(join(vault, 'Inbox.md')) && /^# Inbox\n\n- \[ \] Vokabeln Unit 4 lernen _\(/u.test(inbox()), fs.existsSync(join(vault, 'Inbox.md')) ? inbox() : 'missing')
  await page.keyboard.press('Control+Shift+N')
  await page.locator('.quick-capture textarea').fill('Zweiter Gedanke')
  await page.keyboard.press('Control+Enter')
  await pause(1500)
  ok('second capture appends', (inbox().match(/- \[ \]/gu) ?? []).length === 2, inbox())
} finally {
  try { await browser?.close() } catch { /* ignore */ }
  try { process.kill(-child.pid) } catch { /* gone */ }
}
if (failed) { console.log(output.slice(-600)); process.exit(1) }
console.log('qol night organisation: desktop checks passed')
