// Another version of an open note arrives while the user types in it (2026-12-14: in check-typing-during-sync's "both
// write" phase about one run in four lost the word being typed). The order of events is fixed here instead of hoped for:
//   1. lib/arrivedText.ts and the tab decision (externalTabs.mjs): typed text and the arrived version are put together,
//      only the same words changed on both sides stop for the user
//   2. the save's guard: a save made from an older version is refused (savableVersions), never written over the new one
//   3. .fanote: the sync replaces the archive while an editor save waits for the working copy (FanoteSessions
//      replaceArchive): the save comes after the reload and finds a file it did not read; no conflict copy, no lost key
// Run: node scripts/check-typing-arrival.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const STAMP_INK = '2026-12-01T08:00:00.000Z'
const FUZZ = Number(process.env.TYPING_ARRIVAL_FUZZ || 100_000)
const require = createRequire(import.meta.url)
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
}

const { mergeArrivedText } = await vite.ssrLoadModule('/src/lib/arrivedText.ts')
const tabs = await import('../src/lib/externalTabs.mjs')
const { noteTextFingerprint } = require('../electron/noteTextMark.mjs')

// The note of the Electron check: 60 paragraphs, the user writes in the 40th, the tablet changes the 5th and the 55th.
const lines = Array.from({ length: 60 }, (_, index) => `Absatz ${index + 1}`)
lines[39] = 'Hier schreiben wort0 wort1 wort2 wort3 wort4 wort5 wo'
const note = (change = (list) => list) => `# Tippen\n\n${change([...lines]).join('\n\n')}`
const tablet = (turn) => (list) => { list[4] = `Absatz 5 Tablet ${turn}`; list[54] = `Absatz 55 Tablet ${turn}`; return list }
const typed = (more) => (list) => { list[39] += more; return list }

