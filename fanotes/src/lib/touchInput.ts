/**
 * Finger input that Chromium does not provide on desktop (Electron on Windows
 * and Linux): a long press opens the context menu, and a draggable element can
 * be dragged by holding it for a moment and then moving the finger.
 *
 * It is one global, Pointer-Events based layer. Mouse and pen never take part,
 * so their behaviour is unchanged. Ink surfaces, sliders and text inputs are
 * left alone, so drawing, palm rejection and the finger draw/pan setting are
 * not touched.
 */

export const LONG_PRESS_MS = 500
export const LONG_PRESS_TOLERANCE_PX = 10
/** A finger that moves before this is scrolling; after it, a draggable item is picked up. */
export const TOUCH_DRAG_ARM_MS = 250
/** The menu timer ran this late: the page was busy, and what the finger did meanwhile may still be waiting. */
const LATE_TIMER_MS = 50
/** The click a finger release produces arrives right after pointerup. */
const CLICK_SWALLOW_MS = 400
/** A trusted `contextmenu` this soon after a finger touch (with no mouse or pen in between) came from the finger. */
const NATIVE_TOUCH_MENU_MS = 1500
/** Two short taps this close in time and place are a double tap. */
const DOUBLE_TAP_MS = 500
const DOUBLE_TAP_TOLERANCE_PX = 40
/** A palm resting while a pen or mouse was just in use must not switch the layout. */
const POINTER_QUIET_MS = 2000
export const TOUCH_INPUT_CLASS = 'is-touch-input'
export const TOUCH_SCREEN_CLASS = 'has-touch-screen'

/** Set on a `contextmenu` event that a long press produced. */
export const TOUCH_CONTEXT_MENU_FLAG = 'fanotesTouchLongPress'

const IGNORED_FOR_PRESS = 'canvas, input, textarea, select, [data-touch-native]'

type PressState = {
  id: number
  startX: number
  startY: number
  x: number
  y: number
  /** When the finger landed, by the event's own time. */
  startedAt: number
  target: Element
  source: HTMLElement | null
  timer: number
  fired: boolean
  dragging: boolean
  /** A long press selected a word of static text; the finger now extends it. */
  selecting: boolean
  transfer: DataTransfer | null
  over: Element | null
  droppable: boolean
}

/** Set on a touch `contextmenu` event whose finger is already lifted (a double tap), so nothing is left to extend. */
export const TOUCH_RELEASED_FLAG = 'fanotesTouchReleased'

export function isTouchReleasedEvent(event: Event): boolean {
  return Boolean((event as unknown as Record<string, unknown>)[TOUCH_RELEASED_FLAG])
}

export function isTouchLongPressEvent(event: Event): boolean {
  return Boolean((event as unknown as Record<string, unknown>)[TOUCH_CONTEXT_MENU_FLAG])
}

/**
 * When the finger did this, not when a busy page got round to it. The event's own time runs on the clock of
 * performance.now(); a missing one, or one from another clock that lies ahead, falls back to now.
 */
function eventTime(event: Event): number {
  const now = performance.now()
  return event.timeStamp > 0 && event.timeStamp <= now ? event.timeStamp : now
}

/** When the finger first left the spot it pressed. A busy page gets several moves as one event with the last one's time. */
function leftSpotAt(event: PointerEvent, state: PressState): number {
  // Chromium has the single moves only on a secure page (not over plain http).
  const moves = (event as Partial<PointerEvent>).getCoalescedEvents?.() ?? []
  const first = moves.find((move) => Math.hypot(move.clientX - state.startX, move.clientY - state.startY) > LONG_PRESS_TOLERANCE_PX)
  return eventTime(first ?? event)
}

function mouseInit(x: number, y: number, view: Window): MouseEventInit {
  return { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, view }
}

/**
 * A slider is only about 16 px tall. Under a coarse pointer it gets 12 px of
 * invisible padding, but Chromium only drags the thumb from the track itself,
 * so a finger that lands in the padding is followed here.
 */
