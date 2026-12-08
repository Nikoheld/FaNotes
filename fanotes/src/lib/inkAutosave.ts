/** The pen must rest this long before the page is written. */
export const INK_AUTOSAVE_QUIET_MS = 900
/** A page that stays dirty this long is written even if the pen never rests. */
export const INK_AUTOSAVE_MAX_WAIT_MS = 20_000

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