await test('the word being typed and the tablet\'s lines are both in the merge (CI 152113246921, word 6)', () => {
  const base = note()
  const mine = note(typed('rt6'))
  const theirs = note(tablet(7))
  assert.equal(mergeArrivedText(base, mine, theirs), note((list) => tablet(7)(typed('rt6')(list))))
  // The editor's own blank lines at the end (Enter pressed) stay; the file never has them.
  assert.equal(mergeArrivedText(base, `${mine}\n\n`, theirs), `${note((list) => tablet(7)(typed('rt6')(list)))}\n\n`)
  assert.equal(mergeArrivedText(base.replaceAll('\n', '\r\n'), mine, theirs.replaceAll('\n', '\r\n')), note((list) => tablet(7)(typed('rt6')(list))))
})
await test('edits in neighbouring paragraphs and in the same line merge word by word', () => {
  assert.equal(mergeArrivedText('eins\n\nzwei\n\ndrei', 'eins\n\nzwei und mehr\n\ndrei', 'eins\n\nzwei\n\nDREI'), 'eins\n\nzwei und mehr\n\nDREI')
  assert.equal(mergeArrivedText('Das ist ein Satz.', 'Das ist ein langer Satz.', 'Dies ist ein Satz.'), 'Dies ist ein langer Satz.')
  // Typed at the end of the last line while the tablet adds a paragraph below: the line goes on, the paragraph follows.
  assert.equal(mergeArrivedText('# T\n\nletzte Zeile', '# T\n\nletzte Zeile und mehr', '# T\n\nletzte Zeile\n\nvom Tablet'), '# T\n\nletzte Zeile und mehr\n\nvom Tablet')
  // A new paragraph typed at the end and a word added there by the tablet: the word stays in its line.
  assert.equal(mergeArrivedText('# T\n\nende', '# T\n\nende\n\nneu', '# T\n\nende gut'), '# T\n\nende gut\n\nneu')
  // Two items of one list.
  assert.equal(mergeArrivedText('- a\n- b\n', '- a!\n- b\n', '- a\n- b?\n'), '- a!\n- b?\n')
  // Both sides typed the same: once.
  assert.equal(mergeArrivedText('a\nb', 'a\nb neu', 'a\nb neu'), 'a\nb neu')
})
await test('the same words changed on both sides are not guessed', () => {
  assert.equal(mergeArrivedText('eins zwei drei', 'eins ZWEI drei', 'eins 2 drei'), null)
  assert.equal(mergeArrivedText('eins zwei drei', 'eins drei', 'eins zwei! drei'), null)
  assert.equal(mergeArrivedText('# Meine\n\nAnfang Meine.', '# Meine\n\nAnfang Meine. Meine Zeile.', '# Meine\n\nAnfang, extern.'), null)
  // A line added right below the one being typed: which comes first is a guess (check-external-tabs-desktop.mjs 4 to 6).
  assert.equal(mergeArrivedText('# Meine\n\nAnfang Meine.\n', '# Meine\n\nAnfang Meine. Meine Zeile.\n', '# Meine\n\nAnfang Meine.\nExterne Zeile A.\n'), null)
  assert.equal(mergeArrivedText('# Externe\n\nAnfang Externe.\n', '# Externe\n\nAnfang Externe. Zweite eigene Zeile.\n', '# Externe\n\nAnfang Externe.\nExterne Zeile B.\n'), null)
})
await test('random edits in different paragraphs always merge, and keep every edit of both sides', () => {
  let seed = 11
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  for (let round = 0; round < 3000; round += 1) {
    const list = Array.from({ length: 12 }, (_, index) => `Absatz ${index} ${'wort '.repeat(Math.floor(random() * 4))}`.trim())
    const [one, two] = [Math.floor(random() * 6), 6 + Math.floor(random() * 6)]
    const [left, right] = random() < 0.5 ? [one, two] : [two, one]
    const word = () => ['neu', 'ä', '😀', 'x y', '\n\nNeuer Absatz', ''][Math.floor(random() * 6)]
    const mineList = [...list]
    mineList[left] = random() < 0.3 ? '' : `${mineList[left]} ${word()}`
    const theirsList = [...list]
    theirsList[right] = random() < 0.3 ? `${word()} ${theirsList[right]}` : theirsList[right].replace('Absatz', 'ABSATZ')
    const expected = list.map((line, index) => (index === left ? mineList[left] : index === right ? theirsList[right] : line))
    assert.equal(mergeArrivedText(list.join('\n\n'), mineList.join('\n\n'), theirsList.join('\n\n')), expected.join('\n\n'), `round ${round}`)
  }
})
await test('the tab: typed text and an arrived version become one text, not a pause', () => {
  const base = note()
  const facts = { content: note(typed('rt6')), savedContent: base, ownWrites: tabs.rememberOwnWrite([], base), disk: { exists: true, content: note(tablet(3)) }, merge: mergeArrivedText }
  assert.deepEqual(tabs.decideTabReconcile(facts), { action: 'merge', content: note((list) => tablet(3)(typed('rt6')(list))), external: note(tablet(3)) })
  // Without a merge (a file outside the vault) the person decides, as before.
  assert.equal(tabs.decideTabReconcile({ ...facts, merge: undefined }).action, 'conflict')
  // The same words on both sides: the person decides.
  assert.equal(tabs.decideTabReconcile({ ...facts, disk: { exists: true, content: note(typed('xx')) } }).action, 'conflict')
  // A file that came back from a deletion with another device's edit: merged as well.
  assert.equal(tabs.decideTabReconcile({ ...facts, hold: 'deleted' }).action, 'merge')
})
await test('a save expects the version it was made from, or an own write still on its way', () => {
  const [s0, w1, w2, m] = ['saved', 'saved w1', 'saved w1 w2', 'merged elsewhere']
  let own = tabs.rememberOwnWrite([], s0)
  own = tabs.rememberOwnWrite(own, w1)
  // W1 is on its way; the tab still names S0 as saved: the file may hold either.
  assert.deepEqual(tabs.savableVersions(own, s0), [noteTextFingerprint(s0), noteTextFingerprint(w1)])
  own = tabs.rememberOwnWrite(own, w2)
  assert.deepEqual(tabs.savableVersions(own, w1), [noteTextFingerprint(w1), noteTextFingerprint(w2)])
  // Another device's version taken into the tab: older own writes are no longer a version the file may hold.
  own = tabs.rememberOwnWrite(own, m)
  assert.deepEqual(tabs.savableVersions(own, m), [noteTextFingerprint(m)])
  assert.ok(!tabs.savableVersions(own, m).includes(noteTextFingerprint(w2)))
  // A note opened without any write yet: its loaded text.
  assert.deepEqual(tabs.savableVersions(undefined, s0), [noteTextFingerprint(s0)])
})