function followRangeFinger(event: PointerEvent): boolean {
  const input = event.target
  if (!(input instanceof HTMLInputElement) || input.type !== 'range' || input.disabled) return false
  const box = input.getBoundingClientRect()
  const style = getComputedStyle(input)
  const top = box.top + (Number.parseFloat(style.paddingTop) || 0)
  const bottom = box.bottom - (Number.parseFloat(style.paddingBottom) || 0)
  if (event.clientY >= top && event.clientY <= bottom) return false
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) return false
  const apply = (clientX: number): void => {
    const thumb = 16
    const ratio = Math.min(1, Math.max(0, (clientX - box.left - thumb / 2) / Math.max(1, box.width - thumb)))
    const min = Number.parseFloat(input.min || '0')
    const max = Number.parseFloat(input.max || '100')
    const before = input.value
    setter.call(input, String(min + (max - min) * ratio))
    if (input.value !== before) input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  input.setPointerCapture(event.pointerId)
  apply(event.clientX)
  const move = (moveEvent: PointerEvent): void => { if (moveEvent.pointerId === event.pointerId) apply(moveEvent.clientX) }
  const finish = (endEvent: PointerEvent): void => {
    if (endEvent.pointerId !== event.pointerId) return
    input.removeEventListener('pointermove', move)
    input.removeEventListener('pointerup', finish)
    input.removeEventListener('pointercancel', finish)
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  input.addEventListener('pointermove', move)
  input.addEventListener('pointerup', finish)
  input.addEventListener('pointercancel', finish)
  return true
}

function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const position = (doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }).caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, offset: position.offset }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

/**
 * Static text (PDF text layer, rendered Markdown, settings copy) has no touch
 * selection on desktop Chromium. A long press that opened no menu selects the
 * word under the finger, so it can be copied or marked.
 */
function selectWordAt(doc: Document, x: number, y: number): boolean {
  const target = doc.elementFromPoint(x, y)
  if (!target || target.closest('input, textarea, select, button, canvas, [contenteditable="true"], [data-touch-native]')) return false
  const caret = caretAt(doc, x, y)
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return false
  const owner = caret.node.parentElement
  if (!owner || getComputedStyle(owner).userSelect === 'none') return false
  const selection = doc.defaultView?.getSelection()
  if (!selection) return false
  selection.setBaseAndExtent(caret.node, caret.offset, caret.node, caret.offset)
  selection.modify('move', 'backward', 'word')
  selection.modify('extend', 'forward', 'word')
  return !selection.isCollapsed
}

/** Set while the layer is installed: ends the long press that is counting down, as a second finger does. */
let cancelPress: (() => void) | null = null

/**
 * For whoever takes a second finger before this layer sees it (the ruler, turned with two fingers): the first one is
 * part of a gesture now and must not become a long press.
 */
export function cancelTouchLongPress(): void {
  cancelPress?.()
}

