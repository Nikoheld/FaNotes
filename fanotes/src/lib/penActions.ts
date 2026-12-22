/**
 * Everything a pen button, tablet key, ring or dial can be bound to, plus the small command registry
 * that runs it.
 *
 * Other parts of the app register their commands with `registerPenCommands`; the bindings runtime and the
 * configurator only ever call `runPenCommand(id)`. The `construction.*` actions are forwarded to
 * `runConstructionCommand` (lib/constructionCommands.ts), which the drawing board backs.
 */

import { runConstructionCommand, type ConstructionCommandId } from './constructionCommands'

/** Actions with held-button semantics, handled directly by the ink pointer path (see tabletButtons.ts). */
export const LEGACY_PEN_ACTIONS = ['ink', 'eraser', 'undo', 'redo', 'pan', 'none', 'os'] as const
export type LegacyPenAction = (typeof LEGACY_PEN_ACTIONS)[number]

export type PenActionGroup =
  | 'basic' | 'tools' | 'construction' | 'edit' | 'view' | 'color' | 'pages' | 'app' | 'palette'

export const PEN_ACTION_GROUPS: ReadonlyArray<{ id: PenActionGroup; label: string }> = [
  { id: 'basic', label: 'Grundfunktionen' },
  { id: 'tools', label: 'Werkzeuge' },
  { id: 'construction', label: 'Konstruktion' },
  { id: 'edit', label: 'Bearbeiten' },
  { id: 'view', label: 'Ansicht' },
  { id: 'color', label: 'Farbe und Breite' },
  { id: 'pages', label: 'Seiten und Notizen' },
  { id: 'app', label: 'App' },
  { id: 'palette', label: 'Befehlspalette' },
]

export type PenActionDef = {
  id: string
  label: string
  group: PenActionGroup
  /** lucide icon name, resolved by the configurator. */
  icon: string
  keywords?: string
  /** True for actions that only make sense while the ink board is open. */
  board?: boolean
}