await test('two insertions at one place that end alike keep every typed character (review 2026-12-15)', () => {
  assert.equal(mergeArrivedText('Intro', 'Intro and more.', 'Intro\n\nNew para.'), 'Intro and more.\n\nNew para.')
  assert.equal(mergeArrivedText('Intro', 'Intro: we should buy milk and eggs today.', 'Intro\n\n- buy milk and eggs today.'), 'Intro: we should buy milk and eggs today.\n\n- buy milk and eggs today.')
  // Two new paragraphs at one place: both stay (the sync's line merge, src/lib/sync/autoMerge.ts).
  assert.ok(['Mine.', 'Theirs.'].every((part) => mergeArrivedText('Intro', 'Intro\n\nMine.', 'Intro\n\nTheirs.')?.includes(part)))
})
await test(`fuzz: in every merge of two insertions, every character either side typed is there (${FUZZ} cases)`, () => {
  // Insertions only, at any character, often at the same place: then the merged text holds exactly the base plus what
  // both typed. Each side writes with its own capital letters, so no two insertions are the same text, but they share
  // small letters, punctuation, spaces and line breaks (a tail both end with, a new paragraph).
  let seed = 20261215
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const pick = (list) => list[Math.floor(random() * list.length)]
  const word = (letters) => Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(letters)).join('')
  const baseOf = () => Array.from({ length: Math.floor(random() * 7) }, () => pick(['ab', 'cd e', ' ', '.', '\n', '\n\n', 'abc.', 'e'])).join('')
  const insertOf = (letters) => pick(['', '', ' ', ', ', ': ', '\n', '\n\n', '\n\n- ']) + word(letters) + pick(['', '.', ' abc.', ' ab', '\n', ' ', '!'])
  const typed = (base, letters) => {
    let text = base
    for (let count = 1 + Math.floor(random() * 2); count > 0; count -= 1) {
      const at = Math.floor(random() * (text.length + 1))
      text = text.slice(0, at) + insertOf(letters) + text.slice(at)
    }
    return text
  }
  const counts = (text) => { const map = new Map(); for (const char of text) if (!/\s/u.test(char)) map.set(char, (map.get(char) ?? 0) + 1); return map }
  let merged = 0
  for (let round = 0; round < FUZZ; round += 1) {
    const base = baseOf()
    const mine = typed(base, 'MNOP')
    const theirs = typed(base, 'WXYZ')
    const result = mergeArrivedText(base, mine, theirs)
    if (result === null) continue
    merged += 1
    const [b, m, t, r] = [base, mine, theirs, result].map(counts)
    for (const char of new Set([...m.keys(), ...t.keys(), ...r.keys()])) {
      const expected = (m.get(char) ?? 0) + (t.get(char) ?? 0) - (b.get(char) ?? 0)
      if ((r.get(char) ?? 0) !== expected) assert.fail(`round ${round}: ${JSON.stringify(char)} ${r.get(char) ?? 0}x, typed ${expected}x\nbase ${JSON.stringify(base)}\nmine ${JSON.stringify(mine)}\ntheirs ${JSON.stringify(theirs)}\nmerged ${JSON.stringify(result)}`)
    }
  }
  assert.ok(merged > FUZZ / 4, `only ${merged} of ${FUZZ} merged`)
})

