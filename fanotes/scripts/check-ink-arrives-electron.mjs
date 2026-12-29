// A stroke of another device that is in the file comes to the open page too, whatever goes wrong once on the way. The change is
// reported a single time; before December 2026 the page stayed as it was until the note was opened again when, just then,
//   tree     the list of the files could not be read
//   text     the text of the note could not be read
//   load     another load of the page began
//   typed    text typed here was not saved yet; `both`: and the other device had changed the text as well
//   pdf      as `text`, on a PDF
//   opening  the note was just being opened: its page had been read before the change; `back`: left and opened again meanwhile
//   split    the note is in the second column
//   changed  the board cannot take the page (an old stroke was changed) and the change is reported again while the board is made anew
// Also: a stroke drawn here at that moment stays (pen, penlate), ink that cannot be read for a while leaves the page as it is and never
// shows in another note (other), and a note that is gone is not asked for without end (gone).
// Real Electron under Xvfb, temp profile, synthetic notes; what fails or is slow is planted in the main process. Needs `vite build`
// (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE).   ARRIVES_ONLY=tree,text  only these
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink arrives electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')

const require = createRequire(import.meta.url)
const { parseFamd, serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const startedAt = Date.now()
const only = new Set((process.env.ARRIVES_ONLY || '').split(',').filter(Boolean))
const AT = '2026-11-01T08:00:00.000Z'
const THEIRS = '#16a34a'
const line = (id, y, color = '#1d3557') => ({ id, color, baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.03 * k, y, t: k * 8, pressure: 0.5 })) })
const famdOf = (text, strokes, at = AT) => serializeFamd(text, { ...emptyFamdPayload(), updatedAt: at, paperStyle: 'plain', ink: { schemaVersion: 1, title: 'Handschrift', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: at, strokes } })

const NAMES = ['Baum', 'Text', 'Laden', 'Getippt', 'Beide', 'Oeffnen', 'Zurueck', 'Spalte', 'Feder', 'Spaet', 'Fremd', 'Weg', 'Anders']
const textOf = (name) => `# ${name}\n\nHier steht ${name}.\n\n<!-- fanotes-ink:ink-${name.toLowerCase()} -->\n`
const profile = createProfile('ink-arrives-', { shapeSnapSensitivity: 0, autosaveDelay: 2500 })
const at = (name) => path.join(profile.vault, name)
fs.writeFileSync(at('Anfang.md'), '# Anfang\n\nHier beginnt es.\n')
for (const name of NAMES) {
  fs.writeFileSync(at(`${name}.md`), textOf(name))
  fs.writeFileSync(at(`${name}.famd`), famdOf(textOf(name), [line(`alt-${name}`, 0.5)]))
}
fs.writeFileSync(at('Skript.pdf'), makePdf(['[0 0 595 842]'], 'Skript'))
fs.writeFileSync(at('Skript.famd'), famdOf('', [line('alt-Skript', 0.5)]))

