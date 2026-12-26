// A lasso holds strokes, not their places in the list. Real Chromium, a real DrawingBoard on a shared note.
// 2026-12-26: a friend erased a stroke while a selection here was resized or turned. The places in the list moved up by one, the
// next step took another stroke of the page for a selected one, and that stroke was gone for everybody. The same with a selection
// that only lies there and is then deleted, moved, coloured or copied, and with a version of the page from another device.
//   erases       the friend erases a stroke in front of the selected ones: only the selected ink changes
//   mine         the friend erases one of the selected strokes: it leaves the selection, the other one is handled
//   version      another device's version of the page arrives, with a stroke in front: only the selected ink changes
//   undo         after an undo nothing is held, a following Delete takes nothing
//   pen          a friend's stroke that arrives during a stroke here stays after an undo here
//   (unit)       src/lib/heldInk.ts
// Skipped with FANOTES_SKIP_BROWSER=1 or without a browser. Run: node scripts/check-live-held-ink.mjs [case,case]
import { apart, barWhole, finish, ok, run, text, vite, without } from './lib/gesture-board.mjs'

const { holdInk } = await vite.ssrLoadModule('/src/lib/heldInk.ts')
{
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  let list = [a, b, c, d]
  const held = holdInk(() => list)
  const names = () => held.current.map((index) => list[index].id).join('')
  held.current = [1, 3]
  list = [b, c, d]
  const erased = names()
  const moved = { id: 'D' }
  held.follow(list, [b, c, moved])
  list = [b, c, moved]
  const followed = names()
  list.push({ id: 'e' })
  const added = names()
  list = [c, moved]
  const gone = names()
  list = list.map((stroke) => ({ ...stroke }))
  ok('held ink: by the strokes, through an erase, a move, a new stroke and a new page', [erased, followed, added, gone, names()].join() === 'bd,bD,bD,D,', [erased, followed, added, gone, names()].join())
}

const cases = {}
for (const gesture of ['resize', 'turn', 'button', 'delete', 'nudge', 'recolour', 'copy']) for (const heavy of gesture === 'resize' ? [false, true] : [false]) {
  cases[`erases-${gesture}${heavy ? '-heavy' : ''}`] = async () => {
    const [mine, both] = await Promise.all([without(gesture), run(gesture, 'erases', heavy)])
    ok(`${gesture} while a friend erases another stroke${heavy ? ' (large page)' : ''}: only the selected ink changes`, both.saved !== null && barWhole(both) && both.saved.inks === mine.saved.inks && (heavy || both.saved.strokes === mine.saved.strokes - 1 && both.saved.colours === mine.saved.colours.replace('#00aa00 ', '')) && (mine.saved.ink === null || apart(both.saved.ink, mine.saved.ink) < 1), `${both.saved?.bars} other line, ${both.saved?.inks} selected strokes, ${text(both.saved?.ink)} instead of ${text(mine.saved.ink)}`)
  }
}
for (const gesture of ['delete', 'nudge', 'resize']) cases[`mine-${gesture}`] = async () => {
  const both = await run(gesture, 'erases mine')
  ok(`${gesture} after a friend erased one of the selected strokes: the other one is handled, nothing else`, both.saved !== null && barWhole(both) && both.saved.inks === (gesture === 'delete' ? 0 : 1) && both.saved.strokes === (gesture === 'delete' ? 2 : 3), JSON.stringify(both.saved))
}
for (const gesture of ['delete', 'nudge']) cases[`version-${gesture}`] = async () => {
  const [mine, both] = await Promise.all([without(gesture), run(gesture, 'version')])
  ok(`${gesture} after another device's version of the page arrived: only the selected ink changes`, both.saved !== null && barWhole(both) && both.saved.inks === mine.saved.inks && both.saved.strokes === mine.saved.strokes + 1 && (mine.saved.ink === null || apart(both.saved.ink, mine.saved.ink) < 1), JSON.stringify(both.saved))
}
cases.undo = async () => {
  const both = await run('undo', 'erases')
  ok('after an undo nothing is held, Delete takes nothing', both.box === 0 && barWhole(both) && both.saved.inks === 2, `${both.box} box, ${JSON.stringify(both.saved)}`)
}
cases.pen = async () => {
  const both = await run('pen', 'draws')
  ok("a friend's stroke that arrives during a stroke here stays after an undo here", both.saved?.friend === 1 && both.saved.strokes === 5, JSON.stringify([both.saved, both.now, both.sent, both.errors]))
}
cases.redo = async () => {
  const { lists, saved } = await run('redo', 'draws')
  const [start, one, two, back1, back2, again1, again2] = lists.map((list) => [...list])
  const mine = two.filter((id) => !start.includes(id) && id !== 'friend')
  const own = (list) => list.filter((id) => mine.includes(id)).join()
  ok("two strokes here, a friend's in the first: undo takes back only the own ones, newest first, redo brings them back in order", mine.length === 2 && one.includes('friend') && own(back1) === mine[0] && own(back2) === '' && own(again1) === mine[0] && own(again2) === mine.join() && [back1, back2, again1, again2].every((list) => list.includes('friend') && start.every((id) => list.includes(id))) && saved?.strokes === start.length + 3, JSON.stringify(lists.map((list) => list.map((id) => (mine.includes(id) ? `own ${mine.indexOf(id) + 1}` : id)))))
}

await finish('live held ink', cases)
