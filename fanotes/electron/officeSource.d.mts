export type OfficeSource = { path: string; size: number; mtimeMs: number; engine: 'word' | 'powerpoint' | 'libreoffice' | 'builtin' | 'image'; convertedAt?: string }
export function isImageSourcePath(value: unknown): boolean
export function parseOfficeSource(value: unknown): OfficeSource | null
