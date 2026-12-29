// Another program (a cloud folder's client, an editor, FaNotes on another computer with the same network folder) writes a note at
// nearly the same moment as the app: after the app's last look at the file, before the file is replaced. In the real app, over the calls
// the window makes; the save is held at that moment.
//   a save that knows its version is refused; one that knows none puts the other text into the history first
//   the same with a `.famd` alone, a note of its own: a version only when its text is another one, not for new ink
//   during 200 saves another program lists the folder all the time and always finds the note (electron/replace-read.cjs)
//   the drive refuses the last step of a save: the save says so, the note is as before, nothing is left behind, and the next one works
//   a `.famd` saved by itself keeps the `.md` beside it alike: not over a text of another program, and in turn with a save of the `.md`
// Run: node scripts/check-other-programs-electron.mjs
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'
import { holdNoteWrite } from './lib/hold-note-write.mjs'

const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !process.env.DISPLAY && !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`other programs electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('other programs electron: skipped (no playwright-core)'); process.exit(77) }

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { noteTextFingerprint } = await import('../electron/noteTextMark.mjs')
const { ok, failed, count } = createReporter()
const AT = '2026-11-01T00:00:00.000Z'
const line = (y) => ({ color: '#202333', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 12 }, (_, k) => ({ x: 0.1 + k / 100, y, t: k * 8, pressure: 0.5 })) })
const ink = { schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [line(0.1), line(0.2)] }
const textOf = (name, more = '') => `# ${name}\n\nText\n${more}`
const profile = createProfile('other-programs-', {})
const file = (name) => path.join(profile.vault, name)
const read = (name) => fs.readFileSync(file(name), 'utf8')
const put = (name, text) => { const temporary = path.join(profile.temporary, 'fremd.new'); fs.writeFileSync(temporary, text); fs.renameSync(temporary, file(name)) }
for (const name of ['Bekannt', 'Unbekannt', 'Immer']) fs.writeFileSync(file(`${name}.md`), textOf(name))
for (const name of ['Gleich', 'Anders', 'Lücke', 'Reihe', 'Fehler']) {
  fs.writeFileSync(file(`${name}.md`), textOf(name))
  fs.writeFileSync(file(`${name}.famd`), serializeFamd(textOf(name), { ...emptyFamdPayload(AT), ink }))
}
for (const name of ['Allein', 'Tinte', 'Dasselbe']) fs.writeFileSync(file(`${name}.famd`), serializeFamd(textOf(name), { ...emptyFamdPayload(AT), ink }))
fs.writeFileSync(file('Gleich.md'), textOf('Gleich').replaceAll('\n', '\r\n'))
fs.writeFileSync(file('Anders.md'), textOf('Anders', '\nvon einem anderen Programm\n'))
/** Every text the version history holds. */
const history = () => { const folder = file('.fanotes/history'); return fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).map((name) => path.join(folder, String(name))).filter((name) => /\.(?:md|famd)$/u.test(name)).map((name) => fs.readFileSync(name, 'utf8')) : [] }

