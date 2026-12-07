// Commands for construction mode and layers. The drawing board registers the handlers while a note is open;
// other parts of the app (pen and tablet buttons, shortcuts) call `runConstructionCommand` with an id and need
// no knowledge of the board.

export const CONSTRUCTION_COMMAND_IDS = [
  'toggleConstructionMode',
  'nextConstructionLayer',
  'previousConstructionLayer',
  'toggleActiveLayerVisibility',
  'toggleAllConstructionVisibility',
] as const

export type ConstructionCommandId = typeof CONSTRUCTION_COMMAND_IDS[number]

/** German source labels for action lists (the app translates them). */
export const CONSTRUCTION_COMMAND_LABELS: Record<ConstructionCommandId, string> = {
  toggleConstructionMode: 'Konstruktionsmodus ein/aus',
  nextConstructionLayer: 'Nächste Konstruktionsebene',
  previousConstructionLayer: 'Vorherige Konstruktionsebene',
  toggleActiveLayerVisibility: 'Aktive Konstruktionsebene ein-/ausblenden',
  toggleAllConstructionVisibility: 'Alle Konstruktionslinien ein-/ausblenden',
}

export const isConstructionCommandId = (value: unknown): value is ConstructionCommandId => (
  typeof value === 'string' && (CONSTRUCTION_COMMAND_IDS as readonly string[]).includes(value)
)

export type ConstructionCommandHandlers = Partial<Record<ConstructionCommandId, () => void>>

let handlers: ConstructionCommandHandlers | null = null

/** Registers the handlers of the open board; the returned function unregisters them (only if still current). */
export const registerConstructionCommands = (next: ConstructionCommandHandlers): (() => void) => {
  handlers = next
  return () => { if (handlers === next) handlers = null }
}

/** Runs a command. False when no note with a drawing board is open or the id is unknown. */
export const runConstructionCommand = (id: string): boolean => {
  if (!isConstructionCommandId(id)) return false
  const handler = handlers?.[id]
  if (!handler) return false
  handler()
  return true
}
