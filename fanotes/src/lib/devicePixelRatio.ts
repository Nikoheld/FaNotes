/**
 * Calls `onChange` every time the device pixel ratio changes. A `(resolution: Xdppx)` media query only
 * fires once for the ratio it was built with, so it is re-armed for the new ratio after each change.
 */
export function watchDevicePixelRatio(onChange: () => void, win: Pick<Window, 'matchMedia' | 'devicePixelRatio'> = window): () => void {
  let media: MediaQueryList | null = null
  let disposed = false
  const arm = () => {
    media = win.matchMedia(`(resolution: ${win.devicePixelRatio || 1}dppx)`)
    media.addEventListener('change', handle)
  }
  const handle = () => {
    media?.removeEventListener('change', handle)
    if (disposed) return
    arm()
    onChange()
  }
  arm()
  return () => {
    disposed = true
    media?.removeEventListener('change', handle)
  }
}
