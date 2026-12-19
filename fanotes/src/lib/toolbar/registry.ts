// The toolbar item registry: every customizable item of every note toolbar, with a stable id.
//
// HOW TO REGISTER A NEW ITEM (e.g. "Insert PDF", a new AI menu entry):
//   1. Add one entry to the `items` list of the right surface below. `id` is stable and never reused or renamed:
//      profiles store ids. `label` is the German UI string (add its English text to resources/i18n/en.json).
//      `placement` is where the item sits by default ('bar', 'more' or 'hidden'); `allowed` says where users may put it
//      (omit it for both; use ['bar'] for a widget that has no menu form, ['more'] for a form-like menu section).
//      Put it where it belongs in the list: that is its default position. Users who never touched that
//      toolbar get it there at once; users with a custom layout get it at the same spot relative to its
//      neighbours, unless they hid it explicitly (they never hid something that did not exist yet).
//   2. Render it in the component of the surface: look the id up in the surface layout
//      (`useToolbarSurface('main')`: `layout.bar` / `layout.more` hold the ids in the user's order) and draw it as a
//      button (bar) and/or a menu row (more). The component skips ids it does not know, so an older app keeps
//      working with a profile written by a newer one.
//   3. Never delete an id that shipped: stop rendering it and keep the entry with `retired: true` (users' profiles
//      still mention it, and the customize dialog does not list retired items).
//   Keyboard shortcuts must not depend on the item being drawn: bind them in the editor, not in the button.
import { translateUiText } from '../../i18n'

export type ToolbarSurfaceId = 'main' | 'format' | 'ink' | 'pdf'
export type ToolbarPlace = 'bar' | 'more'
export type ToolbarPlacement = ToolbarPlace | 'hidden'

export type ToolbarItemDef = {
  /** Stable id, unique inside its surface. Stored in profiles: never rename. */
  id: string
  /** German label (translated through en.json). */
  label: string
  /** Where the item sits for a user who changed nothing. `hidden`: not drawn until the user shows it. */
  placement: ToolbarPlacement
  /** Where the user may put it; both when omitted. */
  allowed?: readonly ToolbarPlace[]
  /** Menu section (the "more" menu groups neighbours of one section under one heading). */
  section?: string
  /** Kept for old profiles, no longer drawn, not listed in the dialog. */
  retired?: boolean
}

export type ToolbarSurfaceDef = {
  id: ToolbarSurfaceId
  /** German name of the toolbar in the dialog. */
  label: string
  /** One line saying where the toolbar shows. */
  hint: string
  items: readonly ToolbarItemDef[]
}

const bar = (id: string, label: string, extra: Partial<ToolbarItemDef> = {}): ToolbarItemDef => ({ id, label, placement: 'bar', ...extra })
const hidden = (id: string, label: string, extra: Partial<ToolbarItemDef> = {}): ToolbarItemDef => ({ id, label, placement: 'hidden', ...extra })
const more = (id: string, label: string, extra: Partial<ToolbarItemDef> = {}): ToolbarItemDef => ({ id, label, placement: 'more', ...extra })

