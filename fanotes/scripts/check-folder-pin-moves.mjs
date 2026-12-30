// The pins of a moved file or folder, whichever comes first: the app recording the move, or the disk reporting the old place as gone.
import assert from 'node:assert/strict'
import { dropPins, movePins } from '../src/lib/folderPinMoves.ts'

const nothing = () => false
const play = (start, ...steps) => {
  const pins = new Set(start)
  const dropped = new Map()
  for (const step of steps) step(pins, dropped)
  return [...pins].sort()
}
const move = (from, to, now = 1000) => (pins, dropped) => movePins(pins, dropped, from, to, now)
const gone = (root, now = 900, kept = nothing) => (pins, dropped) => dropPins(pins, dropped, root, kept, now)

assert.deepEqual(play(['D.md', 'Z'], move('D.md', 'A/D.md'), gone('D.md', 1100)), ['A/D.md', 'Z'], 'the move is recorded first')
assert.deepEqual(play(['D.md', 'Z'], gone('D.md'), move('D.md', 'A/D.md')), ['A/D.md', 'Z'], 'the disk reports the old place first')
assert.deepEqual(play(['O', 'O/x.md', 'Ort.md'], gone('O'), move('O', 'A/O')), ['A/O', 'A/O/x.md', 'Ort.md'], 'a folder takes its pinned notes along, a similar name stays')
assert.deepEqual(play(['O/x.md'], gone('O/x.md'), move('O', 'P')), ['P/x.md'], 'one file of the folder was reported')
assert.deepEqual(play(['D.md'], gone('D.md'), move('D.md', 'A/D.md'), gone('A/D.md', 1200), move('A/D.md', 'D.md', 1300)), ['D.md'], 'and back')
assert.deepEqual(play(['D.md'], gone('D.md'), move('D.md', null)), [], 'trashed: the pin is not kept')
assert.deepEqual(play(['D.md'], gone('D.md'), move('D.md', null), move('D.md', 'A/D.md', 1200)), [], 'a new note of the same name inherits nothing')
assert.deepEqual(play(['D.md'], gone('D.md'), move('D.md', 'A/D.md', 900 + 15_001)), [], 'deleted elsewhere long ago: a new note of the name moves without a pin')
assert.deepEqual(play(['D.md'], gone('D.md', 900, (path) => path === 'D.md')), ['D.md'], 'still listed or open: the pin stays')
console.log('folder pin moves: 9/9')
