import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { bestContrastText, ensureReadableColor } from './colorContrast'
import { desktopThemeUsable } from './desktopTheme'
import { clampPaperSquareMm, paperSheetPx, paperSquarePx } from './paperSquare'
import type { AppSettings, DesktopThemeState } from '../types'

// Theme helpers shared by the main window (App) and the subject-book pop-out window, which renders on its own
// without the app's side effects (QA D-5).

export const hexRgb = (hex: string) => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map((part) => part + part).join('') : value
  const parsed = Number.parseInt(full, 16)
  if (!Number.isFinite(parsed)) return '42, 111, 151'
  return `${(parsed >> 16) & 255}, ${(parsed >> 8) & 255}, ${parsed & 255}`
}

export const effectiveTheme = (settings: AppSettings, systemDark: boolean, desktop?: DesktopThemeState | null) => {
  if (settings.theme === 'hyprland') return desktopThemeUsable(desktop) ? 'hyprland' : (systemDark ? 'dark' : 'light')
  return settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : settings.theme
}

export const THEME_CONTRAST_SURFACES: Record<string, string[]> = {
  dark: ['#191919', '#202020', '#202020', '#2f2f2f', '#3a3a3a'],
  light: ['#ffffff', '#f7f6f3', '#f7f6f3', '#ffffff', '#e3e2de'],
  midnight: ['#17181b', '#1e1f23', '#1e1f23', '#2a2c31'],
  forest: ['#171a18', '#1e221f', '#1e221f', '#2a2f2c'],
  aurora: ['#18181c', '#1f1f24', '#1f1f24', '#2c2c33'],
  sepia: ['#fbfaf7', '#f4f1ea', '#f4f1ea', '#fffdf8'],
  snow: ['#eef5fc', '#dfecf8', '#e1edf8', '#fafdff'],
  oled: ['#000000', '#000000', '#000000', '#000000'],
}

export const useSystemDark = () => {
  const [dark, setDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true)
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setDark(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return dark
}

/** The CSS custom properties of the app shell for these settings and the effective theme. */
export const appCssVars = (settings: AppSettings, theme: string, desktopVars: Record<string, string> | null, sidebarVisible: boolean) => {
  const contrastSurface = THEME_CONTRAST_SURFACES[theme] ?? THEME_CONTRAST_SURFACES.dark
  return {
    '--accent': settings.accent,
    '--accent-rgb': hexRgb(settings.accent),
    '--accent-secondary': settings.accentSecondary,
    '--accent-readable': ensureReadableColor(settings.accent, contrastSurface, 5),
    '--accent-secondary-readable': ensureReadableColor(settings.accentSecondary, contrastSurface),
    '--paper-accent-readable': ensureReadableColor(settings.accent, ['#ffffff', '#f7f7fa']),
    '--paper-accent-secondary-readable': ensureReadableColor(settings.accentSecondary, ['#ffffff', '#f7f7fa']),
    '--on-accent': bestContrastText(settings.accent),
    '--sidebar-width': sidebarVisible ? `${settings.sidebarWidth}px` : '0px',
    '--right-panel-width': `${settings.rightPanelWidth}px`,
    '--content-width': settings.readableLineLength ? `${settings.contentWidth}px` : '100%',
    '--editor-size': `${settings.editorFontSize}px`,
    '--preview-size': `${settings.previewFontSize}px`,
    '--line-height': String(settings.lineHeight),
    '--ui-font': settings.uiFont,
    '--editor-font': settings.editorFont,
    ...(clampPaperSquareMm(settings.paperSquareMm) > 0
      ? { '--paper-square-size': `${paperSquarePx(paperSheetPx(settings.contentWidth, settings.readableLineLength), clampPaperSquareMm(settings.paperSquareMm))}px` }
      : {}),
    // "Desktop (Hyprland)": the palette of the desktop replaces the accent and every colour token of the theme.
    ...(desktopVars ?? {}),
  } as CSSProperties
}
