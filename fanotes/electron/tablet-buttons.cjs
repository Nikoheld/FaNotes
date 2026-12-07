'use strict'

const TABLET_BUTTON_ACTIONS = ['ink', 'eraser', 'undo', 'redo', 'pan', 'none', 'os']
const TABLET_BUTTON_IDS = ['pen-tip', 'pen-barrel', 'pen-upper', 'pen-eraser', 'tablet-1', 'tablet-2', 'pen-barrel-hold', 'pen-barrel-double']
// Catalogue ids (src/lib/penActions.ts) such as `tool.pen` or `palette:save`; the renderer checks them against the catalogue.
const ACTION_ID = /^(?:[a-z][a-zA-Z]{1,15}(?:\.[a-zA-Z0-9]{1,24})?|palette:[\w.:-]{1,80})$/

const DEFAULT_TABLET_BUTTON_ACTIONS = Object.freeze({
  'pen-tip': 'ink',
  'pen-barrel': 'eraser',
  'pen-upper': 'pan',
  'pen-eraser': 'eraser',
  'tablet-1': 'undo',
  'tablet-2': 'redo',
  'pen-barrel-hold': 'none',
  'pen-barrel-double': 'none',
})

function sanitizeTabletButtonMap(value) {
  const next = { ...DEFAULT_TABLET_BUTTON_ACTIONS }
  if (!value || typeof value !== 'object') return next
  for (const id of TABLET_BUTTON_IDS) {
    const action = value[id]
    if (typeof action === 'string' && (TABLET_BUTTON_ACTIONS.includes(action) || ACTION_ID.test(action))) next[id] = action
  }
  if (!TABLET_BUTTON_ACTIONS.includes(next['pen-tip'])) next['pen-tip'] = 'ink'
  return next
}

module.exports = {
  TABLET_BUTTON_ACTIONS,
  TABLET_BUTTON_IDS,
  DEFAULT_TABLET_BUTTON_ACTIONS,
  ACTION_ID,
  sanitizeTabletButtonMap,
}
