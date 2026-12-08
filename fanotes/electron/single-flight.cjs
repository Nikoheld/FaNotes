'use strict'

/**
 * Wraps an async job so that callers arriving while it runs share that one run (and its result or error).
 * Once it settles, the next call starts a new run.
 */
function singleFlight(job) {
  let running = null
  return () => {
    running ??= Promise.resolve().then(job).finally(() => { running = null })
    return running
  }
}

module.exports = { singleFlight }
