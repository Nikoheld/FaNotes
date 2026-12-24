/** How many steps an editor or the board can take back and bring back. */
export type Depth = { undo: number; redo: number } | null
export type NoteDepths = { text: Depth; ink: Depth }

/** `ended`: written on after it was taken back, so it can no longer come back. */
export type InsertStep = { id: string; path: string; state: 'in' | 'out'; depths: NoteDepths; ended?: boolean }

const at = (known: Depth, now: Depth, direction: 'undo' | 'redo') => (
  // No text editor (a PDF note) or no board yet (no ink): nothing was done there either.
  // Fewer steps than then: the history was dropped (writing of another device arrived). Going back below the insertion
  // any other way takes the insertion back first, so it is next.
  !known || !now ? (now?.undo ?? known?.undo ?? 0) === 0
    : direction === 'undo' ? now.undo <= known.undo : now.undo === known.undo && now.redo === known.redo
)

/**
 * Which inserted note the next undo or redo is about. The text editor and the board keep their own steps; an insertion
 * has its place between them by how many steps each had when it was done. Null: the editor's own step is next.
 */
export const nextInsertStep = (steps: readonly InsertStep[], path: string, direction: 'undo' | 'redo', now: NoteDepths): InsertStep | null => {
  const own = steps.filter((step) => step.path === path)
  const step = direction === 'undo' ? own.filter((item) => item.state === 'in').at(-1) : own.find((item) => item.state === 'out' && !item.ended)
  return step && at(step.depths.text, now.text, direction) && at(step.depths.ink, now.ink, direction) ? step : null
}

/**
 * Something new was written, drawn or erased in a note: what was taken back there before can no longer come back. The
 * depths alone do not show it: a stroke that is drawn and undone leaves as many steps to redo as an older one did.
 */
export const endRedo = (steps: readonly InsertStep[], path: string): void => {
  for (const step of steps) if (step.path === path && step.state === 'out') step.ended = true
}

/** A step was taken back or brought back: from here on it counts anew. */
export const setStepState = (step: InsertStep, state: InsertStep['state']): void => {
  step.state = state
  step.ended = false
}

/** A new insertion: one that was taken back before it can no longer come back, like the redo of any editor. */
export const withNewStep = (steps: readonly InsertStep[], step: InsertStep): { steps: InsertStep[]; dropped: string[] } => {
  const dropped = steps.filter((item) => item.path === step.path && item.state === 'out').map((item) => item.id)
  return { steps: [...steps.filter((item) => !dropped.includes(item.id)), step], dropped }
}
