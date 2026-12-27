/**
 * Holding the pen still turns a stroke into a clean figure. While the app is blocked no samples arrive either, which looks
 * the same to a timer. The samples delivered afterwards tell the two apart: they carry the time they were made.
 */

/** When the sample was made, on the clock of `performance.now()`; `now` for an event without a usable time. */
export const inkSampleTime = (event: { timeStamp?: number }, now: number): number => {
  const at = Number(event.timeStamp)
  return at > 0 && at <= now ? at : now
}

/** A pen that starts moving again after a hold does not cover this much (source px) in one sample; one that never stopped does. */
const FREEZE_LEAP_PX = 60

/**
 * Whether the first sample after a figure was made shows that the pen never rested: it was made before the hold was
 * over, or so far away that samples in between are missing.
 */
export const holdWasFreeze = (hold: { lastMoveAt: number; dwellMs: number }, sample: { at: number; leapPx: number }): boolean => (
  sample.at < hold.lastMoveAt + hold.dwellMs || sample.leapPx > FREEZE_LEAP_PX
)
