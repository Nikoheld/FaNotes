'use strict'

// Where a note's own window opens: pure geometry, testable without Electron (note-popouts.cjs does the rest).

const MIN_WIDTH = 360
const MIN_HEIGHT = 320
const DEFAULT_WIDTH = 760
const DEFAULT_HEIGHT = 920
/** How far a new window is moved when another one already sits exactly there. */
const CASCADE_STEP = 28
/** Positions remembered, newest first. */
const MAX_REMEMBERED = 200

const isRect = (value) => Boolean(value) && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(value[key])) && value.width > 0 && value.height > 0
const clamp = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)))

const overlap = (a, b) => (
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
)

/** Distance between the centres, for a window that lies on no screen any more (its monitor is gone). */
const distance = (a, b) => Math.hypot(a.x + a.width / 2 - (b.x + b.width / 2), a.y + a.height / 2 - (b.y + b.height / 2))

/** The work area a rectangle belongs to: the one it covers most, else the nearest. */
function areaFor(rect, areas) {
  let best = null
  for (const area of areas) {
    const score = overlap(rect, area)
    if (score > 0 && (!best || score > best.score)) best = { area, score }
  }
  if (best) return best.area
  return areas.reduce((nearest, area) => (!nearest || distance(rect, area) < distance(rect, nearest) ? area : nearest), null)
}

/** `rect` moved (and cut, when it is larger) so that all of it lies in one work area. */
function fitIntoAreas(rect, areas) {
  const usable = areas.filter(isRect)
  if (!usable.length) return { ...rect }
  const area = areaFor(rect, usable)
  const width = Math.round(clamp(rect.width, Math.min(MIN_WIDTH, area.width), area.width))
  const height = Math.round(clamp(rect.height, Math.min(MIN_HEIGHT, area.height), area.height))
  return {
    x: Math.round(clamp(rect.x, area.x, area.x + area.width - width)),
    y: Math.round(clamp(rect.y, area.y, area.y + area.height - height)),
    width,
    height,
  }
}

/**
 * Bounds for a note's window. `saved`: where this note's window was last. `at`: the screen point a tab was dropped on.
 * Otherwise beside the main window (`main`), where there is more room. `taken`: the other note windows.
 */
function placePopout({ saved = null, at = null, main = null, areas = [], taken = [] } = {}) {
  let rect
  if (isRect(saved)) rect = { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
  else {
    const usable = areas.filter(isRect)
    const anchor = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x - 1, y: at.y - 1, width: 2, height: 2 } : isRect(main) ? main : usable[0]
    const area = (anchor && usable.length ? areaFor(anchor, usable) : null) ?? { x: 0, y: 0, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }
    const width = Math.min(DEFAULT_WIDTH, area.width)
    const height = Math.min(DEFAULT_HEIGHT, area.height)
    if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) rect = { x: at.x - width / 2, y: at.y - 16, width, height }
    else if (isRect(main)) {
      const roomRight = area.x + area.width - (main.x + main.width)
      const roomLeft = main.x - area.x
      rect = { x: roomRight >= roomLeft ? main.x + main.width : main.x - width, y: main.y, width, height }
    } else rect = { x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2, width, height }
  }
  let placed = fitIntoAreas(rect, areas)
  // A window exactly on top of another one looks like nothing happened.
  for (let tries = 0; tries < taken.length + 1; tries += 1) {
    const covered = taken.some((other) => Math.abs(other.x - placed.x) < CASCADE_STEP / 2 && Math.abs(other.y - placed.y) < CASCADE_STEP / 2)
    if (!covered) break
    const moved = fitIntoAreas({ ...placed, x: placed.x - CASCADE_STEP, y: placed.y + CASCADE_STEP }, areas)
    // No room to the left or below any more: start again from the top right of the area.
    placed = moved.x === placed.x && moved.y === placed.y ? placed : moved
  }
  return placed
}

/** The stored file as `{ key: { x, y, width, height, onTop, at } }`; anything malformed is dropped. */
function parseRemembered(raw) {
  const items = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object' ? raw.items : {}
  const out = {}
  for (const [key, value] of Object.entries(items)) {
    if (!/^[0-9a-f]{24}$/u.test(key) || !isRect(value)) continue
    out[key] = { x: Math.round(value.x), y: Math.round(value.y), width: Math.round(value.width), height: Math.round(value.height), onTop: value.onTop === true, at: Number.isFinite(value.at) ? value.at : 0 }
  }
  return out
}

/** The same list with one window's place in it, cut to the newest ones. */
function remember(items, key, bounds, now) {
  const next = { ...items, [key]: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, onTop: bounds.onTop === true, at: now } }
  const kept = Object.entries(next).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_REMEMBERED)
  return Object.fromEntries(kept)
}

module.exports = { MIN_WIDTH, MIN_HEIGHT, DEFAULT_WIDTH, DEFAULT_HEIGHT, MAX_REMEMBERED, fitIntoAreas, placePopout, parseRemembered, remember }
