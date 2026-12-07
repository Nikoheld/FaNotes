// "Was ist neu": show rules and card validation. Pure and import-free so the node check
// (scripts/check-whats-new.mjs) can load it directly. The card format is documented in resources/whats-new/README.md.

/** lucide icon names a card may use (kebab-case). The component maps each name to its icon; keep both in sync. */
export const WHATS_NEW_ICONS = [
  'sparkles', 'file-text', 'file-up', 'presentation', 'zap', 'keyboard', 'undo-2', 'mouse-pointer-click', 'pin', 'clock',
  'palette', 'pen-tool', 'highlighter', 'layout-dashboard', 'layout-panel-left', 'tablet', 'users', 'search', 'replace',
  'menu', 'app-window', 'moon', 'sun', 'shield-check', 'cloud', 'share-2', 'folder', 'image', 'wand-2', 'bell', 'rocket',
  'heart', 'bug', 'languages', 'book-open', 'calculator', 'download', 'settings', 'star', 'layers',
] as const
export type WhatsNewIcon = (typeof WHATS_NEW_ICONS)[number]

/** Small built-in illustrations a spotlight page may show (drawn inline by the app, no network, no image files). */
export const WHATS_NEW_ILLUSTRATIONS = ['collab', 'documents', 'layout', 'theme', 'fanote', 'toolbar', 'storage'] as const
export type WhatsNewIllustration = (typeof WHATS_NEW_ILLUSTRATIONS)[number]

export const WHATS_NEW_PLATFORMS = ['desktop', 'android', 'web'] as const
export type WhatsNewPlatform = (typeof WHATS_NEW_PLATFORMS)[number]

export type WhatsNewHighlight = { icon: WhatsNewIcon; title: string; text: string; platforms?: WhatsNewPlatform[]; draft?: boolean }
export type WhatsNewPage = { icon: WhatsNewIcon; headline: string; text: string; illustration?: WhatsNewIllustration; platforms?: WhatsNewPlatform[]; draft?: boolean }
export type WhatsNewCard = { version: string; title: string; intro: string; highlights: WhatsNewHighlight[]; pages?: WhatsNewPage[]; overview?: boolean }

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/u
const ANY = /^(\d+)\.(\d+)\.(\d+)(?:-(?:beta\.\d+|alpha\.\d+|nightly\.\d{14}\.[a-f0-9]{7,40}))?$/u

export const isStableVersion = (version: string) => STABLE.test(version)
/** `2026.11.6-beta.1` -> `2026.11.6`; null when the string is not a release version. */
export const baseVersion = (version: string): string | null => {
  const match = ANY.exec(version)
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null
}
const triple = (version: string) => (STABLE.exec(version) ?? []).slice(1, 4).map(Number)
/** Compares two stable versions (x.y.z). */
export const compareStable = (a: string, b: string) => {
  const left = triple(a)
  const right = triple(b)
  for (let i = 0; i < 3; i += 1) if (left[i] !== right[i]) return left[i] - right[i]
  return 0
}

export type WhatsNewDecision =
  | { action: 'show'; cardVersion: string; markSeen: string }
  | { action: 'mark'; markSeen: string }
  | { action: 'none' }

/**
 * Decides what the app does right after it started.
 * - Beta, alpha and nightly builds never show a card and never record anything.
 * - A fresh install (onboarding still required, nothing recorded) records the current version silently: onboarding owns it.
 * - Otherwise the newest card that is not newer than this version and newer than the last seen one is shown once;
 *   a user who skipped versions therefore sees only the newest card. Showing records the current version at once,
 *   so the card never appears twice, even when the app is closed with the card open.
 */
export function decideWhatsNew(input: { currentVersion: string; lastSeen: string; onboardingRequired: boolean; cardVersions: readonly string[]; enabled?: boolean }): WhatsNewDecision {
  const { currentVersion, lastSeen, onboardingRequired, cardVersions } = input
  // Unpackaged runs without the QA version override: nothing is shown and nothing is recorded.
  if (input.enabled === false) return { action: 'none' }
  if (!isStableVersion(currentVersion)) return { action: 'none' }
  const seen = isStableVersion(lastSeen) ? lastSeen : ''
  if (!seen && !lastSeen && onboardingRequired) return { action: 'mark', markSeen: currentVersion }
  if (seen && compareStable(seen, currentVersion) >= 0) return { action: 'none' }
  const newest = [...cardVersions].filter(isStableVersion).filter((v) => compareStable(v, currentVersion) <= 0).sort(compareStable).at(-1)
  if (newest && (!seen || compareStable(newest, seen) > 0)) return { action: 'show', cardVersion: newest, markSeen: currentVersion }
  // Nothing to show for this update: remember it so a later card file for an older version cannot pop up afterwards.
  return { action: 'mark', markSeen: currentVersion }
}

/**
 * What to do with a decision while the first-run setup is still open (settings cannot be saved yet):
 * - `record-later`: a fresh install only records its version after the setup;
 * - `decide-again`: an upgrade whose card is due keeps it for after the setup instead of dropping and recording it;
 * - `proceed`: no setup is pending.
 */
export const whatsNewDuringOnboarding = (decision: WhatsNewDecision, onboardingRequired: boolean): 'proceed' | 'record-later' | 'decide-again' =>
  !onboardingRequired ? 'proceed' : decision.action === 'show' ? 'decide-again' : 'record-later'

