// How long the window of the app could not react. The browser's own meter (PerformanceObserver, type 'longtask') is not enough in
// the app: it leaves out what runs right after an answer from the main process (window.fanotes…, tried in December 2026 with 200 ms
// of work: 'longtask' said nothing), and that is where opening, saving and syncing do much of their work. So this looks at how
// late a timer comes that is due every 10 ms. Two pieces of work with no gap between them count as one pause, as they do for a person.
const EVERY_MS = 10
const SHORTEST_MS = 50

/** Starts the meter. Once per page, and again after a reload. */
export const watchPauses = (page) => page.evaluate(([every, shortest]) => {
  if (window.__pauses) return
  window.__pauses = []
  let last = performance.now()
  setInterval(() => {
    const now = performance.now()
    if (now - last - every >= shortest) window.__pauses.push(Math.round(now - last - every))
    last = now
  }, every)
}, [EVERY_MS, SHORTEST_MS])

/** The pauses of 50 ms and more since the last call, in ms. Call it once before the part that counts: the check's own work pauses the window too. */
export const takePauses = async (page) => {
  // The pause that is ending right now is written down by the next turn of the timer.
  await page.evaluate((wait) => new Promise((resolve) => { setTimeout(resolve, wait) }), 3 * EVERY_MS)
  return page.evaluate(() => window.__pauses.splice(0))
}