const held = holdNoteWrite(profile)
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim()
process.env.FANOTES_TEST_INK_WRITES = '1'
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page: view } = connected
  await dismissNotices(view)
  const save = (name, text, known) => {
    const state = { done: false }
    const run = view.evaluate(([target, content, guard]) => window.fanotes.writeFile(target, content, ...(guard ? [guard] : [])).then(() => 'saved', (error) => String(error?.message ?? error)), [name, text, known === undefined ? null : { expect: [noteTextFingerprint(known)] }])
    state.end = Promise.race([run, sleep(20_000).then(() => 'still running')]).then((said) => { state.done = true; return said })
    return state
  }

  held.arm('Bekannt.md', 'gap')
  const first = save('Bekannt.md', textOf('Bekannt', '\nhier\n'), textOf('Bekannt'))
  await held.reached()
  put('Bekannt.md', textOf('Bekannt', '\nfremd\n'))
  held.release()
  const refused = await first.end
  ok('another text after the last look at the file: the save is refused and that text stays', /NOTE_STALE/u.test(refused) && read('Bekannt.md') === textOf('Bekannt', '\nfremd\n'), refused)

  held.arm('Unbekannt.md', 'gap')
  const second = save('Unbekannt.md', textOf('Unbekannt', '\nhier\n'))
  await held.reached()
  put('Unbekannt.md', textOf('Unbekannt', '\nfremd\n'))
  held.release()
  const answer = await second.end
  ok('the same with a save that knows no version: written, the other text is in the history', answer === 'saved' && read('Unbekannt.md') === textOf('Unbekannt', '\nhier\n') && history().some((text) => text === textOf('Unbekannt', '\nfremd\n')), `${answer}, ${history().length} versions`)

  // Which text or ink another program puts there, and how often that text is in the history then.
  const FOREIGN = [
    ['Allein', 'another text', { text: '\nfremd\n', strokes: 2 }, 1],
    ['Tinte', 'the same text with one more stroke', { text: '', strokes: 3 }, 0],
    ['Dasselbe', 'the text that is being saved', { text: '\nhier\n', strokes: 2 }, 0],
  ]
  for (const [name, what, there, wanted] of FOREIGN) {
    const [before, foreign] = [history().length, textOf(name, there.text).trimEnd()]
    held.arm(`${name}.famd`, 'gap')
    const run = save(`${name}.famd`, textOf(name, '\nhier\n'))
    await held.reached()
    // The version every first save of a note makes.
    const made = history().length - before
    put(`${name}.famd`, serializeFamd(foreign, { ...emptyFamdPayload(AT), ink: { ...ink, strokes: [line(0.1), line(0.2), line(0.3)].slice(0, there.strokes) } }))
    held.release()
    const said = await run.end
    const now = parseFamd(read(`${name}.famd`))
    const kept = history().slice()
    ok(`a .famd alone, and another program writes ${what}: saved with the ink that is there`, said === 'saved' && now.markdown.trimEnd() === textOf(name, '\nhier\n').trimEnd() && now.payload.ink.strokes.length === there.strokes, `${said}, ${now.payload.ink.strokes.length} strokes`)
    ok(`${wanted ? 'that text is in the history, once' : 'no version is made for it'} (${what})`, kept.length - before - made === wanted && (!wanted || kept.filter((text) => parseFamd(text).markdown.trimEnd() === foreign).length === 1), `${kept.length - before - made} more versions`)
  }

  const [failing, untouched] = [path.join(profile.configHome, 'ink-writes.json'), read('Fehler.famd')]
  fs.writeFileSync(failing, JSON.stringify({ fail: true }))
  const failure = await save('Fehler.famd', textOf('Fehler', '\nneu\n')).end
  const [reached, after, rest] = [fs.existsSync(path.join(profile.configHome, 'ink-failed.log')), read('Fehler.famd'), fs.readdirSync(profile.vault).filter((name) => name.endsWith('.tmp'))]
  fs.rmSync(failing)
  ok('the drive refuses the last step of a save: the save fails, the note is as before, nothing is left behind', reached && /EIO/u.test(failure) && after === untouched && !rest.length, JSON.stringify([reached, failure, after === untouched, rest]))
  const next = await save('Fehler.famd', textOf('Fehler', '\nneu\n')).end
  ok('and the next save works', next === 'saved' && parseFamd(read('Fehler.famd')).markdown.includes('neu'), next)

  // A cloud folder's client that lists the folder at the wrong moment takes a missing name for a deleted note.
  const lister = spawn(process.execPath, ['-e', `
    const fs = require('node:fs')
    let listed = 0, missing = 0, end = false
    process.on('message', () => { end = true })
    process.send('ready')
    const round = () => {
      for (let k = 0; k < 50; k += 1) { listed += 1; if (!fs.readdirSync(process.argv[1]).includes('Immer.md')) missing += 1 }
      if (end) process.send({ listed, missing }, () => process.exit())
      else setImmediate(round)
    }
    round()
  `, profile.vault], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  try {
    const message = () => new Promise((resolve, reject) => { lister.once('message', resolve); lister.once('exit', () => reject(new Error('the listing program ended'))) })
    await message()
    const failures = await view.evaluate(async (text) => {
      const said = []
      for (let k = 1; k <= 200; k += 1) await window.fanotes.writeFile('Immer.md', `${text}\nFassung ${k}\n`).catch((error) => said.push(String(error?.message ?? error)))
      return said
    }, textOf('Immer'))
    lister.send('end')
    const { listed, missing } = await message()
    ok('200 saves: a program that lists the folder all the time always finds the note', !failures.length && listed > 1000 && missing === 0 && read('Immer.md') === textOf('Immer', '\nFassung 200\n'), `missing in ${missing} of ${listed} listings, ${failures.length} saves failed ${failures[0] ?? ''}`)
  } finally { lister.kill() }

  const bodyOf = (name) => parseFamd(read(`${name}.famd`)).markdown.trimEnd()
  const said = await save('Gleich.famd', textOf('Gleich', '\nneu\n')).end
  ok('a .famd saved by itself: the .md beside it says the same, with its own line ends', said === 'saved' && bodyOf('Gleich') === textOf('Gleich', '\nneu\n').trimEnd() && read('Gleich.md') === textOf('Gleich', '\nneu\n').replaceAll('\n', '\r\n'), JSON.stringify([said, read('Gleich.md')]))
  const other = await save('Anders.famd', textOf('Anders', '\nneu\n')).end
  ok('the .md holds a text of another program: it stays, and the .famd has the new one', other === 'saved' && bodyOf('Anders') === textOf('Anders', '\nneu\n').trimEnd() && read('Anders.md') === textOf('Anders', '\nvon einem anderen Programm\n'), JSON.stringify([other, read('Anders.md')]))
  held.arm('Lücke.md', 'gap')
  const between = save('Lücke.famd', textOf('Lücke', '\nneu\n'))
  await held.reached()
  put('Lücke.md', textOf('Lücke', '\nfremd\n'))
  held.release()
  ok('another program writes the .md after the last look at it: its text stays, and the save has not failed', await between.end === 'saved' && read('Lücke.md') === textOf('Lücke', '\nfremd\n') && bodyOf('Lücke') === textOf('Lücke', '\nneu\n').trimEnd(), JSON.stringify(read('Lücke.md')))

  // A save of the `.md` from another window at the same time: one after the other, the later one is what stays.
  held.arm('Reihe.md', 'gap')
  const alike = save('Reihe.famd', textOf('Reihe', '\nvon der Handschrift\n'))
  await held.reached()
  const typed = save('Reihe.md', textOf('Reihe', '\nim anderen Fenster\n'))
  await sleep(1500)
  const early = typed.done
  held.release()
  const ends = [await alike.end, await typed.end]
  ok('the .md is saved by another window at that moment: that save waits, and its text stays', !early && ends.every((end) => end === 'saved') && read('Reihe.md') === textOf('Reihe', '\nim anderen Fenster\n') && parseFamd(read('Reihe.famd')).payload.ink.strokes.length === 2, JSON.stringify([early, ends, read('Reihe.md')]))
  ok('nothing is left behind', !fs.readdirSync(profile.vault).some((name) => /\.tmp$|Konflikt/u.test(name)), fs.readdirSync(profile.vault).join(' '))
  await quit(app, view)
} finally { await stop(app, browser); profile.dispose() }
console.log(`other programs electron: ${count() - failed()}/${count()} checks passed`)
process.exit(failed() ? 1 : 0)
