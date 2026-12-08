/**
 * Waits for the lift of one pointer (a short tap that decides on release).
 * Whichever of `pointerup` or `pointercancel` of that pointer comes first ends
 * the wait and removes both listeners; only a lift calls `onLift`. Returns a
 * disposer for an early stop. The earlier code removed only the `pointerup`
 * listener on a cancel and left the one-shot cancel listener behind after a
 * normal lift, so every tapped disclosure arrow left a listener on the window.
 */
export const watchPointerLift = (
  target: EventTarget,
  pointerId: number,
  onLift: (event: PointerEvent) => void,
): (() => void) => {
  const stop = () => {
    target.removeEventListener('pointerup', up, true)
    target.removeEventListener('pointercancel', cancel, true)
  }
  const up = (event: Event) => {
    if ((event as PointerEvent).pointerId !== pointerId) return
    stop()
    onLift(event as PointerEvent)
  }
  const cancel = (event: Event) => {
    if ((event as PointerEvent).pointerId !== pointerId) return
    stop()
  }
  target.addEventListener('pointerup', up, true)
  target.addEventListener('pointercancel', cancel, true)
  return stop
}
