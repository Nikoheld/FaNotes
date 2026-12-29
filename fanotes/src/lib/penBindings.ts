/**
 * Per-tablet pen and key bindings.
 *
 * - `settings.tabletButtons` stays the "any pen" fallback for the pen's own buttons.
 * - `settings.penBindings.profiles[<tablet model id>]` overrides it for one tablet (and holds that tablet's
 *   ExpressKeys, rings and dials, which have no fallback).
 * - ExpressKeys, rings and dials reach the app only as whatever the driver sends (a key combination or a
 *   scroll). A key is bound by *learning* that input. Only learned inputs are ever matched, so nothing here
 *   takes over a normal keyboard shortcut unless the user taught it.
 */
import { isPenActionId, oneShotAction } from './penActions'
import { GENERIC_TABLET_ID, isPenModelId, isTabletModelId, tabletModelById } from './tabletCatalog'
import {
  DEFAULT_TABLET_BUTTON_ACTIONS,
  sanitizeTabletButtonMap,
  type TabletButtonMap,
} from './tabletButtons'

export type PenTrigger =
  | { kind: 'key'; combo: string }
  | { kind: 'wheel'; dir: 'up' | 'down'; mods: string }

export type PenProfile = {
  /** Pen model drawn in the configurator; the tablet's own pen when missing. */
  pen?: string
  /** Control id -> action id. */
  actions: Record<string, string>
  /** Control id -> learned input (ExpressKeys, ring, dial). */
  triggers: Record<string, PenTrigger>
}

export type PenBindings = {
  /** 'auto' follows the detected tablet, 'any' uses only the shared bindings, otherwise a model id. */
  device: string
  profiles: Record<string, PenProfile>
}

export const DEFAULT_PEN_BINDINGS: PenBindings = { device: 'auto', profiles: {} }

const CONTROL_ID = /^[a-z][a-z0-9-]{1,31}$/
const MAX_CONTROLS = 64
const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const

/** Splits `Ctrl+Shift+F5` into modifiers and main key; the plus key itself is a main key (`+`, `Ctrl++`). */
const splitCombo = (value: string): { mods: string[]; main: string } => {
  if (value === '+') return { mods: [], main: '+' }
  if (value.endsWith('++')) return { mods: value.slice(0, -2).split('+'), main: '+' }
  const parts = value.split('+')
  return { mods: parts.slice(0, -1), main: parts[parts.length - 1] }
}

const sanitizeCombo = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length < 1 || value.length > 40) return null
  const { mods, main } = splitCombo(value)
  if (!main || (MODS as readonly string[]).includes(main)) return null
  return mods.every((part) => (MODS as readonly string[]).includes(part)) ? value : null
}

const sanitizeMods = (value: unknown): string | null => {
  if (value === '') return ''
  if (typeof value !== 'string') return null
  const parts = value.split('+')
  return parts.every((part) => (MODS as readonly string[]).includes(part)) ? value : null
}

export const sanitizeTrigger = (value: unknown): PenTrigger | null => {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (raw.kind === 'key') {
    const combo = sanitizeCombo(raw.combo)
    return combo ? { kind: 'key', combo } : null
  }
  if (raw.kind === 'wheel' && (raw.dir === 'up' || raw.dir === 'down')) {
    const mods = sanitizeMods(raw.mods ?? '')
    return mods === null ? null : { kind: 'wheel', dir: raw.dir, mods }
  }
  return null
}

const sanitizeProfile = (value: unknown): PenProfile => {
  const profile: PenProfile = { actions: {}, triggers: {} }
  if (!value || typeof value !== 'object') return profile
  const raw = value as Record<string, unknown>
  if (isPenModelId(raw.pen)) profile.pen = raw.pen
  if (raw.actions && typeof raw.actions === 'object') {
    for (const [control, action] of Object.entries(raw.actions as Record<string, unknown>).slice(0, MAX_CONTROLS)) {
      if (CONTROL_ID.test(control) && isPenActionId(action)) profile.actions[control] = action
    }
  }
  if (raw.triggers && typeof raw.triggers === 'object') {
    for (const [control, trigger] of Object.entries(raw.triggers as Record<string, unknown>).slice(0, MAX_CONTROLS)) {
      const clean = sanitizeTrigger(trigger)
      if (CONTROL_ID.test(control) && clean) profile.triggers[control] = clean
    }
  }
  return profile
}