export const PEN_ACTIONS: readonly PenActionDef[] = [
  { id: 'none', label: 'Keine Aktion', group: 'basic', icon: 'Ban', keywords: 'aus deaktiviert nichts disabled' },
  { id: 'os', label: 'System / Rechtsklick', group: 'basic', icon: 'MousePointerClick', keywords: 'kontextmenü rechtsklick standard' },
  { id: 'ink', label: 'Schreiben (Taste halten)', group: 'basic', icon: 'PenLine', keywords: 'tinte stift halten' },
  { id: 'eraser', label: 'Radieren (Taste halten)', group: 'basic', icon: 'Eraser', keywords: 'radierer halten' },
  { id: 'pan', label: 'Schwenken (Taste halten)', group: 'basic', icon: 'Hand', keywords: 'verschieben halten blatt' },
  { id: 'undo', label: 'Rückgängig', group: 'basic', icon: 'Undo2', keywords: 'undo zurück' },
  { id: 'redo', label: 'Wiederholen', group: 'basic', icon: 'Redo2', keywords: 'redo wiederherstellen' },

  { id: 'tool.pen', label: 'Stift', group: 'tools', icon: 'PenLine', keywords: 'schreiben handschrift pen', board: true },
  { id: 'tool.marker', label: 'Marker / Textmarker', group: 'tools', icon: 'Highlighter', keywords: 'highlighter textmarker zeichnen pinsel', board: true },
  { id: 'tool.eraser', label: 'Radierer (umschalten)', group: 'tools', icon: 'Eraser', keywords: 'eraser löschen', board: true },
  { id: 'tool.lasso', label: 'Lasso', group: 'tools', icon: 'Lasso', keywords: 'auswahl select markieren', board: true },
  { id: 'tool.ruler', label: 'Lineal', group: 'tools', icon: 'Ruler', keywords: 'ruler gerade', board: true },
  { id: 'tool.setSquare', label: 'Geodreieck', group: 'tools', icon: 'Triangle', keywords: 'winkel set square', board: true },
  { id: 'tool.compass', label: 'Zirkel', group: 'tools', icon: 'Compass', keywords: 'kreis bogen compass', board: true },
  { id: 'tool.fill', label: 'Füllen', group: 'tools', icon: 'PaintBucket', keywords: 'eimer fill farbe fläche', board: true },
  { id: 'tool.midpoint', label: 'Mittelpunkt', group: 'tools', icon: 'Diameter', keywords: 'mitte midpoint', board: true },
  { id: 'tool.textField', label: 'Textfeld einfügen', group: 'tools', icon: 'TextCursorInput', keywords: 'text feld tastatur' },
  { id: 'tool.laser', label: 'Laserpointer', group: 'tools', icon: 'Crosshair', keywords: 'zeigen präsentation', board: true },
  { id: 'tool.figures', label: 'Figurenbibliothek', group: 'tools', icon: 'Shapes', keywords: 'formen figuren', board: true },
  { id: 'tool.graph', label: 'Funktionsgraph einfügen', group: 'tools', icon: 'ChartSpline', keywords: 'graph funktion plot', board: true },

  { id: 'construction.toggle', label: 'Konstruktionsmodus ein/aus', group: 'construction', icon: 'PencilRuler', keywords: 'construction modus geometrie farbe', board: true },
  { id: 'construction.showHide', label: 'Alle Konstruktionslinien ein-/ausblenden', group: 'construction', icon: 'Eye', keywords: 'construction sichtbar anzeigen verstecken', board: true },
  { id: 'construction.layerNext', label: 'Nächste Konstruktionsebene', group: 'construction', icon: 'ChevronsUp', keywords: 'layer ebene schicht nächste', board: true },
  { id: 'construction.layerPrev', label: 'Vorherige Konstruktionsebene', group: 'construction', icon: 'ChevronsDown', keywords: 'layer ebene schicht vorherige', board: true },
  { id: 'construction.layerToggle', label: 'Aktive Konstruktionsebene ein-/ausblenden', group: 'construction', icon: 'Layers', keywords: 'layer ebene schicht umschalten', board: true },

  { id: 'edit.undo', label: 'Rückgängig (einmalig)', group: 'edit', icon: 'Undo2', keywords: 'undo' },
  { id: 'edit.redo', label: 'Wiederholen (einmalig)', group: 'edit', icon: 'Redo2', keywords: 'redo' },
  { id: 'edit.penKeyboard', label: 'Stift-/Tastaturmodus wechseln', group: 'edit', icon: 'Keyboard', keywords: 'schreiben eingabe modus tastatur stift' },

  { id: 'view.zoomIn', label: 'Vergrößern', group: 'view', icon: 'ZoomIn', keywords: 'zoom plus', board: true },
  { id: 'view.zoomOut', label: 'Verkleinern', group: 'view', icon: 'ZoomOut', keywords: 'zoom minus', board: true },
  { id: 'view.fit', label: 'Ansicht zurücksetzen (Seite einpassen)', group: 'view', icon: 'Maximize', keywords: 'fit seite einpassen 100 reset', board: true },
  { id: 'view.panMode', label: 'Schwenkmodus ein/aus', group: 'view', icon: 'Move', keywords: 'pan verschieben hand', board: true },
  { id: 'view.rotateCw', label: 'Ansicht rechts drehen', group: 'view', icon: 'RotateCw', keywords: 'drehen rotieren', board: true },
  { id: 'view.rotateCcw', label: 'Ansicht links drehen', group: 'view', icon: 'RotateCcw', keywords: 'drehen rotieren', board: true },

  { id: 'color.next', label: 'Nächste Farbe', group: 'color', icon: 'Palette', keywords: 'colour farbe wechseln', board: true },
  { id: 'color.prev', label: 'Vorherige Farbe', group: 'color', icon: 'Palette', keywords: 'colour farbe zurück', board: true },
  { id: 'color.slot1', label: 'Farbe 1 der Palette', group: 'color', icon: 'Circle', keywords: 'preset slot farbe', board: true },
  { id: 'color.slot2', label: 'Farbe 2 der Palette', group: 'color', icon: 'Circle', keywords: 'preset slot farbe', board: true },
  { id: 'color.slot3', label: 'Farbe 3 der Palette', group: 'color', icon: 'Circle', keywords: 'preset slot farbe', board: true },
  { id: 'color.slot4', label: 'Farbe 4 der Palette', group: 'color', icon: 'Circle', keywords: 'preset slot farbe', board: true },
  { id: 'color.slot5', label: 'Farbe 5 der Palette', group: 'color', icon: 'Circle', keywords: 'preset slot farbe', board: true },
  { id: 'color.slot6', label: 'Farbe 6 der Palette', group: 'color', icon: 'Circle', keywords: 'preset slot farbe', board: true },
  { id: 'width.cycle', label: 'Strichstärke durchschalten', group: 'color', icon: 'Minus', keywords: 'breite dünn dick width', board: true },
  { id: 'width.thicker', label: 'Strich dicker', group: 'color', icon: 'Plus', keywords: 'breite dick width', board: true },
  { id: 'width.thinner', label: 'Strich dünner', group: 'color', icon: 'Minus', keywords: 'breite dünn width', board: true },

  { id: 'page.next', label: 'Nächste Seite', group: 'pages', icon: 'ArrowDownToLine', keywords: 'blättern weiter seite page', board: true },
  { id: 'page.prev', label: 'Vorherige Seite', group: 'pages', icon: 'ArrowUpToLine', keywords: 'blättern zurück seite page', board: true },
  { id: 'tab.next', label: 'Nächste Notiz (Tab)', group: 'pages', icon: 'ChevronRight', keywords: 'tab wechseln' },
  { id: 'tab.prev', label: 'Vorherige Notiz (Tab)', group: 'pages', icon: 'ChevronLeft', keywords: 'tab wechseln' },

  { id: 'app.palette', label: 'Befehlspalette öffnen', group: 'app', icon: 'Command', keywords: 'command palette suchen' },
  { id: 'app.save', label: 'Speichern', group: 'app', icon: 'Save', keywords: 'sichern save' },
  { id: 'app.ai', label: 'AI-Menü öffnen', group: 'app', icon: 'Sparkles', keywords: 'ki ai assistent aktionen' },
  { id: 'app.search', label: 'Im Vault suchen', group: 'app', icon: 'Search', keywords: 'suche find' },
  { id: 'app.shortcuts', label: 'Tastenkürzel anzeigen', group: 'app', icon: 'Keyboard', keywords: 'hilfe shortcuts' },
  { id: 'app.settings', label: 'Einstellungen öffnen', group: 'app', icon: 'Settings', keywords: 'optionen preferences' },
  { id: 'app.sidebar', label: 'Dateileiste umschalten', group: 'app', icon: 'PanelLeftClose', keywords: 'seitenleiste sidebar' },
  { id: 'app.snip', label: 'Bildschirmfoto der Notiz kopieren', group: 'app', icon: 'Camera', keywords: 'screenshot snip foto bild ausschnitt' },
]

