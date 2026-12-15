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
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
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

// ── 3. A .fanote note: the sync writes the archive while the editor saves into the open working copy ──
const { createSyncHost } = require('../electron/sync.cjs')
const { FanoteVault } = require('../electron/fanote-mount.cjs')
const { sameFileIdentity, staleNoteError } = require('../electron/note-save-guard.cjs')
const store = require('../electron/fanote-store.cjs')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-typing-arrival-'))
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
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
await vite.close()
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('typing arrival: ok')
process.exit(0)