// ── The save of a tab against the file's versions, with App's steps (saveContentUntracked, useExternalTabChanges) ──
const { keepTypedVersion, saveAfterStale, isStaleNoteError } = await vite.ssrLoadModule('/src/lib/tabSaveFlow.ts')
/** One open tab and its file; `write` is main's guarded writeFile, `settle` the tab's reconcile, `save` App's save. */
const tabWithFile = (text) => {
  const app = { file: text, copies: [], own: [], tab: { content: text, savedContent: text }, hold: null, pending: undefined, state: 'saved', decisions: [] }
  app.write = (next, expect) => {
    if (expect && !expect.includes(noteTextFingerprint(app.file))) throw new Error('NOTE_STALE: the file holds another version')
    app.file = next
  }
  app.settle = async () => {
    const decision = tabs.decideTabReconcile({ content: app.tab.content, savedContent: app.tab.savedContent, ownWrites: app.own, disk: { exists: true, content: app.file }, hold: app.hold?.kind ?? null, heldExternal: app.hold?.external ?? null, merge: mergeArrivedText })
    app.decisions.push(decision.action)
    if (decision.action === 'release') app.hold = null
    if (decision.action === 'adopt') { app.tab.savedContent = app.file; app.pending = undefined }
    if (decision.action === 'reload') { app.own = tabs.rememberOwnWrite(app.own, decision.content); app.tab = { content: decision.content, savedContent: decision.content } }
    if (decision.action === 'merge') {
      app.own = tabs.rememberOwnWrite(app.own, decision.external)
      app.tab = { content: decision.content, savedContent: decision.external }
      app.pending = tabs.sameNoteText(decision.content, decision.external) ? undefined : decision.content
    }
    if (decision.action === 'conflict') app.hold = { kind: 'conflict', external: decision.external }
  }
  app.save = async (next, retry = 0) => {
    if (app.hold) return false
    app.state = 'saving'
    const expect = tabs.savableVersions(app.own, app.tab.savedContent)
    app.own = tabs.rememberOwnWrite(app.own, next)
    try {
      app.write(next, expect)
      app.tab.savedContent = next
      if (app.pending === next) app.pending = undefined
      app.state = 'saved'
      return true
    } catch (error) {
      if (isStaleNoteError(error) && retry < 3) {
        return saveAfterStale({ settle: app.settle, pending: () => app.pending, held: () => Boolean(app.hold), othersPending: () => false, save: (latest) => app.save(latest, retry + 1), setState: (state) => { app.state = state } })
      }
      app.state = 'error'
      return false
    }
  }
  app.type = (next) => { app.tab.content = next; app.pending = next }
  // The banner's "Meine Fassung behalten" (useExternalTabChanges keepMine).
  app.keepMine = async () => {
    if (app.hold?.kind !== 'conflict') return 'no hold'
    return keepTypedVersion(app.pending ?? app.tab.content, {
      readDisk: async () => ({ exists: true, content: app.file }),
      heldExternal: app.hold.external,
      writeConflictCopy: async (copy) => { app.copies.push(copy); return true },
      rebase: (version) => { app.tab.savedContent = version; app.own = tabs.rememberOwnWrite(app.own, version) },
      release: () => { app.hold = null },
      save: (next) => app.save(next),
    })
  }
  return app
}

await test('the same words changed on both sides: the save stops at the banner and the indicator does not stay on "saving"', async () => {
  const app = tabWithFile('# N\n\nEins zwei drei.')
  app.type('# N\n\nEins ZWEI drei.')
  app.file = '# N\n\nEins 2 drei.'
  assert.equal(await app.save(app.pending), false)
  assert.equal(app.hold?.kind, 'conflict')
  assert.equal(app.state, 'saved', 'the banner speaks now; "Speichern…" would never end')
  assert.equal(app.file, '# N\n\nEins 2 drei.', 'nothing overwritten')
})
await test('"Meine Fassung behalten" saves the typed text, with exactly one conflict copy', async () => {
  const app = tabWithFile('# N\n\nEins zwei drei.')
  app.type('# N\n\nEins ZWEI drei.')
  app.file = '# N\n\nEins 2 drei.'
  await app.save(app.pending)
  assert.equal(await app.keepMine(), 'saved')
  assert.equal(app.file, '# N\n\nEins ZWEI drei.')
  assert.equal(app.hold, null)
  assert.equal(await app.keepMine(), 'no hold', 'a second click finds nothing to decide')
  assert.deepEqual(app.copies, ['# N\n\nEins 2 drei.'])
  assert.equal(app.state, 'saved')
  // A version that arrives after the choice is merged, not written over.
  app.type('# N\n\nEins ZWEI drei.\n\nNoch mehr.')
  app.file = '# N\n\nVorne neu.\n\nEins ZWEI drei.'
  assert.equal(await app.save(app.pending), true)
  assert.equal(app.file, '# N\n\nVorne neu.\n\nEins ZWEI drei.\n\nNoch mehr.')
})
await test('a file back at an older own version (history restore) while text is typed: merged or held, never stuck', async () => {
  const app = tabWithFile('# N\n\nEins.\n\nDrei.')
  app.type('# N\n\nEins.\n\nZwei.\n\nDrei.')
  await app.save(app.pending)
  app.type('# N\n\nEins. Mehr.\n\nZwei.\n\nDrei.')
  await app.save(app.pending)
  // The history puts back the first saved version; meanwhile more is typed further down.
  app.file = '# N\n\nEins.\n\nZwei.\n\nDrei.'
  app.type('# N\n\nEins. Mehr.\n\nZwei.\n\nDrei. Noch.')
  await app.settle()
  assert.notEqual(app.decisions.at(-1), 'none', 'the restored version is not this tab\'s own save')
  assert.equal(await app.save(app.pending), true)
  assert.equal(app.state, 'saved')
  assert.equal(app.file, '# N\n\nEins.\n\nZwei.\n\nDrei. Noch.', 'the restore stays where nothing was typed; the typed words stay')
  // The restore touches the words being typed: the banner asks, the indicator ends, nothing is written over.
  const near = tabWithFile('# N\n\nA.')
  near.type('# N\n\nA. B.')
  await near.save(near.pending)
  near.file = '# N\n\nA.'
  near.type('# N\n\nA. B. C.')
  assert.equal(await near.save(near.pending), false)
  assert.equal(near.hold?.kind, 'conflict')
  assert.equal(near.state, 'saved')
  assert.equal(near.file, '# N\n\nA.')
  // A clean tab takes the restored version.
  const clean = tabWithFile('# N\n\nA.')
  clean.type('# N\n\nA. B.')
  await clean.save(clean.pending)
  clean.file = '# N\n\nA.'
  await clean.settle()
  assert.equal(clean.tab.content, '# N\n\nA.')
})