const inspectPort = 20_900 + Math.floor(Math.random() * 90)
const app = launch(profile, [`--inspect=${inspectPort}`])
let browser = null
let inspector = null
const inMain = async (expression) => {
  if (!inspector) {
    const targets = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
    inspector = new WebSocket(targets[0].webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { inspector.onopen = resolve; inspector.onerror = reject })
  }
  const answer = await new Promise((resolve) => { inspector.onmessage = (message) => resolve(JSON.parse(message.data)); inspector.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })) })
  if (answer.result?.exceptionDetails) throw new Error(`in the main process: ${JSON.stringify(answer.result.exceptionDetails).slice(0, 400)}`)
  return answer.result?.result?.value
}
/** Every read of the app goes through here. A rule: `{ channel, note, how: 'fail' | 'late', ms, times, after }` (`late`: read now, answered later; `after`: so many reads go by before). */
const plant = () => inMain(`(() => {
  const handlers = process.mainModule.require('electron').ipcMain._invokeHandlers
  globalThis.rules = []
  globalThis.asked = {}
  for (const channel of ['fanotes:get-tree', 'fanotes:read-file', 'fanotes:read-famd-ink', 'fanotes:read-note-companion']) {
    const plain = handlers.get(channel)
    handlers.set(channel, async (event, ...args) => {
      const key = channel + ' ' + (typeof args[0] === 'string' ? args[0] : '')
      globalThis.asked[key] = (globalThis.asked[key] ?? 0) + 1
      const rule = globalThis.rules.find((one) => one.times > 0 && one.channel === channel && (!one.note || String(args[0]).startsWith(one.note + '.')) && !(one.after > 0 && one.after--))
      if (!rule) return plain(event, ...args)
      rule.times -= 1
      rule.met = (rule.met ?? 0) + 1
      if (rule.how === 'fail') throw new Error('EBUSY: resource busy or locked')
      const answer = await plain(event, ...args)
      await new Promise((resolve) => setTimeout(resolve, rule.ms))
      return answer
    })
  }
  return true
})()`)
const rules = (list) => inMain(`globalThis.rules = ${JSON.stringify(list.map((rule) => ({ times: 1, ...rule })))}; true`)
const met = () => inMain('globalThis.rules.reduce((sum, rule) => sum + (rule.met ?? 0), 0)')
const asked = (key) => inMain(`globalThis.asked[${JSON.stringify(key)}] ?? 0`)

