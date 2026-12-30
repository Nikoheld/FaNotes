import { originalName } from '../../electron/windowsNames.mjs'
import { translateUiText, uiFormat, uiText } from '../i18n'
import { notePathNow } from './noteMoves'

/** One entry that was moved. `turn`: the mark of noteMoves.ts from right after it, so everything that happens to it later is known. */
export type MovedItem = { from: string; to: string; turn: number }
/** The entries of one message with a way back. `lost`: gone from its place without FaNotes; what lies there later is another entry. */
export type MoveUndo = { items: MovedItem[]; lost: Set<MovedItem>; drop: () => void }
/** What did not go back as it was. */
export type NotBack = { name: string; at: string; why: 'gone' | 'folder' | 'failed'; folder?: string; reason?: string }

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** Where the entry is now, under the name and in the folder it has by now; null: it is not there any more. */
export const movedItemNow = (undo: MoveUndo, item: MovedItem): string | null => (undo.lost.has(item) ? null : notePathNow(item.to, item.turn))

/** Its old folder, under the name that has by now. */
export const oldFolderNow = (item: MovedItem): string => {
  const folder = parentOf(item.from)
  return folder ? notePathNow(folder, item.turn) ?? folder : ''
}

/** Moved again: only the newer message takes an entry back, or the two would send it to and fro. */
export const newerMoveOf = (undos: readonly MoveUndo[], items: readonly MovedItem[]): MoveUndo[] => {
  const moved = new Set(items.map((item) => item.to))
  return undos.filter((undo) => {
    undo.items = undo.items.filter((item) => !moved.has(movedItemNow(undo, item) ?? ''))
    if (undo.items.length) return true
    undo.drop()
    return false
  })
}

/** A new listing without an entry: it went away from outside (sync, another program). */
export const movedItemsListed = (undos: readonly MoveUndo[], listed: (path: string) => boolean): void => {
  for (const undo of undos) for (const item of undo.items) {
    const now = movedItemNow(undo, item)
    if (now && !listed(now)) undo.lost.add(item)
  }
}

const quoted = (names: readonly string[]) => [...names.slice(0, 4).map((name) => `„${name}“`), ...(names.length > 4 ? ['…'] : [])].join(', ')
const folderName = (path: string) => originalName(path.split('/').pop() ?? '') || uiText('Oberste Ebene', 'Top level')

/** The sentence about the entries that are not back; `others`: the rest is. */
export const notBackMessage = (left: readonly NotBack[], others: boolean): string => {
  const [{ name, at, why, folder = '', reason }] = left
  const values = { p1: name, p2: folderName(at), p3: folderName(folder) }
  const text = left.length > 1
    ? uiFormat('Nicht zurück: {p1}.', 'Not back: {p1}.', { p1: quoted(left.map((item) => item.name)) })
    : why === 'gone'
      ? uiFormat('Nicht zurück: „{p1}“ liegt nicht mehr in „{p2}“.', 'Not back: “{p1}” is no longer in “{p2}”.', values)
      : why === 'folder'
        ? uiFormat('Nicht zurück: „{p1}“ bleibt in „{p2}“, den alten Ordner „{p3}“ gibt es nicht mehr.', 'Not back: “{p1}” stays in “{p2}”, the old folder “{p3}” no longer exists.', values)
        : uiFormat('Nicht zurück: „{p1}“ bleibt in „{p2}“.', 'Not back: “{p1}” stays in “{p2}”.', values)
  return [text, left.length === 1 && reason ? translateUiText(reason) : '', others ? uiText('Die anderen sind wieder am alten Ort.', 'The others are back in the old place.') : ''].filter(Boolean).join(' ')
}

/** The sentence about entries that are back in the old folder, but whose name was taken there by then. */
export const renamedBackMessage = (items: readonly { name: string; now: string }[]): string => (items.length === 1
  ? uiFormat('„{p1}“ ist zurück und heisst jetzt „{p2}“: Den alten Namen hat dort inzwischen etwas anderes.', '“{p1}” is back and is now called “{p2}”: something else has the old name there by now.', { p1: items[0].name, p2: items[0].now })
  : uiFormat('Zurück unter neuem Namen, weil der alte vergeben war: {p1}.', 'Back under a new name, because the old one was taken: {p1}.', { p1: quoted(items.map((item) => item.now)) }))
