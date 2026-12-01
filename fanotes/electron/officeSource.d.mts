export type OfficeSource = { path: string; size: number; mtimeMs: number; engine: 'word' | 'powerpoint' | 'libreoffice' | 'builtin' | 'image'; convertedAt?: string; sha256?: string }
export function isImageSourcePath(value: unknown): boolean
export function parseOfficeSource(value: unknown): OfficeSource | null
export function officeSourceMatches(source: OfficeSource | null | undefined, relativePath: string, recordedExists: boolean, current?: { size: number; mtimeMs: number; sha256?: string }): boolean
export function officeSourceNeedsHash(source: OfficeSource | null | undefined, current?: { size: number; mtimeMs: number }): boolean
export function retargetOfficeSource(source: OfficeSource | null | undefined, oldPath: string, nextPath: string): OfficeSource | null
