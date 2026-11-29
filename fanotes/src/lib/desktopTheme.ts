import { useEffect, useSyncExternalStore } from 'react'
import type { DesktopThemeState } from '../types'

// Renderer side of the "Desktop (Hyprland)" colour scheme. The palette is detected and watched in the Electron main
// process; this store keeps the latest state, shared by the app shell, the editor and the settings. The last state is
// cached so the first paint after a restart already has the right colours.

const CACHE_KEY = 'fanotes.desktopTheme'
const listeners = new Set<() => void>()
let state: DesktopThemeState | null = readCache()
let started = false

function readCache(): DesktopThemeState | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as DesktopThemeState | null
    return parsed && parsed.available && parsed.vars ? parsed : null
  } catch { return null }
}

function publish(next: DesktopThemeState) {
  state = next
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  try { localStorage.setItem('fanotes.hyprlandBoot', JSON.stringify(next.vars ? { bg: next.vars['--bg'], text: next.vars['--text'], dark: next.dark } : null)) } catch { /* private mode */ }
  for (const listener of listeners) listener()
}

/** Starts reading and watching (idempotent). A no-op where the desktop API does not exist (web, Windows). */
export function startDesktopTheme() {
  if (started) return
  const api = typeof window === 'undefined' ? undefined : window.fanotes?.desktopTheme
  if (!api) return
  started = true
  api.onChange(publish)
  void api.get().then(publish).catch(() => { started = false })
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const snapshot = () => state

/** The latest palette state; `enabled` starts the detection (the app shell does when the scheme is selected). */
export function useDesktopTheme(enabled = false): DesktopThemeState | null {
  useEffect(() => { if (enabled) startDesktopTheme() }, [enabled])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** Whether the scheme can be applied right now (a palette exists). */
export const desktopThemeUsable = (value: DesktopThemeState | null | undefined): value is DesktopThemeState =>
  Boolean(value && value.available && value.vars)
