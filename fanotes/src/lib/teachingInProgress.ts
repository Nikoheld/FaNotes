/** What GlyphenWerk is reading and storing right now. Ink that is still read is only in this window until it is stored. */
let running: Promise<void> | null = null

export const keepUntilTaught = <T>(work: Promise<T>) => {
  // One started after leaving the screen and coming back must not end the wait for the one still running.
  const all: Promise<void> = Promise.allSettled([running, work]).then(() => { if (running === all) running = null })
  running = all
  return work
}

/** Closing the app waits for that, but never longer than `limit` ms. True when there was something to wait for. */
export const taughtLineStored = async (limit = 8_000) => {
  if (!running) return false
  await Promise.race([running, new Promise((resolve) => { setTimeout(resolve, limit) })])
  return true
}
