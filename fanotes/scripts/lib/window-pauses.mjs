// How long the window of the app could not react. The browser's own meter (PerformanceObserver, type 'longtask') is not enough in
// the app: it leaves out what runs right after an answer from the main process (window.fanotes…, tried in December 2026 with 200 ms
// of work: 'longtask' said nothing), and that is where opening, saving and syncing do much of their work. So this looks at how
// long the window gives no sign of life: a timer due every 10 ms, an input event it handles, the frame after one. The timer alone
// is not enough: while someone writes or scrolls, the browser lets timers wait for the pen, although every frame comes in time.
// Two pieces of work with no gap between them count as one pause, as they do for a person.

/**
 * Gives the page `window.__onPause(callback)`: called with { startTime, duration } for every pause of 50 ms and more, for a check that
 * sorts them by phase itself. For `page.evaluate(pauseMeter)`, or `page.addInitScript(pauseMeter)` before the script that uses it.
 * The whole function goes into the page, so it uses nothing from outside.
 */
export const pauseMeter = () => {
  const every = 10
  const shortest = 50
  const input = ['pointermove', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'wheel', 'scroll']
  window.__onPause = (callback) => {
    let last = performance.now()
    const alive = () => {
      const now = performance.now()
      const duration = now - last - every
      if (duration >= shortest) callback({ startTime: last + every, duration })
      last = now
    }
    setInterval(alive, every)
    for (const type of input) window.addEventListener(type, () => { alive(); requestAnimationFrame(alive) }, { capture: true, passive: true })
  }
}

/** Starts the meter. Once per page, and again after a reload. */
export const watchPauses = async (page) => {
  await page.evaluate(pauseMeter)
  await page.evaluate(() => {
    if (window.__pauses) return
    window.__pauses = []
    window.__onPause(({ duration }) => window.__pauses.push(Math.round(duration)))
  })
}

/** The pauses of 50 ms and more since the last call, in ms. Call it once before the part that counts: the check's own work pauses the window too. */
export const takePauses = async (page) => {
  // The pause that is ending right now is written down by the next turn of the timer.
  await page.evaluate((wait) => new Promise((resolve) => { setTimeout(resolve, wait) }), 30)
  return page.evaluate(() => window.__pauses.splice(0))
}
