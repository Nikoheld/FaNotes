// A lasso holds strokes, not their places in the list. Real Chromium, a real DrawingBoard on a shared note.
// 2026-12-26: a friend erased a stroke while a selection here was resized or turned. The places in the list moved up by one, the
// next step took another stroke of the page for a selected one, and that stroke was gone for everybody. The same with a selection
// that only lies there and is then deleted, moved, coloured or copied, and with a version of the page from another device.
//   erases       the friend erases a stroke in front of the selected ones: only the selected ink changes
//   mine         the friend erases one of the selected strokes: it leaves the selection, the other one is handled
//   version      another device's version of the page arrives, with a stroke in front: only the selected ink changes
//   undo, undone, redone
//                an undo (and a redo) of a move leaves the same strokes selected, a following Delete takes exactly these. The friend
//                erases a stroke in front or one of the selected ones, or another device's version arrives: before the undo, after
//                it, or between undo and redo. No other stroke is ever selected or deleted, also not by the undo itself
//   pen          a friend's stroke that arrives during a stroke here stays after an undo here
//   tap          one stroke picked by a tap: while the button is down, or before the Delete, the friend erases a stroke in front or the
//                picked one, draws, or another device's version arrives: Delete takes the picked stroke or none
//   (unit)       src/lib/heldInk.ts, selectionAfterStep in src/lib/inkClipboard.ts
// Skipped with FANOTES_SKIP_BROWSER=1 or without a browser. Run: node scripts/check-live-held-ink.mjs [case,case]
import { apart, barWhole, finish, ok, run, text, vite, without } from './lib/gesture-board.mjs'

const { holdInk } = await vite.ssrLoadModule('/src/lib/heldInk.ts')
const { selectionAfterStep } = await vite.ssrLoadModule('/src/lib/inkClipboard.ts')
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
{
  const [a, b, c, moved] = ['a', 'b', 'c', 'b2'].map((id) => ({ id }))
  const kept = (now, next, selected) => JSON.stringify(selectionAfterStep(now, next, selected))
  const seen = [kept([a, moved, c], [a, b, c], [1]), kept([a, moved, c], [a, b], [1]), kept([a, moved, c], [b, a, c], [1]), kept([a, moved, c], [a, b, c], [0]), kept([a, moved, c], [a, b, c], [])]
  ok('after a step: the same places only when nothing but the selected strokes changed, else nothing', seen.join(' ') === '[1] null null null null', seen.join(' '))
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
const steps = { undo: 'undo', turned: 'undo a turn', undone: 'undo, then', redone: 'undo, then redo' }
const meanwhile = { nothing: 'nothing happens', erases: 'a friend erases a stroke in front', 'erases mine': 'a friend erases a selected stroke', version: "another device's version arrives" }
for (const [name, gesture] of Object.entries(steps)) for (const [during, words] of Object.entries(meanwhile)) {
  // Turned by 90 degrees one selected line lies exactly where the other one was: which of the two the friend erases is open.
  if (name === 'turned' && during !== 'erases') continue
  cases[`${name}-${during.replace(' ', '-')}`] = async () => {
    const both = await run(gesture, during)
    const { saved } = both
    const mine = during === 'erases mine'
    // The frame stands around the selected ink: where it was, or where it was moved to; around the lower line when the upper is gone.
    // A frame that already lies there keeps its size until the next step, as after any lasso.
    const [left, top, right, bottom] = name === 'redone' ? both.moved : both.lasso
    const around = [left, mine && name !== 'undone' ? top + 200 : top, right, bottom]
    const rest = [...(during === 'erases' ? [] : ['#00aa00']), ...(during === 'version' ? ['#00aa00'] : []), '#00ffff'].join(' ')
    ok(`${gesture}, ${words}: the same strokes are selected, Delete takes exactly these`, both.box === 1 && apart(both.frame, around) < 1 && both.taken.join() === (mine ? 'across' : 'down,across') && saved !== null && barWhole(both) && saved.inks === 0 && saved.colours === rest && !both.errors.length, `frame ${text(both.frame)} for ${text(around)}, taken ${both.taken.join()}, left ${saved?.colours}`)
  }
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

// One of the two magenta lines picked by a tap, then deleted. What the others do happens during the tap or before the Delete.
const others = {
  'erases a stroke in front': { does: (page) => page.evaluate(() => window.__friendErases('first')), gone: '#00aa00' },
  'erases the picked stroke': { does: (page) => page.evaluate(() => window.__friendErases('across')) },
  draws: { does: (page) => page.evaluate(() => window.__friendDraws(1400, 1800)), more: '#ff8800' },
  'sends another version': { does: (page) => page.evaluate(() => window.__arrives()), more: '#00aa00' },
}
for (const [what, { does, gone, more }] of Object.entries(others)) for (const when of ['during the tap', 'before the Delete']) {
  cases[`tap-${what.split(' ').slice(0, 2).join('-')}${what.includes('front') ? '-front' : ''}-${when.split(' ')[0]}`] = async () => {
    const both = await run('tap', 'nothing', false, async ({ page, result, at }) => {
      const ids = () => page.evaluate(() => window.__ids(1))
      const tap = async (x, y, held = null) => { await page.mouse.move(...at(x, y)); await page.mouse.down(); if (held) { await held(page); await page.waitForTimeout(700) } await page.mouse.up(); await page.waitForTimeout(400) }
      await tap(620, 300)
      result.cleared = await page.locator('.lw-selection-rect.is-editable').count() === 0
      await tap(420, 700, when === 'during the tap' ? does : null)
      if (when === 'before the Delete') { result.picked = await page.locator('.lw-selection-rect.is-editable').count(); await does(page); await page.waitForTimeout(700) }
      const before = await ids()
      await page.keyboard.press('Delete')
      await page.waitForTimeout(400)
      const left = await ids()
      result.taken = before.filter((id) => !left.includes(id))
    })
    const mine = what.includes('picked')
    const colours = ['#00aa00', '#00ffff', '#ff00ff', ...(more ? [more] : [])].filter((colour) => colour !== gone).sort().join(' ')
    const free = what.includes('version')
    ok(`a tap picks a line, a friend or device ${what} ${when}: Delete takes ${mine ? 'nothing else' : free ? 'that line or none' : 'exactly that line'}`, both.cleared && !both.errors.length && barWhole(both) && (when === 'during the tap' || both.picked === 1)
      && (free ? ['across', ''].includes(both.taken.join()) : both.taken.join() === (mine ? '' : 'across'))
      && (both.saved === null || both.saved.colours === (free && !both.taken.length ? `${colours} #ff00ff`.split(' ').sort().join(' ') : colours)), `taken ${both.taken.join() || 'none'}, left ${both.saved?.colours}`)
  }
}

await finish('live held ink', cases)
