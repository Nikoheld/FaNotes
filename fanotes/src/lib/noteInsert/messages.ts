// The one sentence for every reason a note cannot be inserted (codes from electron/note-insert/). Nothing was changed
// whenever one of these is shown.
const MESSAGES: Readonly<Record<string, string>> = {
  'not-a-note': 'Das ist keine FaNotes-Notiz.',
  'source-gone': 'Die Notiz wurde nicht gefunden. Sie wurde verschoben oder gelöscht.',
  'note-gone': 'Die Notiz wurde nicht gefunden. Sie wurde verschoben oder gelöscht.',
  damaged: 'Diese Notiz ist beschädigt und lässt sich nicht einfügen.',
  encrypted: 'Diese Notiz ist verschlüsselt und lässt sich nicht einfügen.',
  newer: 'Diese Notiz braucht eine neuere FaNotes-Version.',
  story: 'Geschichten aus dem Schreibmodus lassen sich nicht in eine Notiz einfügen.',
  'source-too-big': 'Diese Notiz ist zu groß zum Einfügen.',
  empty: 'Diese Notiz ist leer.',
  'missing-picture': 'In dieser Notiz fehlt ein Bild. Es wurde nichts eingefügt.',
  'picture-too-big': 'Ein Bild oder PDF dieser Notiz ist zu groß. Es wurde nichts eingefügt.',
  attachment: 'Diese Notiz enthält einen Anhang, den FaNotes nicht übernehmen kann. Es wurde nichts eingefügt.',
  'too-many-boxes': 'Zusammen wären es mehr als 200 Textfelder. Es wurde nichts eingefügt.',
  'box-too-long': 'Ein Textstück ist zu lang für ein Textfeld. Es wurde nichts eingefügt.',
  'too-many-marks': 'Zusammen wären es mehr als 300 PDF-Markierungen. Es wurde nichts eingefügt.',
  'too-many-annotations': 'Zusammen wären es zu viele Lernmarkierungen. Es wurde nichts eingefügt.',
  'too-many-layers': 'Zusammen wären es mehr als 32 Konstruktionsebenen. Es wurde nichts eingefügt.',
  'too-many-pages': 'Das PDF hätte zu viele Seiten. Es wurde nichts eingefügt.',
  'sheet-too-long': 'Das Blatt würde zu lang. Es wurde nichts eingefügt.',
  'sheet-too-wide': 'Das Blatt würde zu breit. Es wurde nichts eingefügt.',
  'too-big': 'Die Notiz würde zu groß. Es wurde nichts eingefügt.',
  'too-large': 'Die Notiz würde größer als das Upload-Limit des Syncs. Es wurde nichts eingefügt.',
  folded: 'Klappe in dieser Notiz zuerst alle Abschnitte auf.',
  'blocks-in-both': 'Beide Notizen enthalten PDF- oder OneNote-Seiten unter Text. Das lässt sich nicht zusammenlegen, ohne Handschrift zu verschieben.',
  'blocks-into-pages': 'Diese Notiz enthält selbst PDF- oder OneNote-Seiten. In eine PDF-Notiz lässt sie sich nicht einfügen.',
  'side-pages': 'Diese PDF-Notiz hat beschriebene leere Seiten daneben. Sie lässt sich nur in eine PDF-Notiz einfügen.',
  'ink-record': 'Die gespeicherte Handschrift dieser Notiz lässt sich nicht lesen. Es wurde nichts verändert, damit nichts verloren geht.',
  'read-only': 'Diese Notiz ist schreibgeschützt.',
  'note-changed': 'Die Notiz hat sich gerade geändert. Versuche es noch einmal.',
  'undo-changed': 'Der eingefügte Teil wurde seither verändert. Er bleibt stehen, damit nichts verloren geht.',
  'redo-changed': 'Die Notiz hat sich seither verändert. Füge die andere Notiz bitte noch einmal ein.',
  'step-gone': 'Dieses Einfügen lässt sich nicht mehr zurücknehmen.',
  'turned-pages': 'Diese PDF-Notiz hat gedrehte Seiten. Hier lassen sie sich nicht einfügen, ohne Handschrift zu verschieben.',
  live: 'Diese Notiz ist gerade mit anderen geöffnet. Beende zuerst das gemeinsame Bearbeiten.',
  switched: 'Die Notiz wurde gewechselt. Es wurde nichts eingefügt.',
  unsaved: 'Die Notiz ließ sich nicht speichern. Es wurde nichts eingefügt.',
  'protected-pdf': 'Passwortgeschützte PDFs lassen sich nicht einfügen. Entferne zuerst den Passwortschutz.',
}

export const noteInsertMessage = (code: string): string => MESSAGES[code] ?? 'Die Notiz konnte nicht eingefügt werden. Es wurde nichts verändert.'

/** A reason the insertion stopped; `code` as above, `cancelled` when the person stopped it. */
export class NoteInsertProblem extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.name = 'NoteInsertProblem'
    this.code = code
  }
}

export const valueOf = <T,>(answer: { ok: true; value: T } | { ok: false; code: string }): T => {
  if (!answer.ok) throw new NoteInsertProblem(answer.code)
  return answer.value
}
