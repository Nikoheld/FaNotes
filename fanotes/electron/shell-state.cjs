'use strict'

// Pure helpers for the remembered window geometry and UI zoom. main.cjs does the
// file I/O and Electron calls; everything here is testable without Electron.

const MIN_WIDTH = 940
const MIN_HEIGHT = 640
// Never below this: the layout stays usable down to about 800x560 DIP.
const HARD_MIN_WIDTH = 640
const HARD_MIN_HEIGHT = 440
// A tiling compositor (Hyprland) hands the window a tile: half or a quarter of a 1080p screen is about 930x515. The normal
// minimum (940x640, and the same numbers in the page CSS) would overflow such a tile or cut off the status bar.
const TILING_MIN_WIDTH = 560
const TILING_MIN_HEIGHT = 420
const ZOOM_STEPS = Object.freeze([0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2])

function nearestZoomIndex(factor) {
  let best = 2
  for (let index = 0; index < ZOOM_STEPS.length; index += 1) {
    if (Math.abs(ZOOM_STEPS[index] - factor) < Math.abs(ZOOM_STEPS[best] - factor)) best = index
  }
  return best
}

/**
 * Minimum window size that still fits a small work area (1366x768 at 125 % is about 1093x582 DIP usable): the
 * default 940x640 is cut to the work area, but never below 640x440.
 */
function minimumWindowSize(workArea, { tiling = false } = {}) {
  if (tiling) return { width: TILING_MIN_WIDTH, height: TILING_MIN_HEIGHT }
  const width = Number.isFinite(workArea?.width) && workArea.width > 0 ? workArea.width : MIN_WIDTH
  const height = Number.isFinite(workArea?.height) && workArea.height > 0 ? workArea.height : MIN_HEIGHT
  return {
    width: Math.max(HARD_MIN_WIDTH, Math.min(MIN_WIDTH, Math.floor(width))),
    height: Math.max(HARD_MIN_HEIGHT, Math.min(MIN_HEIGHT, Math.floor(height))),
  }
}

/** Next zoom factor for 'in' | 'out' | 'reset'. Unknown input stays at 100 %. */
function nextZoomFactor(current, action) {
  if (action === 'reset') return 1
  const index = nearestZoomIndex(Number.isFinite(current) ? current : 1)
  const next = action === 'in' ? index + 1 : action === 'out' ? index - 1 : index
  return ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, next))]
}

function sanitizeZoomFactor(value) {
  return Number.isFinite(value) && value >= ZOOM_STEPS[0] && value <= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? nearestStep(value) : 1
}
function nearestStep(value) { return ZOOM_STEPS[nearestZoomIndex(value)] }

/** At least a 120x60 px strip of the window must lie on some display, otherwise the saved position is stale (unplugged monitor). */
function isVisibleOnSomeDisplay(bounds, workAreas) {
  return workAreas.some((area) => {
    const overlapX = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x)
    const overlapY = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y)
    return overlapX >= 120 && overlapY >= 60
  })
}

/**
 * Turn the stored JSON into BrowserWindow options. Returns null when nothing usable
 * was stored, so the caller keeps its defaults. Position is dropped (size kept)
 * when the monitor it was on is gone.
 */
function restoreWindowState(raw, workAreas, defaults = { width: 1480, height: 940 }) {
  if (!raw || typeof raw !== 'object') return null
  const num = (value) => (Number.isFinite(value) ? Math.round(value) : null)
  const width = num(raw.width)
  const height = num(raw.height)
  if (width === null || height === null) return null
  const largest = workAreas.reduce((max, area) => ({ width: Math.max(max.width, area.width), height: Math.max(max.height, area.height) }), { width: 0, height: 0 })
  const minimum = minimumWindowSize(largest.width ? largest : null)
  const options = {
    width: Math.max(minimum.width, Math.min(width, largest.width || defaults.width)),
    height: Math.max(minimum.height, Math.min(height, largest.height || defaults.height)),
    maximized: raw.maximized === true,
  }
  const x = num(raw.x)
  const y = num(raw.y)
  if (x !== null && y !== null && isVisibleOnSomeDisplay({ x, y, width: options.width, height: options.height }, workAreas)) {
    options.x = x
    options.y = y
  }
  return options
}

/** CSS that lets the page follow a window below the 940x620 desktop minimum (tiling sessions only). */
const TILING_PAGE_CSS = 'html body { min-width: 0 !important; min-height: 0 !important; }'

module.exports = { TILING_MIN_HEIGHT, TILING_MIN_WIDTH, TILING_PAGE_CSS, minimumWindowSize, MIN_WIDTH, MIN_HEIGHT, ZOOM_STEPS, nextZoomFactor, sanitizeZoomFactor, isVisibleOnSomeDisplay, restoreWindowState }