export const sanitizePenBindings = (value: unknown): PenBindings => {
  const next: PenBindings = { device: 'auto', profiles: {} }
  if (!value || typeof value !== 'object') return next
  const raw = value as Record<string, unknown>
  if (raw.device === 'auto' || raw.device === 'any' || isTabletModelId(raw.device)) next.device = raw.device as string
  if (raw.profiles && typeof raw.profiles === 'object') {
    for (const [id, profile] of Object.entries(raw.profiles as Record<string, unknown>)) {
      if (isTabletModelId(id)) next.profiles[id] = sanitizeProfile(profile)
    }
  }
  return next
}

/** The profile in force: the chosen tablet, or the detected one (else the generic tablet) when the choice is 'auto'. */
export const activeProfileId = (bindings: PenBindings | undefined, detectedModel: string | null | undefined): string | null => {
  const device = bindings?.device ?? 'auto'
  if (device === 'any') return null
  if (device === 'auto') return isTabletModelId(detectedModel) ? detectedModel : GENERIC_TABLET_ID
  return isTabletModelId(device) ? device : null
}

/** The saved profile of a tablet; one that got its own entry in the catalogue later starts with the bindings of the entry it was shown as before. */
export const profileOf = (bindings: PenBindings | undefined, id: string | null): PenProfile | undefined => {
  if (!id || !bindings) return undefined
  const before = tabletModelById(id)?.splitFrom
  return bindings.profiles[id] ?? (before ? bindings.profiles[before] : undefined)
}

/** The action of one control: the active profile first, then the shared pen bindings, then nothing. */
export const resolveControlAction = (
  tabletButtons: unknown,
  bindings: PenBindings | undefined,
  profileId: string | null,
  control: string,
): string => {
  // The tip always writes on the ink path (see effectiveTabletButtons), so a profile entry for it never applies.
  const own = control !== 'pen-tip' ? profileOf(bindings, profileId)?.actions[control] : undefined
  if (own) return own
  const shared = sanitizeTabletButtonMap(tabletButtons) as Record<string, string>
  return shared[control] ?? 'none'
}

/**
 * Sets the action of one pen button where the action in force comes from: the active tablet's profile when it
 * overrides that button, else the shared pen bindings. Settings and the 3D configurator then always agree.
 */
export const assignControlAction = (
  tabletButtons: unknown,
  bindings: PenBindings | undefined,
  profileId: string | null,
  control: string,
  action: string,
): { tabletButtons: TabletButtonMap; penBindings: PenBindings } => {
  const shared = sanitizeTabletButtonMap(tabletButtons)
  const clean = sanitizePenBindings(bindings)
  const profile = profileOf(clean, profileId)
  if (profile && control !== 'pen-tip' && profile.actions[control]) {
    clean.profiles[profileId!] = { ...profile, actions: { ...profile.actions, [control]: action } }
    return { tabletButtons: shared, penBindings: clean }
  }
  return { tabletButtons: sanitizeTabletButtonMap({ ...shared, [control]: action }), penBindings: clean }
}

/** The pen's own buttons for the ink path, with the active tablet's overrides applied. */
export const effectiveTabletButtons = (
  tabletButtons: unknown,
  bindings: PenBindings | undefined,
  profileId: string | null,
): TabletButtonMap => {
  const base = sanitizeTabletButtonMap(tabletButtons)
  const overrides = profileOf(bindings, profileId)?.actions
  if (!overrides) return base
  const next: TabletButtonMap = { ...base }
  for (const control of Object.keys(DEFAULT_TABLET_BUTTON_ACTIONS)) {
    const action = overrides[control]
    if (action && control !== 'pen-tip') (next as Record<string, string>)[control] = action
  }
  return next
}

