// A Markdown file outside the vault (opened from the file manager, the terminal or by a drop) is a tab like any other,
// addressed by a virtual path `external:<id>/<name>.md`. The main process maps it to the real file and edits it in place
// (electron/external-md.cjs). Nothing of this path is a vault note: it is not in the tree, the tag index, the search, the
// sync or the statistics, and it carries no ink, no page statistics and no companion file.

export const EXTERNAL_PATH = /^external:[0-9a-f]{16}\/[^/\\]+$/u

/** True for the virtual path of a Markdown file outside the vault. */
export const isExternalNotePath = (path: unknown): path is string => typeof path === 'string' && EXTERNAL_PATH.test(path)

export type ExternalNoteInfo = { name: string; directory: string; path: string }

const infos = new Map<string, ExternalNoteInfo>()

/** The folder and name of an outside file once its tab was opened (undefined before). */
export const externalNoteInfo = (path: string): ExternalNoteInfo | undefined => infos.get(path)

/** Asks the main process where the file lies and remembers it for the tab's tooltip. */
export async function loadExternalNoteInfo(path: string): Promise<ExternalNoteInfo | undefined> {
  const known = infos.get(path)
  if (known) return known
  try {
    const info = await window.fanotes.externalFile?.describe(path)
    if (info) infos.set(path, info)
    return info
  } catch {
    return undefined
  }
}

/** The tooltip of an outside file's tab: its folder, so that it is clear that it is not a vault note. */
export const externalNoteTooltip = (path: string): string => externalNoteInfo(path)?.path ?? ''

/** The main process says a save was refused because the file changed meanwhile (never overwritten). */
export const isExternalChangedError = (error: unknown) => /ausserhalb von FaNotes ge(?:ä|ae)ndert/iu.test(error instanceof Error ? error.message : String(error ?? ''))
