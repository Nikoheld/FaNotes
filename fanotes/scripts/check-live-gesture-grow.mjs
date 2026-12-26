// A friend works on the shared page while the lasso or the eraser is under the pen here. Real Chromium, a real DrawingBoard.
// 2026-12-26: a friend's stroke beyond the edge made the page larger in the middle of a lasso drag. The drag kept its places of
// the smaller page, so the ink was saved up to 120 px beside where the screen showed it, and the eraser cut a line it never
// touched.
//   grows    the page waits for the end of the gesture: the result is the one without a friend, and the friend's stroke has its room
//   taller   the sheet itself got taller (text typed into it, the window): the drag ends where it is on screen and is saved there
//   once     a drag that ended like that is one undo step, and the friend gets the finished move, never a half one
//   ends     a cancelled pointer, a left window and one minute each end the waiting
// Skipped with FANOTES_SKIP_BROWSER=1 or without a browser. Run: node scripts/check-live-gesture-grow.mjs [case,case]
import { apart, barWhole, finish, ok, run, text, without } from './lib/gesture-board.mjs'

const cases = {}
for (const gesture of ['move', 'resize', 'turn']) {
  cases[`grows-${gesture}`] = async () => {
    const [mine, both] = await Promise.all([without(gesture), run(gesture, 'grows', true)])
    ok(`${gesture} while a friend's stroke makes the page larger: saved where it was put`, apart(both.saved?.ink, mine.saved.ink) < 1 && apart(both.seen, both.saved?.ink) < 1.5, `put ${text(mine.saved.ink)}, seen ${text(both.seen)}, saved ${text(both.saved?.ink)}`)
    ok(`${gesture}: the page waited, and has room for the friend's stroke afterwards`, both.waited === 1208 && both.saved?.friend === 1 && both.saved.width > 1400, `${both.waited} px, then ${both.saved?.width} px`)
  }
  cases[`taller-${gesture}`] = async () => {
    const both = await run(gesture, 'taller', true)
    ok(`${gesture} while the sheet gets taller: saved where the screen showed it`, apart(both.seen, both.saved?.ink) < 1.5 && barWhole(both), `seen ${text(both.seen)}, saved ${text(both.saved?.ink)}`)
  }
}
for (const during of ['grows', 'taller']) cases[`${during}-eraser`] = async () => {
  const both = await run('eraser', during)
  ok(`the eraser cuts nothing it did not touch (${during})`, barWhole(both) && (!both.saved || both.saved.inks === 2), JSON.stringify(both.saved))
}
for (const during of ['cancelled', 'left', 'minute']) cases[`ends-${during}`] = async () => {
  const both = await run('move', during, true)
  ok(`the page does not wait for ever (${during})`, both.waited === 1208 && both.after > 1400 && barWhole(both) && apart(both.seen, both.saved?.ink) < 1.5, `${both.waited} px, then ${both.after} px; seen ${text(both.seen)}, saved ${text(both.saved?.ink)}`)
}

for (const during of ['taller', 'grows']) cases[`once-${during}`] = async () => {
  const both = await run('move', during, false, async ({ page, result }) => {
    await page.waitForTimeout(700)
    result.moved = await page.evaluate(() => window.__friendSees.length > 0)
    await page.keyboard.press('Control+z')
  })
  const moves = both.sent.filter((change) => change.moved.includes('down'))
  ok(`a drag that ended early is sent once and undone once (${during})`, moves.length === 2 && apart(both.saved.ink, [297, 497, 503, 703]) < 1 && both.moved, `${moves.length} changes of the selected ink at the friend's (move, undo), after the undo ${text(both.saved.ink)}`)
}

await finish('live gesture grow', cases)
