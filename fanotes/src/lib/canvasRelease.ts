/** What is needed of a canvas here. */
type ClosedCanvas = { isConnected: boolean; width: number; height: number }

/**
 * Frees the pixels of canvases whose component has closed. The garbage collector sees only the small element, not the 16 MB
 * and more behind it: every note opened, inserted, undone or redone left its page there, up to 4 GB in one window.
 * One turn later, and only what is off the page by then: React's development mode closes and opens a component in place.
 */
export const releaseClosedCanvases = (canvases: ReadonlyArray<ClosedCanvas | null>, later: (run: () => void) => unknown = (run) => setTimeout(run, 0)) => {
  later(() => {
    for (const canvas of canvases) {
      if (!canvas || canvas.isConnected) continue
      canvas.width = 0
      canvas.height = 0
    }
  })
}
