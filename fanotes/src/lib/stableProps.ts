import { useRef } from 'react'

/** The object of an earlier render as long as every value in it is still the same: no effect or memo runs for an equal copy. */
export function useSameContent<T extends object>(next: T): T {
  const kept = useRef(next)
  if (kept.current !== next) {
    const before = kept.current as Record<string, unknown>
    const after = next as Record<string, unknown>
    const keys = Object.keys(after)
    if (keys.length !== Object.keys(before).length || keys.some((key) => !Object.is(before[key], after[key]))) kept.current = next
  }
  return kept.current
}

type Handlers = Record<string, ((...args: never[]) => unknown) | undefined>

/**
 * The same functions for the whole life of the component; each call runs the handler of the latest render. A memoised
 * child that gets them is not drawn again only because its parent was. A missing handler stays missing (`undefined`),
 * because children hide an action they have no handler for.
 */
export function useStableHandlers<T extends Handlers>(handlers: T): T {
  const latest = useRef(handlers)
  latest.current = handlers
  const wrappers = useRef<Handlers>({})
  const result: Handlers = {}
  for (const key of Object.keys(handlers)) {
    if (!handlers[key]) { result[key] = undefined; continue }
    wrappers.current[key] ??= (...args: never[]) => latest.current[key]?.(...args)
    result[key] = wrappers.current[key]
  }
  return useSameContent(result) as T
}
