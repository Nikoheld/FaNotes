// How much one note of a public link may hold. The one place for the server; the apps have the same numbers in
// fanotes/src/lib/sync/share.ts and android/core/.../share/ShareApi.kt (share-limits.test.mjs compares the three).
//
// 20,000 strokes with 240,000 points are about 7 MB of JSON: they fit the 8 MiB body this server and nginx take, next to
// the text. Text boxes: what the editors of both apps allow in a note.
export const SHARE_LIMITS = Object.freeze({
  strokes: 20_000,
  points: 240_000,
  pointsPerStroke: 500,
  textFields: 200,
  textFieldChars: 8000,
})

// What every server and app before 2026-12-23 takes: such a server cuts a larger note without a word. An app therefore
// sends a note above these with schemaVersion 2, which an old server refuses (400) and this one takes whole or not at all.
// An editable link stays here for good: its live document takes one update of at most 2 MiB and 32 MiB in all.
export const SHARE_LIMITS_V1 = Object.freeze({ ...SHARE_LIMITS, strokes: 2500, points: 40_000 })

export const SHARE_BODY_BYTES = 8 * 1024 * 1024

// Reading, checking and storing a full body takes some 60 MB for a moment. A few at once, the others wait their turn
// (their body stays in nginx); too many waiting are told to come back.
const LARGE_BODY_BYTES = 1024 * 1024
const LARGE_AT_ONCE = 3
const LARGE_WAITING = 60

export const createLargeBodyGate = ({ atOnce = LARGE_AT_ONCE, waiting = LARGE_WAITING } = {}) => {
  let running = 0
  const queue = []
  const release = () => {
    const next = queue.shift()
    if (next) next()
    else running -= 1
  }
  /** Waits for a turn when `request` brings a large body (or does not say). Returns the function that ends the turn, or null: too many wait. */
  return async (request) => {
    const declared = Number(request.headers['content-length'] ?? NaN)
    if (declared <= LARGE_BODY_BYTES) return () => {}
    if (running < atOnce) running += 1
    else if (queue.length >= waiting) return null
    else await new Promise((resolve) => { queue.push(resolve) })
    let ended = false
    return () => { if (!ended) { ended = true; release() } }
  }
}
