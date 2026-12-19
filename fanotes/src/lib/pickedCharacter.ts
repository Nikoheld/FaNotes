// Picking another reading for one character on the conversion card, when the text there is no longer the plain reading:
// the user typed in it, or crossed-out words were read too. Only the place of that character changes.
import { textChanges } from './outsideText'
import { minimalReplacement } from './textReplacement'

/**
 * `shown` with the change that turns `before` (the reading) into `after` (the reading with the picked character).
 * Null when the user changed that very place: then their text stays.
 */
export const placePickedCharacter = (before: string, after: string, shown: string): string | null => {
  if (shown === before) return after
  const picked = minimalReplacement(before, after)
  let shift = 0
  for (const change of textChanges(before, shown)) {
    if (change.to <= picked.from) shift += change.insert.length - (change.to - change.from)
    else if (change.from < picked.to) return null
  }
  return shown.slice(0, picked.from + shift) + picked.insert + shown.slice(picked.to + shift)
}
