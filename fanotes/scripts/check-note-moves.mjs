// Which file a late ink save writes to when its note was renamed, moved or deleted meanwhile (src/lib/noteMoves.ts).
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  const { noteMoveTurn, notePathNow, recordNoteMove, recordVaultLeft, whileNoteMoves, writeNoteInk } = await vite.ssrLoadModule('/src/lib/noteMoves.ts')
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
  await Promise.all([first, move, second])
  assert.deepEqual(order, ['save A.famd', 'save C.famd', 'saved', 'move', 'save B.famd'])
  // A move that fails moves nothing, and holds nobody up.
  await assert.rejects(whileNoteMoves('C.famd', async () => { throw new Error('busy') }, () => null), /busy/u)
  assert.equal(await writeNoteInk('C.famd', turn, async (path) => path), 'C.famd')
  recordVaultLeft()
  assert.equal(notePathNow('C.famd', turn), null, 'another vault is open')
  assert.equal(notePathNow('C.famd', noteMoveTurn()), 'C.famd')
  console.log('note-moves: ok')
} finally { await vite.close() }
