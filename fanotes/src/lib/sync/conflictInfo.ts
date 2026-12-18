// What the engine tells about a conflict, for the opt-in diagnostics: fixed words only. The path is handed to the app
// beside them (it recognises the same conflict again there) and never leaves the device. The words are the ones the
// main process and the server accept (the sync-diag block in electron/diagnostics.cjs).
import { storyRoleOf } from '../../writing/syncMerge'
import { SyncApiError } from './api'
import { parseConflictCopyPath, type ConflictKeep } from './conflicts'

/** Filled by a merge that gives up: the reason as a fixed word. Purely informative, nothing depends on it. */
export type MergeWhy = { reason?: string }

export type ConflictOutcome = 'merged' | 'newest' | 'copy' | 'kept-local' | 'restored'
export type ConflictFacts = {
  type: 'edit-edit' | 'create-create' | 'edit-delete' | 'delete-edit' | 'blank' | 'shrunk' | 'corrupt'
  reason: string
  outcome: ConflictOutcome
  base: 'present' | 'missing' | 'never'
}
export type SyncDiagnosticEvent =
  | { event: 'sign-in' }
  | { event: 'cycle'; error?: string }
  | ({ event: 'conflict'; path: string; copyPath?: string; /** Whose version the copy holds. */ copyHolds?: 'local' | 'remote'; kind: string; size: string; baseAge: string; localPlatform: string; remotePlatform: string } & ConflictFacts)
  | { event: 'resolved'; pairs: Array<{ path: string; copyPath: string }>; keep: ConflictKeep | 'merged' }

/** The base the decision was made against. `loaded`: its bytes were there, when the engine looked. */
export const baseWord = (base: { sha256: string } | undefined, loaded: boolean): ConflictFacts['base'] => (!base ? 'never' : loaded ? 'present' : 'missing')
export const baseReason = (base: ConflictFacts['base']) => (base === 'never' ? 'base-never' : 'base-missing')

/** `tracked`: the files the sync knows. A famd beside a PDF of the same name holds the ink on that PDF. */
export const kindOfSyncPath = (path: string, tracked: Readonly<Record<string, unknown>> = {}): string => {
  const story = storyRoleOf(path)
  if (story) return story === 'scene' ? 'story-scene' : 'story-other'
  const target = parseConflictCopyPath(path)?.originalPath ?? path
  if (target.startsWith('.fanotes/')) return target.startsWith('.fanotes/pdf-side/') ? 'pdf-ink' : 'meta'
  const extension = /\.([a-z0-9]+)$/iu.exec(target)?.[1].toLowerCase() ?? ''
  if (extension === 'md' || extension === 'markdown') return 'md'
  if (extension === 'famd') return tracked[target.replace(/\.famd$/iu, '.pdf')] ? 'pdf-ink' : 'famd'
  if (extension === 'fanote' || extension === 'pdf') return extension
  if (/^(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|mp3|m4a|ogg|wav|mp4|webm|mov|zip|docx?|xlsx?|pptx?|odt|txt|csv)$/u.test(extension)) return 'attachment'
  return 'other'
}

export const sizeWord = (bytes: number | undefined): string => {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return 'unknown'
  return bytes < 10_000 ? 'under-10k' : bytes < 100_000 ? 'under-100k' : bytes < 1_000_000 ? 'under-1m' : bytes < 10_000_000 ? 'under-10m' : 'over-10m'
}

export const ageWord = (ms: number): string => {
  if (!Number.isFinite(ms)) return 'unknown'
  const hours = ms / 3_600_000
  return hours < 1 ? 'under-1h' : hours < 24 ? 'under-1d' : hours < 168 ? 'under-7d' : hours < 720 ? 'under-30d' : 'over-30d'
}

export const platformWord = (platform: string | undefined): string => {
  if (!platform) return 'unknown'
  const name = platform.toLowerCase()
  if (name === 'linux' || name === 'android' || name === 'web') return name
  if (name.startsWith('win')) return 'windows'
  return 'other'
}

/** Why a cycle failed, as a fixed word. */
export const syncErrorWord = (error: unknown): string => {
  if (!(error instanceof SyncApiError)) return 'other'
  if (error.timedOut) return 'timeout'
  if (error.offline) return 'offline'
  if (error.unauthorized) return 'unauthorized'
  if (error.throttled) return 'throttled'
  if (error.formatRejected) return 'format'
  if (error.tooLarge) return 'too-large'
  if (error.serverFull) return 'server-full'
  if (error.status === 507) return 'quota'
  if (error.conflict) return 'conflict'
  return error.status >= 500 ? 'server' : 'request'
}