// ---- Learned inputs -------------------------------------------------------------------------------------------

export type KeyLike = { key: string; code?: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }

const PURE_MODIFIER = /^(Control|Shift|Alt|AltGraph|Meta|OS|Hyper|Super|CapsLock|NumLock|ScrollLock|Fn|FnLock)$/

const modsOf = (event: Pick<KeyLike, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>) => [
  event.ctrlKey ? 'Ctrl' : '',
  event.altKey ? 'Alt' : '',
  event.shiftKey ? 'Shift' : '',
  event.metaKey ? 'Meta' : '',
].filter(Boolean).join('+')

/** Stable text for a key event, for example `Ctrl+Shift+F5`; null for a bare modifier press. */
export const comboFromKeyEvent = (event: KeyLike): string | null => {
  if (!event.key || PURE_MODIFIER.test(event.key)) return null
  let main = event.key
  const code = event.code ?? ''
  if (/^Key[A-Z]$/.test(code)) main = code.slice(3)
  else if (/^Digit\d$/.test(code)) main = code.slice(5)
  else if (event.key === ' ') main = 'Space'
  else if (event.key === 'Unidentified' && code) main = code
  else if (event.key.length === 1) main = event.key.toUpperCase()
  const mods = modsOf(event)
  return mods ? `${mods}+${main}` : main
}

/** A plain printable key (no Ctrl, Alt or Meta): it must never fire while the user types. */
export const isPlainTextCombo = (combo: string) => {
  const { mods, main } = splitCombo(combo)
  return !mods.includes('Ctrl') && !mods.includes('Alt') && !mods.includes('Meta') && (main.length === 1 || main === 'Space')
}

export const wheelTriggerFromEvent = (event: { deltaY: number; deltaX?: number } & Pick<KeyLike, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): PenTrigger | null => {
  if (!event.deltaY || Math.abs(event.deltaY) < Math.abs(event.deltaX ?? 0)) return null
  return { kind: 'wheel', dir: event.deltaY < 0 ? 'up' : 'down', mods: modsOf(event) }
}

export const triggerKey = (trigger: PenTrigger) => (
  trigger.kind === 'key' ? `key:${trigger.combo}` : `wheel:${trigger.dir}:${trigger.mods}`
)

export const triggerLabel = (trigger: PenTrigger) => (
  trigger.kind === 'key' ? trigger.combo : `${trigger.mods ? `${trigger.mods}+` : ''}Scroll ${trigger.dir === 'up' ? '↑' : '↓'}`
)

export type TriggerEntry = { control: string; action: string }

/**
 * Lookup of learned inputs to actions for the active profile. The tablet's own profile wins over the shared
 * "generic" profile, so learning keys on the generic tablet works for any tablet that has no profile of its own.
 */
export const buildTriggerIndex = (
  bindings: PenBindings | undefined,
  profileId: string | null,
  genericId: string,
): Map<string, TriggerEntry> => {
  const index = new Map<string, TriggerEntry>()
  if (!bindings) return index
  for (const id of [profileId, genericId]) {
    const profile = profileOf(bindings, id)
    if (!profile) continue
    for (const [control, trigger] of Object.entries(profile.triggers)) {
      const key = triggerKey(trigger)
      const action = profile.actions[control] ?? 'none'
      if (!index.has(key) && action !== 'none' && action !== 'os') index.set(key, { control, action: oneShotAction(action) })
    }
  }
  return index
}

export const hasLearnedTriggers = (bindings: PenBindings | undefined) => (
  Boolean(bindings) && Object.values(bindings!.profiles).some((profile) => Object.keys(profile.triggers).length > 0)
)

/** A learned input needs a control that exists on the tablet; used when the model's layout changes. */
export const controlExists = (modelId: string, control: string) => {
  const model = tabletModelById(modelId)
  if (!model) return false
  return model.keys.some((key) => key.id === control) || model.rings.some((ring) => [ring.up, ring.down, ring.button].includes(control))
}