await test('main checks a guarded save on the very text it rewrites (in the famd worker for a large note), no identity shortcut', async () => {
  const pool = require('../electron/famdOpenPool.cjs')
  const famdCjs = require('../electron/famd.cjs')
  const { heldVersion } = require('../electron/note-save-guard.cjs')
  const folder = tempFolder('fanotes-held-version-')
  try {
    const file = path.join(folder, 'Gross.famd')
    const strokes = Array.from({ length: 20 }, (_, index) => ({ id: `s${index}`, color: '#123', baseWidth: 3, points: Array.from({ length: 50 }, (_, k) => ({ x: k / 100, y: index / 40, t: k, pressure: 0.5 })) }))
    fs.writeFileSync(file, famdCjs.composeFamdCompanion('', '# Gross\n\nVom Tablet.', { strokes, updatedAt: STAMP_INK }))
    const held = heldVersion(fs.readFileSync(file, 'utf8'))
    assert.equal(held, noteTextFingerprint('# Gross\n\nVom Tablet.'), 'the ink does not count, the text does')
    const refused = await pool.rewriteText(file, '# Gross\n\nGetippt.', 40 * 1024 * 1024, [noteTextFingerprint('# Gross')]).then(() => 'written', (error) => String(error.message))
    assert.match(refused, /NOTE_STALE/u)
    assert.match(await pool.rewriteText(file, '# Gross\n\nGetippt.', 40 * 1024 * 1024, [held]), /Getippt\./u)
    assert.match(await pool.composeMarkdown('# Alt\n', '# Neu\n', [noteTextFingerprint('# Anders')], file).then(() => 'written', (error) => String(error.message)), /NOTE_STALE/u)
    assert.match(await pool.composeMarkdown('# Alt\n', '# Anders\n', [noteTextFingerprint('# Anders')], file, true).then(() => 'written', (error) => String(error.message)), /NOTE_STALE/u, 'also a save nobody typed')
    await pool.close()
  } finally {
    removeFolder(folder)
  }
  // A file identity remembered after the write (outside the session lock) let a reload pass as "ours" (review 2026-12-15).
  const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
  assert.ok(!/textWriteIdentity/u.test(main), 'no remembered identity lets a save skip the check')
  assert.equal(main.match(/assertHeldVersion\(/gu)?.length, 3, 'both in-thread rewrites (.famd, .md) and every companion write check the text they read')
  assert.equal(main.match(/rewriteAsRead\(\(withBytes\) => famdFileState\(target, withBytes\), /gu)?.length, 4, 'every rewrite of a companion only replaces the file it read')
  assert.match(main, /rewriteFamdTextOffThread\(target, markdownBody, MAX_FAMD_BYTES, guardOf\)/u)
  assert.match(main, /composeMarkdownOffThread\(existingMd, content, guardOf, target, guard\?\.untouched === true\)/u)
})

// ── 3. A .fanote note: the sync writes the archive while the editor saves into the open working copy ──
const { createSyncHost } = require('../electron/sync.cjs')
const { FanoteVault } = require('../electron/fanote-mount.cjs')
const { rewriteAsRead, sameFileIdentity, staleNoteError } = require('../electron/note-save-guard.cjs')
const store = require('../electron/fanote-store.cjs')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const temporary = tempFolder('fanotes-typing-arrival-')
const STAMP = '2026-12-01T08:00:00.000Z'
const famdOf = (text) => famd.serializeFamd(text, { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes: [], updatedAt: STAMP }, worksheets: [] }, 'v2')
const archiveOf = async (text) => new Uint8Array((await store.core.writeFanote({ kind: 'famd', title: 'Tippen', created: STAMP, modified: STAMP, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': new TextEncoder().encode(famdOf(text)) } })).bytes)
const textOf = (raw) => famd.parseFamd(raw).markdown
try {
  await test('.fanote: an editor save during the sync\'s write waits for the reload and is refused, then saved with both edits', async () => {
    const vault = path.join(temporary, 'vault')
    fs.mkdirSync(vault, { recursive: true })
    const mount = new FanoteVault({ userDataDir: path.join(temporary, 'user'), appVersion: 'test', deviceName: () => 'Laptop', timings: { tickMs: 1_000_000 } })
    const archive = path.join(vault, 'Tippen.fanote')
    fs.writeFileSync(archive, await archiveOf(note()))
    // The sync's write is held right after its rename: the moment an editor save used to slip in.
    let release
    const held = new Promise((resolve) => { release = resolve })
    let renamed
    const landed = new Promise((resolve) => { renamed = resolve })
    const host = createSyncHost({
      vaultRoot: async () => vault,
      userDataDirectory: path.join(temporary, 'user'),
      safeStorage: { isEncryptionAvailable: () => false },
      serialize: async (_root, _relative, operation) => { const result = await operation(); renamed(); await held; return result },
      beforeScan: async (rootPath) => { await mount.packSettled(rootPath) },
      aroundArchiveWrite: (rootPath, relative, write) => mount.replaceArchive(rootPath, path.join(rootPath, relative), write),
      afterWrite: async (relative) => { await mount.archiveChanged(vault, path.join(vault, relative)) },
    })
    const mapped = await mount.resolve('Tippen.famd', async (relative) => ({ root: vault, target: path.join(vault, relative), relativePath: relative }))
    const work = mapped.target
    // The main process's text save (main.cjs IPC writeFile with a guard): the file must be the version the window
    // expects when the save is decided, and unchanged when it is written under the session lock.
    const editorSave = async (text, expected) => {
      const existing = fs.lstatSync(work)
      if (!expected.includes(noteTextFingerprint(textOf(fs.readFileSync(work, 'utf8'))))) throw staleNoteError(work)
      await mount.guardWrite(work, async () => {
        if (!sameFileIdentity(fs.lstatSync(work), existing)) throw staleNoteError(work)
        fs.writeFileSync(`${work}.tmp`, famdOf(text))
        fs.renameSync(`${work}.tmp`, work)
      })
    }
    const base = note()
    const mine = note(typed('rt6'))
    const theirs = note(tablet(4))
    const sha = (bytes) => require('node:crypto').createHash('sha256').update(bytes).digest('hex')
    const pull = host.write('Tippen.fanote', await archiveOf(theirs), Date.now(), undefined, { sha256: sha(fs.readFileSync(archive)) })
    await landed
    const save = editorSave(mine, [noteTextFingerprint(base)]).then(() => 'saved', (error) => error.code)
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    await pull
    assert.equal(await save, 'NOTE_STALE', 'the save made from the old version is refused')
    assert.equal(textOf(fs.readFileSync(work, 'utf8')), theirs, 'the working copy holds the version the sync wrote')
    // The window merges (useExternalTabChanges) and saves again, now expecting the new version.
    await editorSave(mergeArrivedText(base, mine, textOf(fs.readFileSync(work, 'utf8'))), [noteTextFingerprint(theirs)])
    await mount.flush(vault, archive, 'check')
    const packed = new TextDecoder().decode(await store.core.openFanote(new Uint8Array(fs.readFileSync(archive))).read('note.famd'))
    assert.equal(textOf(packed), note((list) => tablet(4)(typed('rt6')(list))), 'the archive holds both edits')
    assert.deepEqual(fs.readdirSync(vault).filter((name) => name.includes('(Konflikt')), [], 'no conflict copy')
    mount.stop()
  })

  await test('.fanote: page statistics saved while the sync brings a stroke never put the older handwriting back', async () => {
    const vault = path.join(temporary, 'vault-ink')
    fs.mkdirSync(vault, { recursive: true })
    const mount = new FanoteVault({ userDataDir: path.join(temporary, 'user-ink'), appVersion: 'test', deviceName: () => 'Laptop', timings: { tickMs: 1_000_000 } })
    const archive = path.join(vault, 'Tinte.fanote')
    const inkOf = (ids, opens = 0) => famd.serializeFamd('# Tinte', { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes: ids.map((id) => ({ id })), updatedAt: STAMP }, worksheets: [], ...(opens ? { noteLinks: [], textFields: [{ id: `box-${opens}`, text: 'Feld', x: 0.1, y: 0.1, width: 0.2 }] } : {}) }, 'v2')
    const archiveWith = async (ids) => new Uint8Array((await store.core.writeFanote({ kind: 'famd', title: 'Tinte', created: STAMP, modified: STAMP, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': new TextEncoder().encode(inkOf(ids)), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })).bytes)
    const idsOf = (raw) => famd.parseFamd(raw).payload.ink.strokes.map((stroke) => stroke.id)
    fs.writeFileSync(archive, await archiveWith(['a', 'b']))
    const { target: work } = await mount.resolve('Tinte.famd', async (relative) => ({ root: vault, target: path.join(vault, relative), relativePath: relative }))
    // The read-modify-write of main.cjs (writeFamdCompanionNow, mutateFamdCompanionNow): everything but the ink is new.
    let attempts = 0
    await rewriteAsRead(async () => fs.lstatSync(work), async (since) => {
      attempts += 1
      const next = inkOf(idsOf(fs.readFileSync(work, 'utf8')), attempts)
      // The sync replaces the note while the new text is composed (a big page: in the worker, for up to a second).
      if (attempts === 1) await mount.replaceArchive(vault, archive, async () => { fs.writeFileSync(`${archive}.part`, await archiveWith(['a', 'b', 'tablet'])); fs.renameSync(`${archive}.part`, archive) })
      await mount.guardWrite(work, async () => {
        if (!sameFileIdentity(fs.lstatSync(work), since)) throw staleNoteError(work)
        fs.writeFileSync(`${work}.tmp`, next)
        fs.renameSync(`${work}.tmp`, work)
      })
    })
    assert.equal(attempts, 2, 'the rewrite started again from the new version')
    await mount.flush(vault, archive, 'check')
    assert.deepEqual(idsOf(new TextDecoder().decode(await store.core.openFanote(new Uint8Array(fs.readFileSync(archive))).read('note.famd'))), ['a', 'b', 'tablet'])
    mount.stop()
  })
  await test('a rewrite: a refusal that is not about a replaced file goes to the caller at once; endless changes end', async () => {
    let calls = 0
    const same = { ino: 1, size: 1, mtimeMs: 1 }
    await assert.rejects(rewriteAsRead(async () => same, async () => { calls += 1; throw staleNoteError('X') }), { code: 'NOTE_STALE' })
    assert.equal(calls, 1)
    let stamp = 0
    calls = 0
    await assert.rejects(rewriteAsRead(async () => ({ ino: 1, size: 1, mtimeMs: (stamp += 1) }), async () => { calls += 1; throw staleNoteError('X') }), { code: 'NOTE_STALE' })
    assert.equal(calls, 5)
    calls = 0
    await assert.rejects(rewriteAsRead(async () => ({ ino: 1, size: 1, mtimeMs: (stamp += 1) }), async () => { calls += 1; throw new Error('disk full') }), /disk full/u)
    assert.equal(calls, 1)
  })
} finally {
  removeFolder(temporary)
}
await vite.close()
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('typing arrival: ok')
process.exit(0)
