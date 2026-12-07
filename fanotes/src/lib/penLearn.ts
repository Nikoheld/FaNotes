/**
 * "Learn" mode: captures the next key combination or scroll a tablet driver sends, so an ExpressKey, ring or dial
 * can be bound. While it listens, the input is swallowed so it does not also run an app shortcut or scroll.
 */
import { comboFromKeyEvent, wheelTriggerFromEvent, type PenTrigger } from './penBindings'

let learning = 0

export const isPenLearning = () => learning > 0

/** Starts listening; `onCapture` gets the trigger, `onCancel` runs on Escape. Returns the stop function. */
export const beginPenLearn = (onCapture: (trigger: PenTrigger) => void, onCancel?: () => void): (() => void) => {
  if (typeof window === 'undefined') return () => {}
  let done = false
  const stop = () => {
    if (done) return
    done = true
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('wheel', onWheel, true)
    // Keep the flag up one more tick: the keyup/wheel tail of the captured input must not run a binding.
    window.setTimeout(() => { learning = Math.max(0, learning - 1) }, 250)
  }
  const onKey = (event: KeyboardEvent) => {
    const combo = comboFromKeyEvent(event)
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!combo) return
    if (combo === 'Escape') { stop(); onCancel?.(); return }
    stop()
    onCapture({ kind: 'key', combo })
  }
  const onWheel = (event: WheelEvent) => {
    const trigger = wheelTriggerFromEvent(event)
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!trigger) return
    stop()
    onCapture(trigger)
  }
  learning += 1
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('wheel', onWheel, { capture: true, passive: false })
  return stop
}
