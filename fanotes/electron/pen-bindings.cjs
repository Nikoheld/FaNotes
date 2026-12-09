'use strict'

// Structural check of `settings.penBindings` (src/lib/penBindings.ts has the full, catalogue-aware version).
const { ACTION_ID, TABLET_BUTTON_ACTIONS } = require('./tablet-buttons.cjs')

const MODEL_ID = /^[a-z][a-z0-9-]{1,40}$/
const CONTROL_ID = /^[a-z][a-z0-9-]{1,31}$/
const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta']
const MAX_CONTROLS = 64
const MAX_PROFILES = 64

const cleanTrigger = (value) => {
  if (!value || typeof value !== 'object') return null
  if (value.kind === 'key' && typeof value.combo === 'string' && value.combo.length <= 40) {
    const combo = value.combo
    const plus = combo === '+' || combo.endsWith('++')
    const parts = plus ? [...(combo === '+' ? [] : combo.slice(0, -2).split('+')), '+'] : combo.split('+')
    const main = parts[parts.length - 1]
    if (main && !MODS.includes(main) && parts.slice(0, -1).every((part) => MODS.includes(part))) return { kind: 'key', combo: value.combo }
  }
  if (value.kind === 'wheel' && (value.dir === 'up' || value.dir === 'down')) {
    const mods = typeof value.mods === 'string' ? value.mods : ''
    if (mods === '' || mods.split('+').every((part) => MODS.includes(part))) return { kind: 'wheel', dir: value.dir, mods }
  }
  return null
}

function sanitizePenBindings(value) {
  const next = { device: 'auto', profiles: {} }
  if (!value || typeof value !== 'object') return next
  if (typeof value.device === 'string' && (value.device === 'auto' || value.device === 'any' || MODEL_ID.test(value.device))) next.device = value.device
  if (value.profiles && typeof value.profiles === 'object') {
    for (const [id, raw] of Object.entries(value.profiles).slice(0, MAX_PROFILES)) {
      if (!MODEL_ID.test(id) || !raw || typeof raw !== 'object') continue
      const profile = { actions: {}, triggers: {} }
      if (typeof raw.pen === 'string' && MODEL_ID.test(raw.pen)) profile.pen = raw.pen
      for (const [control, action] of Object.entries(raw.actions && typeof raw.actions === 'object' ? raw.actions : {}).slice(0, MAX_CONTROLS)) {
        if (CONTROL_ID.test(control) && typeof action === 'string' && (TABLET_BUTTON_ACTIONS.includes(action) || ACTION_ID.test(action))) profile.actions[control] = action
      }
      for (const [control, trigger] of Object.entries(raw.triggers && typeof raw.triggers === 'object' ? raw.triggers : {}).slice(0, MAX_CONTROLS)) {
        const clean = cleanTrigger(trigger)
        if (CONTROL_ID.test(control) && clean) profile.triggers[control] = clean
      }
      next.profiles[id] = profile
    }
  }
  return next
}

module.exports = { sanitizePenBindings }