const end = async () => { inspector?.close(); await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('ink arrives electron: timed out'); await end(); process.exit(1) }, 280_000).unref()
let broken = null
try {
  const opened = await connect(app)
  browser = opened.browser
  const { page } = opened
  page.setDefaultTimeout(15_000)
  await dismissNotices(page)
  await page.evaluate(() => { window.__beautifyTest = true; window.__inkExternalTrace = [] })
  await plant()
  const cdp = await page.context().newCDPSession(page)
  const onBoard = () => page.evaluate(() => (window.__beautifyStrokes?.() ?? []).map((stroke) => stroke.id ?? 'own'))
  const inFile = (name) => (parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8')).payload?.ink?.strokes ?? []).map((stroke) => stroke.id ?? 'own')
  const has = async (wanted, ms = 12_000) => until(async () => { const ids = await onBoard(); return wanted.every((id) => ids.includes(id)) }, 'the strokes', ms, 100).then(() => true, () => false)
  const says = async (name) => `board ${JSON.stringify(await onBoard())}, file ${JSON.stringify(inFile(name))}, ${JSON.stringify(await page.evaluate(() => window.__inkExternalTrace.slice(-5)))}`
  const open = async (name) => { await openFile(page, name); await until(async () => (await onBoard()).join() === `alt-${name}`, `the page of ${name}`, 30_000, 100); await sleep(700) }
  /** The other device: its page is renamed into place, as the sync does. */
  const write = (name, extra = [`neu-${name}`], text = textOf(name)) => {
    const next = path.join(profile.temporary, 'arriving')
    const now = parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8'))
    // The page box stays the one the strokes are fractions of: this app may have saved the page since.
    const ink = { ...now.payload.ink, updatedAt: '2026-12-01T08:00:00.000Z', strokes: [...now.payload.ink.strokes, ...extra.map((id, k) => line(id, 0.6 + k * 0.05, THEIRS))] }
    fs.writeFileSync(next, serializeFamd(name === 'Skript' ? '' : text, { ...now.payload, updatedAt: '2026-12-01T08:00:00.000Z', ink }))
    fs.renameSync(next, at(`${name}.famd`))
  }
  const report = (...written) => page.evaluate((list) => { window.__injectRemoteChange({ written: list, removed: [] }) }, written)
  // The app opens the first note by itself; that one has no ink to look at.
  await openFile(page, 'Anfang')
  await sleep(1500)
  const scene = async (label, run) => {
    if (only.size && !only.has(label)) return
    try { await run() } catch (error) { ok(`${label}: ${String(error?.message ?? error).split('\n')[0]}`, false) }
    await rules([])
  }
  /** Something fails once while the change is taken. */
  const once = (label, name, rule, what) => scene(label, async () => {
    await open(name)
    await rules([rule])
    write(name)
    await report(`${name}.famd`)
    const there = await has([`neu-${name}`, `alt-${name}`])
    ok(`${label}: ${what}, and the stroke comes to the open page`, there && await met() === 1, `planted ${await met()} times; ${await says(name)}`)
  })

  await once('tree', 'Baum', { channel: 'fanotes:get-tree', how: 'fail' }, 'the files could not be listed')
  await once('text', 'Text', { channel: 'fanotes:read-file', note: 'Text', how: 'fail' }, 'the text could not be read')
  await scene('load', async () => {
    await open('Laden')
    await rules([{ channel: 'fanotes:read-famd-ink', note: 'Laden', how: 'late', ms: 1200 }])
    write('Laden')
    await report('Laden.famd')
    await until(async () => await met() === 1, 'the page is read', 8000, 50)
    await page.evaluate(() => window.__injectOtherLoad())
    ok('load: another load began, and the stroke comes to the open page', await has(['neu-Laden', 'alt-Laden']), await says('Laden'))
  })
  const type = async (text) => { await page.locator('.cm-content').first().click({ position: { x: 60, y: 60 } }); await page.keyboard.press('Control+End'); await page.keyboard.type(text) }
  await scene('typed', async () => {
    await open('Getippt')
    await type(' von mir')
    write('Getippt')
    await report('Getippt.famd')
    ok('typed: text was typed and not saved, and the stroke comes to the open page', await has(['neu-Getippt', 'alt-Getippt']), await says('Getippt'))
    const kept = await until(() => fs.readFileSync(at('Getippt.md'), 'utf8').includes('von mir'), 'the typed text is saved', 10_000).then(() => true, () => false)
    ok('typed: the typed text is on the page and in the file', kept && (await page.locator('.cm-content').first().innerText()).includes('von mir'))
  })
  await scene('both', async () => {
    await open('Beide')
    await type(' von mir')
    const text = textOf('Beide').replace('# Beide', '# Beide von dort')
    fs.writeFileSync(at('Beide.md'), text)
    write('Beide', ['neu-Beide'], text)
    await report('Beide.md', 'Beide.famd')
    ok('both: the text changed on both sides, and the stroke comes to the open page', await has(['neu-Beide', 'alt-Beide']), await says('Beide'))
    const both = await until(() => { const now = fs.readFileSync(at('Beide.md'), 'utf8'); return now.includes('von mir') && now.includes('von dort') }, 'both texts', 10_000).then(() => true, () => false)
    ok('both: both texts are in the file', both, JSON.stringify(fs.readFileSync(at('Beide.md'), 'utf8')))
  })
  await scene('opening', async () => {
    await openFile(page, 'Anfang')
    await sleep(800)
    // Everything of the note is read before the change and answered after it.
    await rules(['fanotes:read-famd-ink', 'fanotes:read-note-companion'].map((channel) => ({ channel, note: 'Oeffnen', how: 'late', ms: 1500 })))
    const clicked = openFile(page, 'Oeffnen')
    await until(async () => await met() > 0, 'the page is read', 8000, 20)
    write('Oeffnen')
    await report('Oeffnen.famd')
    await clicked
    ok('opening: the page was read before the change, and the stroke comes all the same', await has(['neu-Oeffnen', 'alt-Oeffnen']), await says('Oeffnen'))
  })
  await scene('back', async () => {
    await open('Zurueck')
    await rules([{ channel: 'fanotes:read-famd-ink', note: 'Zurueck', how: 'late', ms: 1200 }])
    write('Zurueck')
    await report('Zurueck.famd')
    await openFile(page, 'Anfang')
    await sleep(400)
    await openFile(page, 'Zurueck')
    ok('back: left and opened again meanwhile, the stroke is there', await has(['neu-Zurueck', 'alt-Zurueck']), await says('Zurueck'))
  })

  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.4 })
  const penOn = async () => {
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.waitForSelector('.lw-drawing-board.is-input-active')
    await page.locator('button[data-ink-tool="write"]').first().click()
    await sleep(800)
  }
  /** One stroke; `during` runs while the pen is down and moves on. */
  const draw = async (row, during) => {
    const view = await page.locator('.unified-note-view').first().boundingBox()
    const [x, y] = [view.x + 180, view.y + 230 + row * 40]
    await pen('mousePressed', x, y)
    for (let k = 1; k <= 10; k += 1) { await pen('mouseMoved', x + k * 10, y + (k % 3) * 4); await sleep(12) }
    if (during) {
      let done = false
      const work = during().finally(() => { done = true })
      for (let k = 0; !done; k += 1) { await pen('mouseMoved', x + 100 + (k % 2 ? 20 : -20), y + 10 + (k % 3) * 6); await sleep(40) }
      await work
    }
    await pen('mouseReleased', x + 130, y)
  }
  const drawnAnd = async (label, name, own) => {
    const there = await has([`neu-${name}`, `alt-${name}`, 'own'])
    const saved = await until(() => { const ids = inFile(name); return ids.length === own + 2 && ids.includes(`neu-${name}`) }, 'both in the file', 15_000).then(() => true, () => false)
    const ids = await onBoard()
    ok(`${label}: what was drawn and what arrived are on the page and in the file, once each`, there && saved && ids.length === own + 2, await says(name))
  }
  await scene('pen', async () => {
    await open('Feder')
    await penOn()
    await draw(0, async () => { write('Feder'); await report('Feder.famd'); await sleep(1500) })
    await drawnAnd('pen', 'Feder', 1)
  })
  await scene('penlate', async () => {
    await open('Spaet')
    await penOn()
    // The page is read while no pen is down, and a stroke is drawn before the answer.
    await rules([{ channel: 'fanotes:read-famd-ink', note: 'Spaet', how: 'late', ms: 1200 }])
    write('Spaet')
    await report('Spaet.famd')
    await until(async () => await met() === 1, 'the page is read', 8000, 50)
    await draw(0)
    await drawnAnd('penlate', 'Spaet', 1)
  })
  const keyboard = async () => { if (await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Tastatur"]').first().click(); await sleep(500) }

  await scene('other', async () => {
    await open('Fremd')
    await keyboard()
    await rules([{ channel: 'fanotes:read-famd-ink', note: 'Fremd', how: 'fail', times: 1000 }, { channel: 'fanotes:read-note-companion', note: 'Fremd', how: 'fail', times: 1000 }])
    write('Fremd')
    await report('Fremd.famd')
    await sleep(2500)
    ok('other: ink that cannot be read leaves the page as it is', (await onBoard()).join() === 'alt-Fremd', await says('Fremd'))
    await openFile(page, 'Anfang')
    await until(() => page.evaluate(() => document.querySelector('.paper-view')?.textContent.includes('Hier beginnt es.')), 'Anfang is shown', 15_000)
    await rules([])
    await sleep(2500)
    ok('other: and never shows in another note', (await onBoard()).length === 0, JSON.stringify(await onBoard()))
    await openFile(page, 'Fremd')
    ok('other: the note itself has it when it is opened again', await has(['neu-Fremd', 'alt-Fremd']), await says('Fremd'))
  })
  await scene('gone', async () => {
    await open('Weg')
    await rules([{ channel: 'fanotes:read-famd-ink', note: 'Weg', how: 'fail', times: 1000 }])
    write('Weg')
    await report('Weg.famd')
    await until(async () => await met() > 1, 'the page is asked for again', 8000)
    fs.rmSync(at('Weg.famd'))
    fs.rmSync(at('Weg.md'))
    await rules([])
    await sleep(9000)
    const before = await asked('fanotes:read-famd-ink Weg.md')
    await sleep(4000)
    ok('gone: a note that was deleted elsewhere is not asked for without end', await asked('fanotes:read-famd-ink Weg.md') === before, `${before}, then ${await asked('fanotes:read-famd-ink Weg.md')}`)
    ok('gone: its page is not emptied', (await onBoard()).join() === 'alt-Weg', JSON.stringify(await onBoard()))
  })
  await scene('pdf', async () => {
    await openFile(page, 'Skript')
    await waitPdfRendered(page)
    await until(async () => (await onBoard()).join() === 'alt-Skript', 'the page of the PDF', 30_000)
    await sleep(700)
    await rules([{ channel: 'fanotes:read-file', note: 'Skript', how: 'fail' }])
    write('Skript')
    await report('Skript.famd')
    ok('pdf: the text could not be read, and the stroke comes to the open PDF', await has(['neu-Skript', 'alt-Skript']) && await met() === 1, `planted ${await met()} times; ${await says('Skript')}`)
  })
  await scene('changed', async () => {
    await open('Anders')
    await rules([{ channel: 'fanotes:read-famd-ink', note: 'Anders', how: 'late', ms: 1500, after: 1 }])
    const next = path.join(profile.temporary, 'arriving')
    const now = parseFamd(fs.readFileSync(at('Anders.famd'), 'utf8'))
    fs.writeFileSync(next, serializeFamd(textOf('Anders'), { ...now.payload, updatedAt: '2026-12-01T08:00:00.000Z', ink: { ...now.payload.ink, updatedAt: '2026-12-01T08:00:00.000Z', strokes: [line('anders-Anders', 0.5, THEIRS)] } }))
    fs.renameSync(next, at('Anders.famd'))
    await report('Anders.famd')
    await until(async () => await met() === 1, 'the page is read for a new board', 8000, 30)
    await report('Anders.famd')
    const there = await until(async () => (await onBoard()).join() === 'anders-Anders', 'the changed page', 12_000, 100).then(() => true, () => false)
    ok('changed: a page the open board cannot take is shown, also when it is reported again meanwhile', there && await met() === 1, `late ${await met()} times; ${await says('Anders')}`)
  })
  await scene('split', async () => {
    await openFile(page, 'Anfang')
    await sleep(500)
    await page.locator('.file-tree__row[data-path="Spalte.md"], .file-tree__entry-button[data-path="Spalte.md"]').first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Rechts öffnen' }).first().click()
    await page.locator('.split-pane-head strong', { hasText: 'Spalte' }).waitFor()
    /** Green pixels in the second column: the other device writes in green. */
    const green = () => page.evaluate(() => [...document.querySelectorAll('.unified-note-view:not(.is-main-pane) canvas')].reduce((sum, canvas) => {
      if (!canvas.width || !canvas.height) return sum
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      let found = 0
      for (let k = 0; k < data.length; k += 4) if (data[k + 3] > 200 && data[k + 1] > 140 && data[k] < 60) found += 1
      return sum + found
    }, 0))
    await sleep(1500)
    const before = await green()
    await rules([{ channel: 'fanotes:read-famd-ink', note: 'Spalte', how: 'fail' }])
    write('Spalte')
    await report('Spalte.famd')
    const shown = await until(async () => await green() > 100, 'the stroke in the second column', 12_000).then(() => true, () => false)
    ok('split: the stroke comes to the second column', before === 0 && shown, `${before} green pixels, then ${await green()}`)
  })
} catch (error) {
  broken = error
} finally {
  await end()
}
if (broken) { console.error(broken); process.exit(1) }
console.log(`ink arrives electron: ${count() - failed()} of ${count()} ok, ${Math.round((Date.now() - startedAt) / 1000)} s`)
process.exit(failed() ? 1 : 0)
