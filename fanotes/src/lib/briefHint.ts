/**
 * Trivial hints ("nothing to undo", "open a note first") say one small thing and need no reading time.
 * They stay about a second, are drawn small and without a close button, and a second one replaces the
 * first (its time restarts) instead of stacking. Hints with an action, an error or a longer explanation
 * keep their normal time and look. The texts are the German source strings (the i18n lookup keys).
 */
export const BRIEF_HINT_MS = 1_000
/** A full sentence needs a moment to read. */
export const BRIEF_HINT_LONG_MS = 2_000
/** Texts up to this many characters (the German source; the shown language is about as long) count as short. */
export const BRIEF_HINT_SHORT_CHARS = 35

export const briefHintMs = (text: string): number => (text.length <= BRIEF_HINT_SHORT_CHARS ? BRIEF_HINT_MS : BRIEF_HINT_LONG_MS)

const BRIEF_HINT_TEXTS = new Set([
  // Drawing board: history, layers, shapes, pan mode
  'Nichts rückgängig zu machen.',
  'Nichts wiederherzustellen.',
  'Ebene ist gesperrt',
  'Diese Fläche ist nicht geschlossen.',
  'Tippe in eine geschlossene Fläche.',
  'Schwenkmodus aus.',
  // App: nothing to act on
  'Kein kürzlich geschlossener Tab.',
  'Öffne zuerst eine Notiz.',
  'Öffne zuerst ein PDF.',
  'Diese Aktion ist hier gerade nicht verfügbar.',
  'Markiere zuerst Text für die Karteikarte.',
  'Diese Notiz ist keine Tagesnotiz.',
  'In der Zwischenablage ist kein Bild.',
  'Mit Strg+V einfügen.',
  'Wechsle zur Tastatur, um Text einzufügen.',
  'Eine PDF-Notiz bleibt die Datei selbst.',
  'Auf dieser Notiz sind schon 200 Textfelder.',
  'Öffne zuerst eine Notiz, um eine Verlinkung zu setzen.',
  'Öffne zuerst eine Notiz, um ein Textfeld einzufügen.',
  'Öffne zuerst eine Notiz, dann Bild einfügen.',
  'Öffne zuerst eine Notiz, dann PDF einfügen.',
  'Öffne eine Notiz im Editor, um sie zu formatieren.',
  'Öffne eine Notiz im Editor, um sie zu exportieren.',
  'Öffne eine Markdown-Notiz, um das Datum einzufügen.',
  'Wechsle zur Tastatur, um das Datum in den Text zu setzen.',
])

export const isBriefHint = (text: string | null | undefined): boolean => (
  text != null && BRIEF_HINT_TEXTS.has(text)
)
