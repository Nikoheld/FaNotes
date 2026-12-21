// A just-enough React for driving a hook without a DOM: one component, hooks by call order, effects after a render.
// Only for the checks that load src through vite with `resolve.alias: { react: <this file> }`.
let slots = []
let index = 0
const pendingEffects = []
const same = (a, b) => Boolean(a) && Boolean(b) && a.length === b.length && a.every((value, at) => Object.is(value, b[at]))
export const beginRender = () => { index = 0 }
export const flushEffects = () => { while (pendingEffects.length) pendingEffects.shift()() }
export const resetHooks = () => { for (const slot of slots) slot?.cleanup?.(); slots = []; index = 0; pendingEffects.length = 0 }
const slot = () => { const at = index; index += 1; return [slots[at] ??= {}, at] }
export const useRef = (initial) => { const [s] = slot(); return (s.ref ??= { current: initial }) }
export const useMemo = (make, deps) => { const [s] = slot(); if (!same(s.deps, deps)) { s.value = make(); s.deps = deps } return s.value }
export const useCallback = (fn, deps) => useMemo(() => fn, deps)
const effect = (run, deps) => {
  const [s] = slot()
  if (same(s.deps, deps)) return
  s.deps = deps
  pendingEffects.push(() => { s.cleanup?.(); const result = run(); s.cleanup = typeof result === 'function' ? result : undefined })
}
export const useEffect = effect
export const useLayoutEffect = effect
export default { useRef, useMemo, useCallback, useEffect, useLayoutEffect }
