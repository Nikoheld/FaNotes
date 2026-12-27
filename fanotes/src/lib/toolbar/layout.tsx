import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { ToolbarSurfaceId } from './registry'
import { defaultSurface, type ResolvedSurface } from './profiles'

export type ToolbarLayoutValue = {
  /** The layout of a toolbar for the note in view (its folder's profile, or the default). */
  resolve: (surface: ToolbarSurfaceId) => ResolvedSurface
  /** Opens the "Customize toolbar" dialog at the given toolbar; absent where profiles cannot be stored (web). */
  customize?: (surface: ToolbarSurfaceId) => void
}

const DEFAULTS: Record<ToolbarSurfaceId, ResolvedSurface> = {
  main: defaultSurface('main'),
  format: defaultSurface('format'),
  ink: defaultSurface('ink'),
  pdf: defaultSurface('pdf'),
}

const ToolbarLayoutContext = createContext<ToolbarLayoutValue>({ resolve: (surface) => DEFAULTS[surface] })

export function ToolbarLayoutProvider({ value, children }: { value: ToolbarLayoutValue; children: ReactNode }) {
  return <ToolbarLayoutContext.Provider value={value}>{children}</ToolbarLayoutContext.Provider>
}

/** Order and placement of the items of one toolbar. Without a provider (tests, other windows): the defaults. */
export function useToolbarSurface(surface: ToolbarSurfaceId): ResolvedSurface & { customize?: () => void } {
  const value = useContext(ToolbarLayoutContext)
  const resolved = value.resolve(surface)
  const open = value.customize
  return useMemo(() => ({ ...resolved, customize: open ? () => open(surface) : undefined }), [resolved, open, surface])
}
