/** The pen must rest this long before the page is written. */
export const INK_AUTOSAVE_QUIET_MS = 900
/** A page that stays dirty this long is written even if the pen never rests. */
export const INK_AUTOSAVE_MAX_WAIT_MS = 20_000
/** Ink from before a running stroke goes into the file during it only once it has waited this long. */
export const INK_AUTOSAVE_STROKE_WAIT_MS = 5_000

/**
 * Delay before the next autosave attempt. The quiet time restarts with every
 * change, so a writer who never pauses for a second (a sketch, a long
 * derivation) used to keep the page unsaved for minutes; the wait is capped by
 * how long the page has been dirty.
 */
export const autosaveDelayMs = (
  now: number,
  dirtySince: number | null,
  quietMs = INK_AUTOSAVE_QUIET_MS,
  maxWaitMs = INK_AUTOSAVE_MAX_WAIT_MS,
): number => {
  if (dirtySince === null) return quietMs
  const remaining = maxWaitMs - (now - dirtySince)
  return Math.max(0, Math.min(quietMs, remaining))
}

/**
 * Whether an autosave that is due waits for the end of the stroke the pen is drawing. A page that became unsaved with this
 * stroke (it grew at pen-down) is saved once, with it. Ink from before waits a few seconds, so writing without a pause does not
 * write the file at every stroke. A very full page waits as long as it may: a save there makes the pen lag.
 */
export const autosaveWaitsForStroke = (now: number, dirtySince: number | null, strokeStart: number, veryFull: () => boolean): boolean => (
  autosaveDelayMs(now, dirtySince) > 0
  && (dirtySince === null || dirtySince >= strokeStart || now - dirtySince < INK_AUTOSAVE_STROKE_WAIT_MS || veryFull())
)
