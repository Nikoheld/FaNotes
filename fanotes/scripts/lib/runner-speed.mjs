// Timing checks measure the runner as much as the app. This helper makes a time budget relative to how fast the
// machine is right now, so a slow CI runner does not fail a check while a real regression still does.
//
// `CALIBRATION` runs in the page (the same V8 and the same CPU the app runs on): a fixed amount of plain JS work, about
// REFERENCE_MS on an idle development machine. `speedFactor` turns the measured times into a factor in [1, MAX_FACTOR]:
// 1 on a machine as fast as the reference, larger on a slower or loaded one, and never above MAX_FACTOR, so a
// regression of several times the budget fails on any runner. A faster machine never gets a tighter budget than the
// documented one.
export const CALIBRATION = `(() => {
  const start = performance.now()
  let total = 0
  for (let index = 0; index < 4e6; index += 1) total += Math.sqrt(index)
  const list = Array.from({ length: 80000 }, (_, index) => (index * 7919) % 10007).sort((left, right) => left - right)
  return performance.now() - start + (total < 0 || list.length < 0 ? 1 : 0)
})()`

/** Milliseconds the calibration takes on an idle development machine (minimum of many runs). */
export const REFERENCE_MS = Number(process.env.FANOTES_CALIBRATION_REFERENCE_MS || 24)
export const MAX_FACTOR = 3

export const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** Calibration timings (ms) -> budget multiplier. Uses the median so one noisy run does not decide. */
export const speedFactor = (calibrations) => {
  if (!calibrations.length) return 1
  return Math.min(MAX_FACTOR, Math.max(1, median(calibrations) / REFERENCE_MS))
}