const ACTION_BY_ID = new Map(PEN_ACTIONS.map((action) => [action.id, action]))

/** Prefix of a binding that runs any command-palette entry by its palette id. */
export const PALETTE_ACTION_PREFIX = 'palette:'

export const penActionById = (id: string): PenActionDef | undefined => ACTION_BY_ID.get(id)

export const isPenActionId = (value: unknown): value is string => (
  typeof value === 'string'
  && (ACTION_BY_ID.has(value) || (value.startsWith(PALETTE_ACTION_PREFIX) && /^palette:[\w.:-]{1,80}$/.test(value)))
)

export const isLegacyPenAction = (value: string): value is LegacyPenAction => (
  (LEGACY_PEN_ACTIONS as readonly string[]).includes(value)
)

/** Actions that do something on their own in the ink path; everything else runs through the registry. */
export const isCommandAction = (value: string) => !isLegacyPenAction(value)

/**
 * A legacy "hold" action used as a one-shot trigger (a key or ring step): there is nothing to hold, so it
 * maps to the closest command.
 */
const ONE_SHOT_OF_LEGACY: Record<string, string> = {
  ink: 'tool.pen',
  eraser: 'tool.eraser',
  undo: 'edit.undo',
  redo: 'edit.redo',
  pan: 'view.panMode',
}

