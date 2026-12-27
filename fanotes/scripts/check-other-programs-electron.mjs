// Another program (a cloud folder's client, an editor, FaNotes on another computer with the same network folder) writes a note at
// the very moment the app saves it. Its text is never lost. In the real app, over the calls the window makes; the save is held at
// that moment.
//   a save that knows its version is refused; one that knows none puts the other text into the history first
//   both also while the name of the file is free (electron/replace-read.cjs)
//   a `.famd` saved by itself keeps the `.md` beside it alike: not over a text of another program, and in turn with a save of the `.md`
//   the app was stopped with a note set aside: the note is back after the start
// Run: node scripts/check-other-programs-electron.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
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
for (const name of ['Bekannt', 'Bekannt frei', 'Unbekannt', 'Unbekannt frei', 'Zurueck']) fs.writeFileSync(file(`${name}.md`), textOf(name))
for (const name of ['Gleich', 'Anders', 'Lücke', 'Reihe']) {
  fs.writeFileSync(file(`${name}.md`), textOf(name))
  fs.writeFileSync(file(`${name}.famd`), serializeFamd(textOf(name), { ...emptyFamdPayload(AT), ink }))
}
fs.writeFileSync(file('Gleich.md'), textOf('Gleich').replaceAll('\n', '\r\n'))
fs.writeFileSync(file('Anders.md'), textOf('Anders', '\nvon einem anderen Programm\n'))
// As a computer leaves it that stopped in the middle of a save.
fs.renameSync(file('Zurueck.md'), file('.fanotes-aside-0123456789ab.Zurueck.md.tmp'))
/** Every text the version history holds. */
const history = () => { const folder = file('.fanotes/history'); return fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).map((name) => path.join(folder, String(name))).filter((name) => name.endsWith('.md')).map((name) => fs.readFileSync(name, 'utf8')) : [] }

const held = holdNoteWrite(profile)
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

  const back = await until(() => fs.existsSync(file('Zurueck.md')), 'the note is back', 20_000).catch(() => false)
  ok('a note set aside when the computer stopped is back after the start', Boolean(back) && read('Zurueck.md') === textOf('Zurueck') && !fs.readdirSync(profile.vault).some((name) => name.includes('aside')), fs.readdirSync(profile.vault).join(' '))

  for (const [suffix, where] of [['', 'gap'], [' frei', 'free']]) {
    const when = where === 'gap' ? 'right before the file is replaced' : 'while the name is free'
    const known = `Bekannt${suffix}`
    held.arm(`${known}.md`, where)
    const first = save(`${known}.md`, textOf(known, '\nhier\n'), textOf(known))
    await held.reached()
    put(`${known}.md`, textOf(known, '\nfremd\n'))
    held.release()
    const said = await first.end
    ok(`another text ${when}: the save is refused and that text stays`, /NOTE_STALE/u.test(said) && read(`${known}.md`) === textOf(known, '\nfremd\n'), said)

    const unknown = `Unbekannt${suffix}`
    held.arm(`${unknown}.md`, where)
    const second = save(`${unknown}.md`, textOf(unknown, '\nhier\n'))
    await held.reached()
    put(`${unknown}.md`, textOf(unknown, '\nfremd\n'))
    held.release()
    const answer = await second.end
    ok(`another text ${when}, and a save that knows no version: written, the other text is in the history`, answer === 'saved' && read(`${unknown}.md`) === textOf(unknown, '\nhier\n') && history().some((text) => text === textOf(unknown, '\nfremd\n')), `${answer}, ${history().length} versions`)
  }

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
  ok('another program writes the .md right before it is made alike: its text stays, and the save has not failed', await between.end === 'saved' && read('Lücke.md') === textOf('Lücke', '\nfremd\n') && bodyOf('Lücke') === textOf('Lücke', '\nneu\n').trimEnd(), JSON.stringify(read('Lücke.md')))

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
  ok('nothing is left aside', !fs.readdirSync(profile.vault).some((name) => /aside|Konflikt/u.test(name)), fs.readdirSync(profile.vault).join(' '))
  await quit(app, view)
} finally { await stop(app, browser); profile.dispose() }
console.log(`other programs electron: ${count() - failed()}/${count()} checks passed`)
process.exit(failed() ? 1 : 0)
