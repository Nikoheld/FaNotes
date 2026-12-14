import type { VaultEntry } from '../types'

export function entryRecency(entry: VaultEntry | null | undefined): number
export function compareTreeEntries(left: VaultEntry, right: VaultEntry, mode: 'name' | 'modified', compareNames: (left: string, right: string) => number, recencyOf?: (entry: VaultEntry) => number): number
export function touchTreeEntry(entries: VaultEntry[], relativePath: string, modifiedAt: string): VaultEntry[]