export function installTouchInput(doc: Document = document): () => void {
  const view = doc.defaultView
  if (!view || typeof view.PointerEvent === 'undefined') return () => undefined
  let press: PressState | null = null
  let swallowClickUntil = 0
  /** The finger whose click is swallowed (a long press or a drag); every new touch has a new number. */
  let swallowPointerId = -1
  const coarse = view.matchMedia('(any-pointer: coarse)')
  const syncTouchScreen = (): void => { doc.documentElement.classList.toggle(TOUCH_SCREEN_CLASS, coarse.matches) }
  syncTouchScreen()
  coarse.addEventListener('change', syncTouchScreen)
  let finePointerAt = -Infinity
  let touchAt = -Infinity
  let touchModeTimer = 0
  let touchDown = { id: -1, at: -Infinity, x: 0, y: 0 }
  let lastTap: { at: number; x: number; y: number } | null = null
  /** The last touch was one short tap: not the second of a double tap, not a long press and not a drag. */
  let singleTap = false

  const noteTap = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' || event.pointerId !== touchDown.id) return
    const { at, x, y } = touchDown
    const tapped = event.type === 'pointerup' && event.timeStamp - at < LONG_PRESS_MS && Math.hypot(event.clientX - x, event.clientY - y) <= LONG_PRESS_TOLERANCE_PX
    const second = tapped && lastTap !== null && at - lastTap.at < DOUBLE_TAP_MS && Math.hypot(x - lastTap.x, y - lastTap.y) <= DOUBLE_TAP_TOLERANCE_PX
    singleTap = tapped && !second
    lastTap = tapped ? { at: event.timeStamp, x, y } : null
  }

  /**
   * The note chrome is dense. While a finger is the active input it gets
   * roomier controls (`html.is-touch-input`); mouse and pen put it back. The
   * switch happens after the tap has been delivered so the tapped control does
   * not move away from under the finger.
   */
  const noteFinePointer = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return
    finePointerAt = performance.now()
    view.clearTimeout(touchModeTimer)
    doc.documentElement.classList.remove(TOUCH_INPUT_CLASS)
  }
  const noteTouchUp = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch') return
    touchAt = performance.now()
    if (performance.now() - finePointerAt < POINTER_QUIET_MS) return
    view.clearTimeout(touchModeTimer)
    touchModeTimer = view.setTimeout(() => doc.documentElement.classList.add(TOUCH_INPUT_CLASS), 0)
  }

  const clear = (): void => {
    if (press) view.clearTimeout(press.timer)
    press = null
  }

  /** Clicks are swallowed until `until`: those of this finger also later (a busy page), those of a newer finger never. */
  const swallowClicks = (pointerId: number, until: number): void => {
    swallowPointerId = pointerId
    swallowClickUntil = until
  }

  /** A release that never arrived (cancelled touch) must not swallow later taps. */
  const endOpenSwallow = (): void => {
    if (swallowClickUntil === Number.POSITIVE_INFINITY) swallowClickUntil = performance.now() + CLICK_SWALLOW_MS
  }

  cancelPress = () => { endOpenSwallow(); clear() }

  const fireContextMenu = (state: PressState): void => {
    if (press !== state || state.fired || state.dragging) return
    state.fired = true
    const target = doc.elementFromPoint(state.x, state.y) ?? state.target
    if (dispatchTouchContextMenu(target, state.x, state.y)) swallowClicks(state.id, Number.POSITIVE_INFINITY)
    else if (selectWordAt(doc, state.x, state.y)) {
      state.selecting = true
      swallowClicks(state.id, Number.POSITIVE_INFINITY)
    }
  }

  /** Our own touch menu event (flagged, so the editor's touch selection bar and the page menus answer it). True when something handled it. */
  const dispatchTouchContextMenu = (target: Element, x: number, y: number, released = false): boolean => {
    const event = new MouseEvent('contextmenu', { ...mouseInit(x, y, view), button: 2, buttons: 0 })
    ;(event as unknown as Record<string, unknown>)[TOUCH_CONTEXT_MENU_FLAG] = true
    if (released) (event as unknown as Record<string, unknown>)[TOUCH_RELEASED_FLAG] = true
    target.dispatchEvent(event)
    return event.defaultPrevented
  }

  const onDown = (event: PointerEvent): void => {
    endOpenSwallow()
    noteFinePointer(event)
    if (event.pointerType !== 'touch') return
    touchAt = performance.now()
    touchDown = { id: event.pointerId, at: event.timeStamp, x: event.clientX, y: event.clientY }
    singleTap = false
    if (followRangeFinger(event)) return
    if (press) { clear(); return }
    if (!(event.target instanceof Element)) return
    const target = event.target
    const source = target.closest<HTMLElement>('[draggable="true"]')
    const ignored = target.closest(IGNORED_FOR_PRESS)
    if (ignored && !source) return
    const state: PressState = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      startedAt: eventTime(event),
      target,
      source,
      timer: 0,
      fired: false,
      dragging: false,
      selecting: false,
      transfer: null,
      over: null,
      droppable: false,
    }
    const menuAt = state.startedAt + LONG_PRESS_MS
    state.timer = view.setTimeout(() => {
      if (performance.now() - menuAt <= LATE_TIMER_MS) { fireContextMenu(state); return }
      // The page was busy. The finger may have moved on or lifted long ago, so those events get their turn first.
      state.timer = view.setTimeout(() => fireContextMenu(state), LATE_TIMER_MS)
    }, Math.max(0, menuAt - performance.now()))
    press = state
  }

  const dispatchDrag = (type: string, target: Element, state: PressState): boolean => {
    const event = new DragEvent(type, { ...mouseInit(state.x, state.y, view), dataTransfer: state.transfer })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }

  const beginDrag = (state: PressState): void => {
    if (!state.source) return
    state.transfer = new DataTransfer()
    if (dispatchDrag('dragstart', state.source, state)) { clear(); return }
    state.dragging = true
    view.clearTimeout(state.timer)
    doc.documentElement.classList.add('is-touch-dragging')
  }

  const endDrag = (state: PressState, drop: boolean): void => {
    doc.documentElement.classList.remove('is-touch-dragging')
    const target = doc.elementFromPoint(state.x, state.y)
    if (drop && target && state.droppable) dispatchDrag('drop', target, state)
    else if (state.over) dispatchDrag('dragleave', state.over, state)
    if (state.source?.isConnected) dispatchDrag('dragend', state.source, state)
    swallowClicks(state.id, performance.now() + CLICK_SWALLOW_MS)
  }

  const onMove = (event: PointerEvent): void => {
    noteFinePointer(event)
    const state = press
    if (!state || event.pointerId !== state.id) return
    state.x = event.clientX
    state.y = event.clientY
    if (state.selecting) {
      const caret = caretAt(doc, state.x, state.y)
      if (caret) doc.defaultView?.getSelection()?.extend(caret.node, caret.offset)
      return
    }
    if (!state.dragging) {
      if (state.fired) return
      if (Math.hypot(state.x - state.startX, state.y - state.startY) <= LONG_PRESS_TOLERANCE_PX) return
      if (state.source && leftSpotAt(event, state) - state.startedAt >= TOUCH_DRAG_ARM_MS) beginDrag(state)
      else clear()
      if (!state.dragging) return
    }
    const target = doc.elementFromPoint(state.x, state.y)
    if (!target) return
    if (target !== state.over) {
      if (state.over) dispatchDrag('dragleave', state.over, state)
      dispatchDrag('dragenter', target, state)
      state.over = target
    }
    state.droppable = dispatchDrag('dragover', target, state)
  }

  const onEnd = (event: PointerEvent): void => {
    noteTouchUp(event)
    noteTap(event)
    const state = press
    if (!state || event.pointerId !== state.id) return
    if (state.dragging) endDrag(state, event.type === 'pointerup')
    if (state.fired || state.dragging || state.selecting) swallowClicks(state.id, performance.now() + CLICK_SWALLOW_MS)
    clear()
  }

  /** Once an item is picked up, the page must not start scrolling under the finger. */
  const onTouchMove = (event: TouchEvent): void => {
    if ((press?.dragging || press?.selecting) && event.cancelable) event.preventDefault()
  }

  const onClick = (event: MouseEvent): void => {
    const { pointerId = 0, pointerType } = event as Partial<PointerEvent>
    const byFinger = pointerType === 'touch' && pointerId > 0
    if (!(byFinger && pointerId === swallowPointerId)) {
      // A newer finger's tap counts at once. A click without a usable number (0, -1, the mouse echo of a touch) may still
      // belong to the long press and is held to the time.
      if (byFinger && pointerId === touchDown.id) return
      if (performance.now() >= swallowClickUntil) return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  /** Chromium on some platforms raises its own long-press menu; keep exactly one. */
  const onNativeContextMenu = (event: MouseEvent): void => {
    if (!event.isTrusted || isTouchLongPressEvent(event)) return
    if (press && !press.dragging) {
      if (press.fired) { event.stopImmediatePropagation(); event.preventDefault(); return }
      view.clearTimeout(press.timer)
      press.fired = true
      swallowClicks(press.id, Number.POSITIVE_INFINITY)
    } else if (performance.now() < swallowClickUntil) {
      event.stopImmediatePropagation()
      event.preventDefault()
    } else if (touchAt > finePointerAt && performance.now() - touchAt < NATIVE_TOUCH_MENU_MS) {
      // Chromium raises its own contextmenu when a finger selects a word (double tap) or lifts after a long press. It
      // must not open a second menu next to ours: swallow it and answer with our own touch menu, exactly once.
      // It also raises one for a single tap that lands on selected text. That tap closes the menu and must not open it again.
      event.stopImmediatePropagation()
      event.preventDefault()
      touchAt = -Infinity
      if (singleTap) return
      const target = doc.elementFromPoint(event.clientX, event.clientY) ?? (event.target instanceof Element ? event.target : null)
      if (target && !target.closest(IGNORED_FOR_PRESS) && dispatchTouchContextMenu(target, event.clientX, event.clientY, true)) swallowClicks(touchDown.id, performance.now() + CLICK_SWALLOW_MS)
    }
  }

  doc.addEventListener('pointerdown', onDown, true)
  doc.addEventListener('pointermove', onMove, true)
  doc.addEventListener('pointerup', onEnd, true)
  doc.addEventListener('pointercancel', onEnd, true)
  doc.addEventListener('touchmove', onTouchMove, { capture: true, passive: false })
  doc.addEventListener('click', onClick, true)
  doc.addEventListener('contextmenu', onNativeContextMenu, true)
  return () => {
    clear()
    cancelPress = null
    view.clearTimeout(touchModeTimer)
    coarse.removeEventListener('change', syncTouchScreen)
    doc.documentElement.classList.remove(TOUCH_INPUT_CLASS, TOUCH_SCREEN_CLASS)
    doc.removeEventListener('pointerdown', onDown, true)
    doc.removeEventListener('pointermove', onMove, true)
    doc.removeEventListener('pointerup', onEnd, true)
    doc.removeEventListener('pointercancel', onEnd, true)
    doc.removeEventListener('touchmove', onTouchMove, true)
    doc.removeEventListener('click', onClick, true)
    doc.removeEventListener('contextmenu', onNativeContextMenu, true)
  }
}
