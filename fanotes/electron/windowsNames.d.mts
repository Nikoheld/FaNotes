export function isUnsafeWindowsName(name: string): boolean
export function windowsName(name: string, slot?: number): string
export function originalName(name: string): string
export function changedName(name: string, change: (original: string) => string): string
export function changedPath(path: string, change: (original: string) => string): string
export function originalPath(path: string): string
export function windowsPath(path: string): string
export class OriginalPathMap<V> extends Map<string, V> {}
export function isWindowsAlias(name: string): boolean
export function hiddenEntry(name: string): boolean
export function foldName(name: string): string
export class WindowsNames {
  constructor(paths?: Iterable<string>)
  local(path: string): string
}
