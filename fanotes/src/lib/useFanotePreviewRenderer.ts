import { useEffect, useRef } from 'react'
import { installFanotePreviewRenderer, type FanotePreviewDeps } from './fanotePreview'

/**
 * Answers the main process's preview requests for as long as the window lives. The listener is installed once; the
 * functions it calls are read from a ref at each request. (Installed again with every change of those functions, a
 * request that arrived between the removal and the new listener was lost, and the conversion waited 30 s for it.)
 */
export const useFanotePreviewRenderer = (deps: FanotePreviewDeps) => {
  const depsRef = useRef(deps)
  depsRef.current = deps
  useEffect(() => installFanotePreviewRenderer({
    activePath: () => depsRef.current.activePath(),
    renderActive: (path) => depsRef.current.renderActive(path),
  }), [])
}
