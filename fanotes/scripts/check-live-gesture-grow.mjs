// A friend works on the shared page while the lasso or the eraser is under the pen here. Real Chromium, a real DrawingBoard.
// 2026-12-26: a friend's stroke beyond the edge made the page larger in the middle of a lasso drag. The drag kept its places of
// the smaller page, so the ink was saved up to 120 px beside where the screen showed it, and the eraser cut a line it never
// touched.
//   grows    the page waits for the end of the gesture: the result is the one without a friend, and the friend's stroke has its room
//   taller   the sheet itself got taller (text typed into it, the window): the drag ends where it is on screen and is saved there
//   once     a drag that ended like that is one undo step, and the friend gets the finished move, never a half one
//   picture  a friend's stroke over the left edge: the sheet grows there only if the placed picture can follow; saved either way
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

for (const [name, x, pad] of [['at the end of the writing column', 0.85, 0], ['with room on its right', 0.2, 30]]) cases[`picture-${pad}`] = async () => {
  const { left } = await run('pen', 'nothing', false, async ({ page, result }) => {
    // The picture's layer as the board knows it: it says whether it can follow, and is told what was added.
    const place = () => page.evaluate(async (at) => {
      const { SHEET_LEFT_GROW_ASK_EVENT, SHEET_ORIGIN_GROW_EVENT, sheetImageFollowsPad } = await import('/src/lib/sheetImage.ts')
      const paper = document.querySelector('.unified-paper')
      window.__pads = []
      paper.dataset.worksheetCount = '1'
      paper.addEventListener(SHEET_LEFT_GROW_ASK_EVENT, ({ detail }) => { window.__asked = (window.__asked ?? 0) + 1; detail.answers.set('picture', sheetImageFollowsPad({ x: at, y: 0, width: 0.15 }, detail.padX, detail.unitPx)) })
      paper.addEventListener(SHEET_ORIGIN_GROW_EVENT, ({ detail }) => { if (detail.padX) window.__pads.push(detail.padX) })
    }, x)
    /** The orange ink on screen, in px of the sheet. */
    const orange = async () => {
      const shot = (await page.screenshot({ clip: { x: 0, y: 700, width: 400, height: 300 } })).toString('base64')
      return page.evaluate(async (data) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')
        context.drawImage(image, 0, 0)
        const pixels = context.getImageData(0, 0, image.width, image.height).data
        const found = []
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 225 && pixels[i + 1] > 100 && pixels[i + 1] < 170 && pixels[i + 2] < 60) found.push(i / 4 % image.width)
        const edge = document.querySelector('.unified-paper').getBoundingClientRect().left
        return found.length ? [Math.min(...found) - edge, Math.max(...found) + 1 - edge] : null
      }, shot)
    }
    const saved = () => page.evaluate(() => {
      const last = window.__saves[1].at(-1)
      const points = last?.strokes.find((stroke) => stroke.color === '#ff8800')?.points
      return points ? { json: JSON.stringify(last), origin: last.sourceOriginX ?? 0, count: points.length, ends: [points[0], points.at(-1)].map((point) => point.x * last.sourceWidth - (last.sourceOriginX ?? 0)) } : null
    })
    await place()
    await page.evaluate(() => { window.__saves[1].length = 0; window.__friendDraws(-30, 800) })
    await page.waitForFunction(() => window.__saves[1].some((page) => page.strokes.some((stroke) => stroke.color === '#ff8800')), null, { timeout: 12_000 })
    await page.waitForTimeout(1500)
    result.left = { pads: await page.evaluate(() => window.__pads), asked: await page.evaluate(() => window.__asked ?? 0), first: await saved(), seen: await orange() }
    await page.evaluate((json) => sessionStorage.setItem('saved-page', json), result.left.first.json)
    await page.reload()
    await page.waitForFunction(() => window.__ready === true && window.__strokes(1) >= 5, null, { timeout: 60_000 })
    await page.waitForTimeout(1200)
    await place()
    result.left.again = await orange()
    // One more change here, so the note is saved once more after it was opened.
    await page.evaluate(() => { window.__saves[1].length = 0; window.__friendErases('first') })
    await page.waitForFunction(() => window.__saves[1].length > 0, null, { timeout: 12_000 })
    result.left.second = await saved()
  })
  const right = (page) => page?.count === 12 && page.origin === pad && apart(page.ends, [-30, 25]) < 0.05
  ok(`a friend's stroke over the left edge, a picture ${name}: ${pad} px added there`, left.asked > 0 && left.pads.reduce((sum, value) => sum + value, 0) === pad, `asked ${left.asked}, added ${left.pads.join(' ')}`)
  ok(`a picture ${name}: the friend's stroke is saved whole in its place, also after opening again`, right(left.first) && right(left.second), JSON.stringify([left.first, left.second].map((page) => page && { ...page, json: undefined })))
  // The line is 4 px wide with round ends.
  const shown = [Math.max(0, pad - 32), pad + 27]
  ok(`a picture ${name}: what lies on the sheet is seen there, also after opening again`, apart(left.seen, shown) < 1.6 && apart(left.again, shown) < 1.6, `${text(left.seen)}, ${text(left.again)}`)
}

await finish('live gesture grow', cases)
