/** Pen palette (OneNote-like, saturated). Order is kept: black, blue, purple, red, orange, green. */
export const PEN_COLOR_CHOICES = ['#000000', '#1a56f0', '#8a2be2', '#e81123', '#ff8c00', '#10a33a'] as const

/** Drawing colours of the studio card and the drawing strip. */
export const ART_COLOR_CHOICES = [
  '#000000', '#ffffff', '#6b7280', '#e81123', '#ff8c00', '#ffd000', '#10a33a',
  '#00b294', '#00a8e8', '#1a56f0', '#5b2fd6', '#8a2be2', '#e3008c', '#8b4513',
] as const

/** Colours of the Wacom quick menu ring in drawing mode (Textmarker yellow first). */
export const QUICK_ART_COLOR_CHOICES = ['#ffd000', '#10a33a', '#00a8e8', '#e3008c', '#ff8c00', '#5b2fd6', '#e81123', '#000000'] as const

export const DEFAULT_PEN_COLOR = '#000000'

/** Old default colours to their saturated replacements. Only saved selections move; strokes stay. */
const LEGACY_PEN_COLORS: Readonly<Record<string, string>> = {
  '#191c24': '#000000',
  '#202333': '#000000',
  '#3d52d5': '#1a56f0',
  '#2457d6': '#1a56f0',
  '#7654d6': '#8a2be2',
  '#7a4dd6': '#8a2be2',
  '#d74769': '#e81123',
  '#d23b4a': '#e81123',
  '#df7627': '#ff8c00',
  '#138d75': '#10a33a',
  '#1f8a4c': '#10a33a',
  '#e2a21b': '#ffb900',
}

export const migratePenColor = (color: string): string => {
  if (typeof color !== 'string') return color
  return LEGACY_PEN_COLORS[color.trim().toLowerCase()] ?? color
}

/** Migrate a saved recent-colour list and drop the duplicates that appear afterwards. */
export const migrateRecentColors = (colors: readonly string[]): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const color of colors) {
    const next = migratePenColor(color).toLowerCase()
    if (seen.has(next)) continue
    seen.add(next)
    out.push(next)
  }
  return out
}
