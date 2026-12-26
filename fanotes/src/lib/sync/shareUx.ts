import { getUiDateLocale, getUiLanguage, getUiLocale, uiText, uiFormat } from '../../i18n'
import type { ShareDirectory, ShareLinkRecord, ShareMode } from './share'

/** Short name of a share kind: the file type for a single file, "Ordner" for a folder. */
export const shareItemLabel = (record: Pick<ShareLinkRecord, 'kind' | 'rootPath'>): 'Ordner' | 'PDF' | 'Bild' | 'Notiz' => {
  if (record.kind === 'folder') return 'Ordner'
  const path = record.rootPath.toLowerCase()
  if (/\.(pdf|docx|pptx)$/u.test(path)) return 'PDF'
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/u.test(path)) return 'Bild'
  return 'Notiz'
}

/** What a person with the link can do, per mode (German; translated through en.json). */
export const shareModeHint = (mode: ShareMode): string => (
  mode === 'edit'
    ? 'Wer den Link hat, kann mitbearbeiten. Die Person braucht FaNotes auf dem Computer.'
    : mode === 'live'
      ? 'Wer den Link hat, sieht spätere Änderungen im Browser, kann aber nichts ändern.'
      : 'Wer den Link hat, sieht diesen Stand im Browser, kann aber nichts ändern.'
)

/**
 * An earlier share of the same item and mode that is still running: a live or shared link follows the note by
 * itself, so a second one would only be a duplicate. A copy is a snapshot, so it is never reused.
 */
export const findRunningShare = (directory: ShareDirectory, rootPath: string, mode: ShareMode, vaultId: string | null): ShareLinkRecord | null => {
  if (mode === 'copy') return null
  return directory.shares.find((share) => (
    !share.stopped && !share.paused && share.mode === mode && share.rootPath === rootPath && Boolean(vaultId) && share.vaultId === vaultId
  )) ?? null
}

/** The list without one finished share (only stopped shares can be removed: a running one keeps its stop button). */
export const removeStoppedShare = (directory: ShareDirectory, id: string): ShareDirectory => ({
  shares: directory.shares.filter((share) => share.id !== id || !share.stopped),
})

/** "vor 5 Min", "vor 3 Std", "vor 2 Tagen", else the date. Empty when the time is unknown. */
export const shareAgeLabel = (createdAt: string, now = Date.now()): string => {
  const then = Date.parse(createdAt)
  if (!Number.isFinite(then)) return ''
  const minutes = Math.max(0, Math.round((now - then) / 60_000))
  const language = getUiLanguage()
  if (language === 'fr' || language === 'it') {
    // The catalog has no entry for every "vor 7 Min": French and Italian used to get the English text.
    const relative = new Intl.RelativeTimeFormat(getUiLocale(), { numeric: 'auto' })
    if (minutes < 1) return relative.format(0, 'second')
    if (minutes < 60) return relative.format(-minutes, 'minute')
    const hoursAgo = Math.round(minutes / 60)
    if (hoursAgo < 24) return relative.format(-hoursAgo, 'hour')
    const daysAgo = Math.round(hoursAgo / 24)
    return daysAgo < 14 ? relative.format(-daysAgo, 'day') : new Date(then).toLocaleDateString(getUiDateLocale(), { dateStyle: 'medium' })
  }
  if (minutes < 1) return uiText('gerade eben', 'just now')
  if (minutes < 60) return uiFormat('vor {p1} Min', '{p1} min ago', { p1: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return uiFormat('vor {p1} Std', '{p1} h ago', { p1: hours })
  const days = Math.round(hours / 24)
  if (days === 1) return uiText('gestern', 'yesterday')
  if (days < 14) return uiFormat('vor {p1} Tagen', '{p1} days ago', { p1: days })
  return new Date(then).toLocaleDateString(getUiDateLocale(), { dateStyle: 'medium' })
}