/** Card versions from the file names (`2026.11.6.json`), newest first. */
export const cardVersionsFromFiles = (files: readonly string[]) =>
  files.map((file) => /(\d+\.\d+\.\d+)\.json$/u.exec(file)?.[1]).filter((v): v is string => Boolean(v)).sort((a, b) => compareStable(b, a))

/** The newest card an explicit "Was ist neu" request opens: the one for this version, else the newest older one, else the newest. */
export const cardForManualOpen = (currentVersion: string, cardVersions: readonly string[]) => {
  const sorted = [...cardVersions].sort((a, b) => compareStable(b, a))
  const base = baseVersion(currentVersion)
  return (base && sorted.find((v) => compareStable(v, base) <= 0)) ?? sorted[0] ?? null
}

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value)

/** Every translatable string of a card, in reading order. */
export function cardStrings(card: WhatsNewCard): string[] {
  const out = [card.title, card.intro]
  for (const item of card.highlights ?? []) out.push(item.title, item.text)
  for (const page of card.pages ?? []) out.push(page.headline, page.text)
  return out.filter((value): value is string => typeof value === 'string')
}

/** Returns a list of problems (empty = valid). `fileVersion` is the version in the file name. */
export function validateCard(card: unknown, fileVersion: string, options: { release?: boolean } = {}): string[] {
  const errors: string[] = []
  if (!card || typeof card !== 'object' || Array.isArray(card)) return ['card is not an object']
  const c = card as Record<string, unknown>
  const allowed = new Set(['version', 'title', 'intro', 'highlights', 'pages', 'overview'])
  for (const key of Object.keys(c)) if (!allowed.has(key)) errors.push(`unknown field "${key}"`)
  if (c.version !== fileVersion) errors.push(`version "${String(c.version)}" must equal the file name (${fileVersion})`)
  if (!isStableVersion(fileVersion)) errors.push('file name must be <stable version>.json, e.g. 2026.11.6.json')
  if (!text(c.title, 60)) errors.push('title: 1-60 characters, no leading or trailing space')
  if (!text(c.intro, 160)) errors.push('intro: 1-160 characters')
  const checkCommon = (where: string, item: Record<string, unknown>, keys: string[]) => {
    for (const key of Object.keys(item)) if (![...keys, 'platforms', 'draft'].includes(key)) errors.push(`${where}: unknown field "${key}"`)
    if (!oneOf(WHATS_NEW_ICONS, item.icon)) errors.push(`${where}: icon "${String(item.icon)}" is not in the allowed list (src/lib/whatsNew.ts)`)
    if (item.draft !== undefined && typeof item.draft !== 'boolean') errors.push(`${where}: draft must be true or false`)
    if (options.release && item.draft === true) errors.push(`${where}: still marked draft (release check)`)
    if (item.platforms !== undefined) {
      const p = item.platforms
      if (!Array.isArray(p) || p.length === 0 || !p.every((x) => oneOf(WHATS_NEW_PLATFORMS, x)) || new Set(p).size !== p.length) errors.push(`${where}: platforms must be a non-empty list of ${WHATS_NEW_PLATFORMS.join('/')}`)
    }
  }
  if (!Array.isArray(c.highlights) || c.highlights.length < 1 || c.highlights.length > 10) errors.push("highlights: 1-10 entries")
  else c.highlights.forEach((raw, i) => {
    const where = `highlights[${i}]`
    if (!raw || typeof raw !== 'object') { errors.push(`${where}: not an object`); return }
    const item = raw as Record<string, unknown>
    checkCommon(where, item, ['icon', 'title', 'text'])
    if (!text(item.title, 40)) errors.push(`${where}.title: 1-40 characters`)
    if (!text(item.text, 110)) errors.push(`${where}.text: 1-110 characters (one line)`)
  })
  // The desktop app is the only reader today and hides items that do not list `desktop`, so a card needs at least one desktop highlight or it opens empty.
  if (Array.isArray(c.highlights) && c.highlights.length > 0 && !c.highlights.some((raw) => {
    const platforms = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).platforms : undefined
    return platforms === undefined || (Array.isArray(platforms) && platforms.includes('desktop'))
  })) errors.push('highlights: at least one highlight must apply to desktop (no "platforms", or one that lists "desktop")')
  if (c.overview !== undefined && typeof c.overview !== 'boolean') errors.push('overview: must be true or false')
  // Hard owner rule: a card has at most 3 pages in total, counting the overview page (hero + highlight list) when it is shown.
  const overviewShown = c.overview !== false
  if (c.overview === false && (!Array.isArray(c.pages) || c.pages.length < 1)) errors.push('overview: false needs at least one page')
  if (c.pages !== undefined) {
    if (!Array.isArray(c.pages) || c.pages.length + (overviewShown ? 1 : 0) > 3) errors.push('pages: at most 3 pages in total, counting the overview page (set "overview": false to use all 3 for spotlight pages)')
    else c.pages.forEach((raw, i) => {
      const where = `pages[${i}]`
      if (!raw || typeof raw !== 'object') { errors.push(`${where}: not an object`); return }
      const item = raw as Record<string, unknown>
      checkCommon(where, item, ['icon', 'headline', 'text', 'illustration'])
      if (!text(item.headline, 60)) errors.push(`${where}.headline: 1-60 characters`)
      if (!text(item.text, 420)) errors.push(`${where}.text: 1-420 characters (2-3 sentences)`)
      if (item.illustration !== undefined && !oneOf(WHATS_NEW_ILLUSTRATIONS, item.illustration)) errors.push(`${where}.illustration must be one of ${WHATS_NEW_ILLUSTRATIONS.join(', ')}`)
    })
  }
  return errors
}
