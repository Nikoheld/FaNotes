// When saved handwriting starts a sync. Text asks 2.5 s after its last save (LOCAL_DEBOUNCE_MS in engine.ts). Ink is
// saved after every word (inkAutosave.ts) and each save rewrites the whole note, so the same rule would send a big
// notebook again and again while someone writes.

/** The pen rests: this long after the last ink save (itself 0.9 s after the last stroke) the sync starts. Longer than the pause between two words, short enough to look up and see the stroke on the other device. */
export const INK_QUIET_MS = 3_000
/** Someone writes on without a pause: the other devices are at most about this far behind. */
export const INK_MAX_WAIT_MS = 30_000
/** Time between two uploads of ink. The short end bounds small notes to six uploads a minute when every line is followed by a pause. */
export const INK_GAP_MIN_MS = 10_000
/** The long end is the regular round of the engine (AUTO_INTERVAL_MS): that one sends the note anyway. */
export const INK_GAP_MAX_MS = 60_000
/** In between, the gap grows with what the last upload weighed: writing on sends at most about this much per minute, about 1 Mbit/s, which leaves most of a home upload line free. */
export const INK_BYTES_PER_MINUTE = 8 * 1024 * 1024

export type InkPaceState = {
  now: number
  /** The first ink save no sync has been started for yet. */
  waitingSince: number
  /** The last ink save. */
  savedAt: number
  /** When the last upload of notes ended, and what it sent; null before the first one. */
  uploaded: { at: number; bytes: number } | null
}

export const inkUploadGap = (bytes: number) => Math.min(INK_GAP_MAX_MS, Math.max(INK_GAP_MIN_MS, bytes / INK_BYTES_PER_MINUTE * 60_000))

/** How long the sync still waits for saved ink, in milliseconds (0: start now). */
export const inkSyncDelay = ({ now, waitingSince, savedAt, uploaded }: InkPaceState): number => {
  // Whatever another cycle (a text save, a change from another device) sent meanwhile starts the wait anew.
  const since = uploaded ? Math.max(waitingSince, uploaded.at) : waitingSince
  const rested = Math.min(savedAt + INK_QUIET_MS, since + INK_MAX_WAIT_MS)
  const due = uploaded ? Math.max(rested, uploaded.at + inkUploadGap(uploaded.bytes)) : rested
  // A clock that jumped back must not hold the strokes for the size of the jump.
  return Math.min(INK_GAP_MAX_MS, Math.max(0, due - now))
}

/** The notes ink is saved in, and the pages beside a PDF. */
export const isInkNote = (path: string) => /\.(?:famd|fanote)$/iu.test(path)
/**
 * The drawing record of a note (docs/FANOTE_FORMAT.md): the same strokes once more as plain JSON, up to ten times the
 * size of the packed note. Only the web version shows a note's ink from it. It keeps a gap of its own, so that the
 * note does not wait for it and it does not go up with every upload of the note.
 */
export const isInkRecord = (path: string) => /^\.fanotes\/assets\/[^/]+\.json$/iu.test(path)
