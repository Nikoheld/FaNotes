type Destroyable = { destroy: () => Promise<unknown> | unknown }

/**
 * A loaded PDF that waits for something (the note's frame) before the view takes it over. If the view is torn down
 * while it waits, nobody owns the document any more: `discard` destroys it. Once `release` hands it over, `discard`
 * leaves it alone.
 */
export const createAdoptHold = () => {
  let held: { task: Destroyable; adopt: () => void } | null = null
  return {
    hold: (task: Destroyable, adopt: () => void) => { held = { task, adopt } },
    release: () => {
      const current = held
      held = null
      current?.adopt()
    },
    discard: () => {
      const current = held
      held = null
      if (!current) return
      try { void Promise.resolve(current.task.destroy()).catch(() => undefined) } catch { /* already gone */ }
    },
  }
}
