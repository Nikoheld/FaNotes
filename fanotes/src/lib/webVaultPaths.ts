/** Pure path helpers of the browser vault (src/lib/browserApi.ts), kept apart so they can be tested without IndexedDB. */

/** The first free path: `preferred`, else `base 2`, `base 3` ... with the extension of `kind`. `taken` decides what is free. */
export function uniqueVaultPath(preferred: string, kind: 'file' | 'folder' | 'pdf', taken: (candidate: string) => boolean): string {
  if (!taken(preferred)) return preferred
  const extension = kind === 'folder' ? '' : kind === 'pdf' ? '.pdf' : '.md'
  const base = extension ? preferred.replace(new RegExp(`${extension.replace('.', '\\.')}$`, 'iu'), '') : preferred
  let index = 2
  while (taken(`${base} ${index}${extension}`)) index += 1
  return `${base} ${index}${extension}`
}

/** Entries stored below the folder `from`, with the path they get when the folder becomes `to`. */
export function entriesBelowFolder<T>(entries: Iterable<[string, T]>, from: string, to: string): Array<{ from: string; to: string; value: T }> {
  const moved: Array<{ from: string; to: string; value: T }> = []
  for (const [path, value] of entries) {
    if (path.startsWith(`${from}/`)) moved.push({ from: path, to: `${to}${path.slice(from.length)}`, value })
  }
  return moved
}
