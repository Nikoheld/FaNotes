'use strict'
/**
 * What the window remembers in localStorage (pen or keyboard per note, open folders, the place in a note) reaches the
 * disk late: Chromium collects the writes, after minutes of work for a minute or longer. A clean quit writes them all; an
 * app that crashes, is killed or loses power comes back with the older state. `written()` asks for the write at most
 * once per MIN_GAP_MS, `now()` at once (the window lost the focus, closing starts). Nobody waits for it, and a failure
 * changes nothing.
 */
const MIN_GAP_MS = 5000

function createRememberedState({ flush, clock = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  let last = -Infinity
  let timer = null
  const now = () => {
    if (timer !== null) { clearTimer(timer); timer = null }
    last = clock()
    try { flush() } catch { /* The next write or the clean quit takes it along. */ }
  }
  const written = () => {
    if (timer !== null) return
    const wait = last + MIN_GAP_MS - clock()
    if (wait <= 0) { now(); return }
    timer = setTimer(() => { timer = null; now() }, wait)
    timer?.unref?.()
  }
  return { written, now }
}

module.exports = { createRememberedState, MIN_GAP_MS }
