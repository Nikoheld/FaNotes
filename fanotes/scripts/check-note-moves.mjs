// Which file a late ink save writes to when its note was renamed, moved or deleted meanwhile (src/lib/noteMoves.ts).
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  const { carryNoteNames, noteAfterMove, noteMoveShown, noteMoveTurn, noteName, notePathNow, pathOfNote, recordNoteMove, recordVaultLeft, whileNoteMoves, writeNoteInk, writingNote } = await vite.ssrLoadModule('/src/lib/noteMoves.ts')
  const start = noteMoveTurn()
  recordNoteMove('Alt.famd', 'Neu.famd')
  assert.equal(notePathNow('Alt.famd', start), 'Neu.famd', 'a rename is followed')
  recordNoteMove('Alt.famd', 'Neu.famd')
  assert.equal(notePathNow('Alt.famd', start), 'Neu.famd', 'the same rename told twice counts once')
  const later = noteMoveTurn()
  assert.equal(notePathNow('Alt.famd', later), 'Alt.famd', 'a new note under the freed name is a note of its own')
  recordNoteMove('Alt.famd', 'Drittes.famd')
  assert.equal(notePathNow('Alt.famd', start), 'Neu.famd', 'its rename does not touch the first one')
  assert.equal(notePathNow('Alt.famd', later), 'Drittes.famd')
  recordNoteMove('Neu.famd', 'Fach/Neu.famd')
  recordNoteMove('Fach', 'Archiv/Fach')
  assert.equal(notePathNow('Alt.famd', start), 'Archiv/Fach/Neu.famd', 'moves and renamed folders one after the other')
  assert.equal(notePathNow('Fachwerk.famd', start), 'Fachwerk.famd', 'a name that only begins alike')
  recordNoteMove('Archiv', null)
  assert.equal(notePathNow('Alt.famd', start), null, 'the folder was deleted')
  await assert.rejects(writeNoteInk('Alt.famd', start, async () => assert.fail('nothing is written')), /gibt es nicht mehr/u)

  // The name an open note is drawn under stays, and no other note ever gets it.
  const renamed = (from, to) => (path) => (path === from ? to : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : null)
  assert.equal(noteName('Fach/Eins.md'), 'Fach/Eins.md')
  carryNoteNames(['Fach/Eins.md', 'Zwei.md', 'Fach/Eins.md'], renamed('Fach', 'Kurs'))
  assert.equal(noteName('Kurs/Eins.md'), 'Fach/Eins.md', 'the folder above was renamed')
  assert.equal(pathOfNote('Fach/Eins.md'), 'Kurs/Eins.md')
  assert.equal(noteName('Zwei.md'), 'Zwei.md', 'a note somewhere else')
  const newcomer = noteName('Fach/Eins.md')
  assert.notEqual(newcomer, 'Fach/Eins.md', 'a new note under the freed path is another one')
  assert.equal(pathOfNote(newcomer), 'Fach/Eins.md')
  carryNoteNames(['Kurs/Eins.md', 'Fach/Eins.md'], renamed('Fach/Eins.md', 'Drei.md'))
  carryNoteNames(['Kurs/Eins.md', 'Drei.md'], renamed('Kurs/Eins.md', 'Fach/Eins.md'))
  assert.deepEqual([noteName('Fach/Eins.md'), noteName('Drei.md')], ['Fach/Eins.md', newcomer], 'there and back, with the other one renamed in between')
  assert.equal(new Set(['Fach/Eins.md', 'Drei.md', 'Kurs/Eins.md'].map(noteName)).size, 3)

  // A save under way ends before the file moves; one that comes meanwhile waits and writes the new name.
  const order = []
  const turn = noteMoveTurn()
  let finishFirst = () => undefined
  const first = writeNoteInk('A.famd', turn, (path) => new Promise((resolve) => { order.push(`save ${path}`); finishFirst = () => { order.push('saved'); resolve() } }))
  const move = whileNoteMoves('A.famd', async () => { order.push('move'); return 'B.famd' }, (next) => next)
  const second = writeNoteInk('A.famd', turn, async (path) => { order.push(`save ${path}`) })
  const other = writeNoteInk('C.famd', turn, async (path) => { order.push(`save ${path}`) })
  await other
  finishFirst()
  await Promise.all([first, move])
  // The file has moved and the tabs still show the old name: the save has to find the tab, so it waits for that too.
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  assert.deepEqual(order, ['save A.famd', 'save C.famd', 'saved', 'move'])
  noteMoveShown('A.famd')
  await second
  assert.deepEqual(order, ['save A.famd', 'save C.famd', 'saved', 'move', 'save B.famd'])
  // A move that fails moves nothing, and holds nobody up.
  await assert.rejects(whileNoteMoves('C.famd', async () => { throw new Error('busy') }, () => null), /busy/u)
  assert.equal(await writeNoteInk('C.famd', turn, async (path) => path), 'C.famd')

  // A save of the text goes by the path of its tab. Nothing under way: it writes there.
  assert.equal(noteAfterMove('Fach/D.md'), undefined)
  // A write that has begun ends before the folder moves; one that comes later hears the new name once the tabs have followed.
  const steps = []
  let finishWrite = () => undefined
  const written = writingNote('Fach/D.md', new Promise((resolve) => { finishWrite = () => { steps.push('written'); resolve(1) } }))
  const folder = whileNoteMoves('Fach', async () => { steps.push('moved'); return 'Ordner' }, (to) => to)
  const later2 = noteAfterMove('Fach/D.md')
  assert.ok(later2, 'the save waits from the first moment on')
  void later2.then((path) => { steps.push(path) })
  finishWrite()
  await Promise.all([written, folder])
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  assert.deepEqual(steps, ['written', 'moved'], 'not before the tabs have followed')
  // Also a save that begins only now, when the file is at its new place already.
  const last = noteAfterMove('Fach/D.md')
  noteMoveShown('Fach')
  assert.equal(await later2, 'Ordner/D.md')
  assert.equal(await last, 'Ordner/D.md')
  assert.equal(noteAfterMove('Fach/D.md'), undefined, 'a new note under the freed name waits for nothing')
  // Refused, failed, the same name, deleted.
  for (const [what, call, now] of [['refused', async () => undefined, 'E.md'], ['failed', async () => { throw new Error('busy') }, 'E.md'], ['the same name', async () => 'E.md', 'E.md'], ['deleted', async () => null, null]]) {
    const run = whileNoteMoves('E.md', call, (to) => to).catch(() => undefined)
    const save = noteAfterMove('E.md')
    await run
    assert.equal(Boolean(noteAfterMove('E.md')), now === null, what)
    noteMoveShown('E.md')
    assert.equal(await save, now, what)
  }
  // A move that never ends: another vault can be opened, nothing there waits for it, and what it does later says nothing about that vault.
  let endLate = () => undefined
  const late = whileNoteMoves('F.md', () => new Promise((resolve) => { endLate = () => resolve('G.md') }), (to) => to)
  const waiting = noteAfterMove('F.md')
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  recordVaultLeft()
  assert.equal(await waiting, null, 'a save of the old vault writes nothing in the new one')
  assert.equal(noteAfterMove('F.md'), undefined)
  const newVault = noteMoveTurn()
  endLate()
  await late
  assert.equal(notePathNow('F.md', newVault), 'F.md')
  assert.equal(notePathNow('C.famd', turn), null, 'another vault is open')
  assert.equal(notePathNow('C.famd', noteMoveTurn()), 'C.famd')
  console.log('note-moves: ok')
} finally { await vite.close() }