export const TOOLBAR_SURFACES: readonly ToolbarSurfaceDef[] = [
  {
    id: 'format',
    label: 'Text formatieren',
    hint: 'Textnotizen: Fett, Listen, Überschriften',
    items: [
      bar('heading', 'Überschrift'),
      bar('bold', 'Fett'),
      bar('italic', 'Kursiv'),
      bar('underline', 'Unterstrichen'),
      bar('strike', 'Durchgestrichen'),
      bar('highlight', 'Hervorheben'),
      bar('inlineCode', 'Code'),
      bar('link', 'Link'),
      bar('bulletList', 'Aufzählung'),
      bar('numberedList', 'Nummerierte Liste'),
      bar('checklist', 'Aufgabenliste'),
      bar('quote', 'Zitat'),
      more('subscript', 'Tiefgestellt', { section: 'text' }),
      more('superscript', 'Hochgestellt', { section: 'text' }),
      more('marks', 'Formatierungszeichen anzeigen', { section: 'text' }),
      more('table', 'Tabelle einfügen', { section: 'block', allowed: ['more'] }),
      more('mathBlock', 'Mathematikblock', { section: 'block' }),
      more('details', 'Einklappbarer Bereich', { section: 'block' }),
      more('codeBlock', 'Codeblock', { section: 'block' }),
      more('horizontalRule', 'Trennlinie', { section: 'block' }),
      more('latex', 'Formel (einfaches LaTeX)', { section: 'formula', allowed: ['more'] }),
    ],
  },
  {
    id: 'main',
    label: 'Notiz-Werkzeugleiste',
    hint: 'Rechts oben in jeder Notiz und im Menü „Weitere Notizaktionen“',
    items: [
      bar('paper', 'Papierart', { allowed: ['bar'] }),
      bar('tags', 'Schlagwörter', { allowed: ['bar'] }),
      bar('book', 'Buchansicht', { allowed: ['bar'] }),
      bar('backup', 'Backup', { allowed: ['bar'] }),
      bar('linkStyles', 'Verlinkungsstil', { allowed: ['bar'] }),
      bar('linkPlace', 'Verlinkung setzen', { section: 'tools' }),
      bar('textField', 'Textfeld einfügen', { section: 'tools' }),
      bar('importSheet', 'Arbeitsblatt importieren', { section: 'tools' }),
      bar('ai', 'AI-Assistent', { section: 'tools' }),
      bar('fullscreen', 'Vollbild', { section: 'tools' }),
      more('outline', 'Gliederung anzeigen', { section: 'view' }),
      more('insertDate', 'Datum einfügen', { section: 'write' }),
      more('insertDateTime', 'Datum und Uhrzeit einfügen', { section: 'write' }),
      more('insertPdf', 'PDF einfügen', { section: 'write' }),
      more('insertNote', 'Notiz einfügen', { section: 'write' }),
      more('toggleTask', 'Aufgabe umschalten', { section: 'write' }),
      more('duplicate', 'Notiz duplizieren', { section: 'file' }),
      more('wikiLink', 'Wiki-Link kopieren', { section: 'file' }),
      more('export', 'Exportieren', { section: 'file', allowed: ['more'] }),
      more('history', 'Versionsverlauf', { section: 'file' }),
      more('split', 'Geteilte Ansicht', { section: 'file' }),
      more('popOut', 'In eigenem Fenster öffnen', { section: 'file' }),
      more('reveal', 'Im Dateimanager zeigen', { section: 'file' }),
    ],
  },
  {
    id: 'ink',
    label: 'Stift und Zeichnen',
    hint: 'Handschrift- und Zeichennotizen',
    items: [
      bar('write', 'Schreiben'),
      bar('draw', 'Marker'),
      bar('fill', 'Füllen'),
      bar('eraser', 'Radierer'),
      bar('lasso', 'Lasso'),
      bar('figures', 'Figuren'),
      bar('ruler', 'Lineal'),
      bar('textToHandwriting', 'Text → Handschrift'),
      more('setSquare', 'Geodreieck'),
      more('compass', 'Zirkel'),
      more('graph', 'Funktionsgraph einfügen'),
      more('midpoint', 'Mittelpunkt'),
      more('constructionMode', 'Konstruktionsmodus'),
      more('constructionLayers', 'Konstruktionsebenen'),
      more('constructionVisible', 'Konstruktion anzeigen'),
      more('laser', 'Laserpointer'),
      more('mathSolver', 'Mathe-Löser'),
      more('mathChecker', 'Mathe-Korrigierer'),
      more('convertArea', 'Bereich konvertieren'),
      more('convertPage', 'Seite konvertieren'),
      more('penOnly', 'Nur Stift'),
    ],
  },
  {
    id: 'pdf',
    label: 'PDF-Notizen',
    hint: 'Die Leiste über der PDF-Seite',
    items: [
      bar('search', 'Im PDF suchen'),
      bar('thumbs', 'Miniaturen'),
      bar('markSelection', 'Auswahl markieren'),
      bar('sidePages', 'Leere Seiten daneben'),
      bar('formFields', 'Formularfelder'),
      more('outline', 'PDF-Gliederung'),
      more('rotate', 'Seite drehen'),
      more('organize', 'Seiten verwalten'),
      more('copyLink', 'Link zu dieser Seite kopieren'),
      // Zoom to width or page: in the zoom menu and on Ctrl+0 by default; not on the bar.
      hidden('fitWidth', 'An Breite anpassen'),
      hidden('fitPage', 'Ganze Seite'),
    ],
  },
]

export const toolbarSurface = (id: ToolbarSurfaceId): ToolbarSurfaceDef => TOOLBAR_SURFACES.find((surface) => surface.id === id) ?? TOOLBAR_SURFACES[0]

export const toolbarItemAllowed = (item: ToolbarItemDef): readonly ToolbarPlace[] => item.allowed ?? ['bar', 'more']

/** Label of an item in the UI language. */
export const toolbarLabel = (label: string) => translateUiText(label)