export const oneShotAction = (id: string) => ONE_SHOT_OF_LEGACY[id] ?? id

export const penActionLabel = (id: string, paletteLabels?: ReadonlyMap<string, string>): string => {
  const known = ACTION_BY_ID.get(id)
  if (known) return known.label
  if (id.startsWith(PALETTE_ACTION_PREFIX)) return paletteLabels?.get(id.slice(PALETTE_ACTION_PREFIX.length)) ?? id.slice(PALETTE_ACTION_PREFIX.length)
  return id
}

// ---- Command registry ------------------------------------------------------------------------------------------

export type PenCommandHandler = () => void
type PaletteEntry = { id: string; label: string; group?: string; run: () => void }

/** Pen actions that run a construction command of the drawing board. */
const CONSTRUCTION_COMMANDS: Record<string, ConstructionCommandId> = {
  'construction.toggle': 'toggleConstructionMode',
  'construction.showHide': 'toggleAllConstructionVisibility',
  'construction.layerNext': 'nextConstructionLayer',
  'construction.layerPrev': 'previousConstructionLayer',
  'construction.layerToggle': 'toggleActiveLayerVisibility',
}

const handlers = new Map<string, PenCommandHandler>()
let paletteProvider: (() => PaletteEntry[]) | null = null
const availabilityListeners = new Set<() => void>()
let notAvailable: ((id: string) => void) | null = null

/** Registers handlers; returns the function that removes exactly these handlers again. */
export const registerPenCommands = (commands: Record<string, PenCommandHandler>): (() => void) => {
  const added: Array<[string, PenCommandHandler]> = []
  for (const [id, handler] of Object.entries(commands)) {
    handlers.set(id, handler)
    added.push([id, handler])
  }
  availabilityListeners.forEach((listener) => listener())
  return () => {
    for (const [id, handler] of added) if (handlers.get(id) === handler) handlers.delete(id)
    availabilityListeners.forEach((listener) => listener())
  }
}

/** The command palette's entries, so "any command-palette command" can be bound. */
export const registerPenPaletteProvider = (provider: () => PaletteEntry[]) => {
  paletteProvider = provider
  return () => { if (paletteProvider === provider) paletteProvider = null }
}

export const listPenPaletteEntries = (): PaletteEntry[] => {
  try { return paletteProvider?.() ?? [] } catch { return [] }
}

/** Called when a bound action has no handler (for example a tool of a closed board). */
export const onPenCommandUnavailable = (callback: ((id: string) => void) | null) => { notAvailable = callback }

export const isPenCommandAvailable = (id: string) => (
  id.startsWith(PALETTE_ACTION_PREFIX) || isLegacyPenAction(id) || id in CONSTRUCTION_COMMANDS || handlers.has(oneShotAction(id))
)

export const subscribePenCommandAvailability = (listener: () => void) => {
  availabilityListeners.add(listener)
  return () => { availabilityListeners.delete(listener) }
}

/** Runs one command. Returns true when something handled it. */
export const runPenCommand = (rawId: string): boolean => {
  const id = oneShotAction(rawId)
  if (id === 'none' || id === 'os') return false
  if (id.startsWith(PALETTE_ACTION_PREFIX)) {
    const entry = listPenPaletteEntries().find((candidate) => candidate.id === id.slice(PALETTE_ACTION_PREFIX.length))
    if (!entry) { notAvailable?.(id); return false }
    entry.run()
    return true
  }
  const construction = CONSTRUCTION_COMMANDS[id]
  if (construction) {
    if (runConstructionCommand(construction)) return true
    notAvailable?.(id)
    return false
  }
  const handler = handlers.get(id)
  if (!handler) { notAvailable?.(id); return false }
  handler()
  return true
}
