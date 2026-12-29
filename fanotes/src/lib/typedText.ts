// What someone typed and has not saved yet. One rule for the forms of tasks and calendar:
// only "Cancel" and the close button drop it. A click beside a dialog or Escape closes it only while nothing was changed,
// and what was typed on a page is still there after leaving it for a note and coming back.
import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'

const kept = new Map<string, unknown>()
let scope = ''

/** The vault that is open: what was typed in one never shows up in another. Called while the app renders, before the pages. */
export const setTypedTextScope = (vault: string) => { scope = vault }
export const typedTextScope = () => scope

/** `useState` whose value stays while the app runs, also when the page that holds it is closed. */
export const useKeptState = <T,>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] => {
  // The page belongs to the vault it was opened in.
  const [key] = useState(() => `${scope}\n${name}`)
  const [value, setValue] = useState<T>(() => (kept.has(key) ? kept.get(key) as T : initial))
  // Kept at once, not at the next render: a save that ends after the page was closed still empties its form.
  const change = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    const result = typeof next === 'function' ? (next as (previous: T) => T)(kept.has(key) ? kept.get(key) as T : initial) : next
    kept.set(key, result)
    setValue(result)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `initial` is the first one, as in useState
  }, [key])
  return [value, change]
}

export const sameTyped = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
