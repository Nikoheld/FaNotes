import type { FamdFacts, FileRule, OwnerAnswer, OwnerEntry, OwnerRow } from './famdOwner.mjs'

export type AskedOwner = { answer: OwnerAnswer; entry: OwnerEntry; row: OwnerRow; dir: string; file: string; archive: boolean; pdfPath: string | null; famdPath: string | null }
export type FamdOwners = {
  ask: (relative: string, options?: { was?: string; operation?: boolean }) => Promise<AskedOwner | null>
  before: (operation: 'rename' | 'move' | 'delete' | 'trash' | 'duplicate' | 'convert' | 'import' | 'share', relative: string) => Promise<{ follow: boolean; asked: AskedOwner } | null>
  keepCopy: (asked: AskedOwner, options?: { writing?: boolean }) => Promise<string | null>
  pdfNameFor: (pdfRelative: string) => Promise<string | null>
  wrote: (famdPath: string) => Promise<void>
  saved: (famdPath: string) => Promise<void>
  /** The `.famd` of a note or PDF by the name it has on this disk. */
  famdFor: (relative: string) => Promise<string>
  isPlain: (famdPath: string) => boolean
}
export type OwnerFiles = {
  namesIn: (dir: string) => Promise<string[]> | string[]
  statOf: (relative: string) => Promise<{ mtimeMs: number; size: number; ino?: number } | null>
  readText: (relative: string) => Promise<string>
  readBytes: (relative: string) => Promise<Uint8Array>
  archiveText: (relative: string) => Promise<string | null>
  pdfArchive?: (relative: string) => Promise<boolean>
  writeNew: (relative: string, bytes: Uint8Array) => Promise<unknown>
  factsOf?: (relative: string, info: { size: number }) => Promise<FamdFacts | null>
  pendingIn?: (dir: string) => string[]
  parseFamd: (source: string, options?: { unpack?: boolean }) => { payload: unknown }
  stripFamdPayload: (source: string) => string
  sha256: (bytes: Uint8Array) => Promise<string> | string
}
export declare const famdRefusal: (message: string, says: string) => Error
export declare const createFamdOwners: (files: OwnerFiles) => FamdOwners
export type { FileRule }
