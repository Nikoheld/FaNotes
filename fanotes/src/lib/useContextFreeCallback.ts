import { useMemo, useRef, type DependencyList } from 'react'

/**
 * Drop-in for React's `useCallback` in very large components (App, DrawingBoard).
 *
 * `useCallback` returns the closure of the render that last saw changed deps. That closure keeps the whole scope
 * of that render alive (every captured variable: the vault tree, the open tabs, command lists ...), and the scope
 * of a later render holds the closures that were memoised earlier, so the scopes of all renders chain together
 * for as long as any one of them is referenced. In a 9,000-line component with hundreds of callbacks that changed at
 * different times, the heap grew by about 3 MB for every minute of use until the app was restarted, and the
 * ever-larger old space made garbage collection pauses longer (periodic micro-stalls after hours of uptime).
 *
 * This returns a small wrapper that calls the callback of the latest render. Its identity changes exactly when
 * `useCallback`'s would (the deps), so effects and memoised children keep their behaviour, but the wrapper's own
 * scope holds nothing except the ref, so no old render scope stays reachable.
 */
export function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: DependencyList): T {
  const latest = useRef(callback)
  latest.current = callback
  return useMemo(() => ((...args: Parameters<T>) => latest.current(...args)) as T, deps)
}
