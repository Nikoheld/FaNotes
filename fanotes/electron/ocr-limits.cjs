'use strict'

const MAX_OCR_THREADS = 4
const DEFAULT_KEEP_ALIVE_MS = 120_000

/**
 * Threads for one recognition: at most 4, at most the cores, at most the user's limit (half the cores, 1 to 4,
 * when the limit is unset), and no more than the caller asked for.
 */
function ocrThreadCount({ cores, configuredLimit, requested } = {}) {
  const logicalCores = Math.max(1, Number.isFinite(cores) ? Math.floor(cores) : 1)
  const configured = Number(configuredLimit)
  const automatic = Math.max(1, Math.min(MAX_OCR_THREADS, Math.floor(logicalCores / 2)))
  const maximum = Number.isSafeInteger(configured) && configured >= 1 ? configured : automatic
  const asked = Number.isSafeInteger(requested) ? requested : maximum
  return Math.max(1, Math.min(MAX_OCR_THREADS, logicalCores, maximum, asked))
}

/** How long an idle OCR model stays loaded: the setting in seconds (0 to 600, at least 1 ms), else two minutes. */
function ocrKeepAliveMs(configuredSeconds) {
  const configured = Number(configuredSeconds)
  return Number.isSafeInteger(configured) && configured >= 0 && configured <= 600
    ? Math.max(1, configured * 1_000)
    : DEFAULT_KEEP_ALIVE_MS
}

module.exports = { DEFAULT_KEEP_ALIVE_MS, MAX_OCR_THREADS, ocrKeepAliveMs, ocrThreadCount }
