import { EditorSelection, type Extension, type SelectionRange } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { isTouchLongPressEvent, isTouchReleasedEvent } from './touchInput'

/**
 * Finger text selection for the Markdown editor. Desktop Chromium has no
 * touch selection handles, so a finger could only place the caret. A long press
 * selects the word under the finger; moving the finger before lifting extends
 * the selection; two handles move either end; a small bar offers Cut, Copy,
 * Paste and Select all. Mouse and pen selection is untouched.
 */

const HANDLE_SIZE = 44
/** The emulated mouse press of a finger release arrives right after pointerup. */
const RELEASE_MOUSE_MS = 400
const MENU_ITEMS = [
  { id: 'cut', label: 'Ausschneiden' },
  { id: 'copy', label: 'Kopieren' },
  { id: 'paste', label: 'Einfügen' },
  { id: 'all', label: 'Alles auswählen' },
] as const
type MenuAction = (typeof MENU_ITEMS)[number]['id']

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    document.execCommand('copy')
  }
}

async function readClipboard(): Promise<string | null> {
  try {
    return await navigator.clipboard.readText()
  } catch {
    return null
  }
}

class TouchSelectionPlugin {
  private active = false
  private extending: { pointerId: number; anchor: number } | null = null
  private handleDrag: { pointerId: number; fixed: number; handle: HTMLElement } | null = null
  private readonly start: HTMLElement
  private readonly end: HTMLElement
  private readonly menu: HTMLElement
  private frame = 0
  private ignoreMouseUntil = 0

  constructor(private readonly view: EditorView) {
    this.start = this.createHandle('start')
    this.end = this.createHandle('end')
    this.menu = this.createMenu()
    this.hide()
    window.addEventListener('scroll', this.schedule, true)
    window.addEventListener('resize', this.schedule)
    window.addEventListener('pointerdown', this.onWindowPointerDown, true)
  }

  /** Called by the contextmenu handler when a long press lands in the text. */
  longPress(event: MouseEvent, released = false): boolean {
    const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos === null || this.view.state.readOnly) return false
    const word = this.view.state.wordAt(pos)
    const range = word ?? EditorSelection.cursor(pos)
    this.view.focus()
    this.view.dispatch({ selection: range, userEvent: 'select.pointer' })
    this.active = true
    if (released) {
      // A double tap: the finger is already up, so there is no drag to extend; the bar and handles show right away.
      this.ignoreMouseUntil = performance.now() + RELEASE_MOUSE_MS
      this.schedule()
      return true
    }
    this.ignoreMouseUntil = Number.POSITIVE_INFINITY
    this.extending = { pointerId: this.lastPointerId, anchor: range.anchor }
    window.addEventListener('pointermove', this.onExtendMove, true)
    window.addEventListener('pointerup', this.endExtend, true)
    window.addEventListener('pointercancel', this.endExtend, true)
    window.addEventListener('touchmove', this.blockScroll, { capture: true, passive: false })
    this.schedule()
    return true
  }

  /**
   * Lifting the finger after a long press also emits a mouse press. Selecting can move the text under
   * the finger (the live preview shows "###" or "**"), so that press would drop the selection again.
   */
  releaseMouse(): boolean {
    return performance.now() < this.ignoreMouseUntil
  }

  /** What was selected when the finger came down. */
  private selectedBefore: SelectionRange | null = null

  /**
   * After a single tap on selected text Chromium keeps the selection. The menu is closed then, so the next typed
   * letter would replace the text unnoticed: put the caret where the finger tapped, like a tap anywhere else.
   */
  tapped(event: MouseEvent): void {
    const main = this.view.state.selection.main
    if (!(event instanceof PointerEvent) || event.pointerType !== 'touch' || event.detail !== 1) return
    if (main.empty || !this.selectedBefore?.eq(main)) return
    const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos !== null) this.view.dispatch({ selection: EditorSelection.cursor(pos), userEvent: 'select.pointer' })
  }

  private lastPointerId = 0
  private readonly onWindowPointerDown = (event: PointerEvent): void => {
    this.ignoreMouseUntil = 0
    if (event.pointerType === 'touch') this.lastPointerId = event.pointerId
    this.selectedBefore = event.pointerType === 'touch' ? this.view.state.selection.main : null
    if (!this.active) return
    const target = event.target
    if (target instanceof Node && (this.menu.contains(target) || this.start.contains(target) || this.end.contains(target))) return
    // A tap or a click elsewhere ends the touch selection UI; the editor moves the caret itself.
    this.hide()
  }

  private readonly blockScroll = (event: TouchEvent): void => {
    if (this.extending && event.cancelable) event.preventDefault()
  }

  private readonly onExtendMove = (event: PointerEvent): void => {
    const state = this.extending
    if (!state || event.pointerType !== 'touch') return
    const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
    this.view.dispatch({ selection: EditorSelection.range(state.anchor, pos), userEvent: 'select.pointer' })
    this.menu.hidden = true
  }

  private readonly endExtend = (): void => {
    if (this.extending) this.ignoreMouseUntil = performance.now() + RELEASE_MOUSE_MS
    this.extending = null
    window.removeEventListener('pointermove', this.onExtendMove, true)
    window.removeEventListener('pointerup', this.endExtend, true)
    window.removeEventListener('pointercancel', this.endExtend, true)
    window.removeEventListener('touchmove', this.blockScroll, true)
    this.schedule()
  }

  private createHandle(kind: 'start' | 'end'): HTMLElement {
    const handle = document.createElement('div')
    handle.className = `cm-touch-handle cm-touch-handle--${kind}`
    handle.setAttribute('data-touch-native', '')
    handle.innerHTML = '<span></span>'
    handle.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return
      event.preventDefault()
      event.stopPropagation()
      const main = this.view.state.selection.main
      this.handleDrag = { pointerId: event.pointerId, fixed: kind === 'start' ? main.to : main.from, handle }
      handle.setPointerCapture(event.pointerId)
      this.menu.hidden = true
    })
    handle.addEventListener('pointermove', (event) => {
      const drag = this.handleDrag
      if (!drag || drag.handle !== handle || event.pointerId !== drag.pointerId) return
      // The finger sits below the line; aim at the line the handle belongs to.
      const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY - HANDLE_SIZE / 2 }, false)
      this.view.dispatch({ selection: EditorSelection.range(drag.fixed, pos), userEvent: 'select.pointer' })
    })
    const finish = (event: PointerEvent): void => {
      if (this.handleDrag?.pointerId !== event.pointerId) return
      this.handleDrag = null
      this.schedule()
    }
    handle.addEventListener('pointerup', finish)
    handle.addEventListener('pointercancel', finish)
    document.body.append(handle)
    return handle
  }

  private createMenu(): HTMLElement {
    const menu = document.createElement('div')
    menu.className = 'cm-touch-menu'
    menu.setAttribute('role', 'toolbar')
    menu.setAttribute('data-touch-native', '')
    for (const item of MENU_ITEMS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.action = item.id
      button.textContent = item.label
      button.addEventListener('pointerdown', (event) => event.preventDefault())
      button.addEventListener('click', () => void this.run(item.id))
      menu.append(button)
    }
    document.body.append(menu)
    return menu
  }

  private async run(action: MenuAction): Promise<void> {
    const { view } = this
    const main = view.state.selection.main
    view.focus()
    if (action === 'all') {
      view.dispatch({ selection: EditorSelection.range(0, view.state.doc.length), userEvent: 'select' })
      this.schedule()
      return
    }
    // Desktop app: the page may not read or write the clipboard itself, so the app runs the native
    // command. It arrives in the editor as a normal cut, copy or paste event.
    const native = window.fanotes?.editCommand
    if (native) {
      if (main.empty && action !== 'paste') return
      await native(action)
    } else if (action === 'copy' || action === 'cut') {
      if (main.empty) return
      await writeClipboard(view.state.sliceDoc(main.from, main.to))
      if (action === 'cut') view.dispatch(view.state.replaceSelection(''), { userEvent: 'delete.cut' })
    } else {
      const text = await readClipboard()
      if (text === null) document.execCommand('paste')
      else view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste' })
    }
    this.hide()
  }

  private readonly schedule = (): void => {
    if (this.frame) return
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0
      this.place()
    })
  }

  private place(): void {
    if (!this.active) return
    const main = this.view.state.selection.main
    const from = this.view.coordsAtPos(main.from)
    const to = this.view.coordsAtPos(main.to)
    if (!from || !to) { this.hide(); return }
    const show = (handle: HTMLElement, x: number, y: number): void => {
      handle.hidden = main.empty && handle === this.end
      handle.style.left = `${x - HANDLE_SIZE / 2}px`
      handle.style.top = `${y}px`
    }
    show(this.start, from.left, from.bottom)
    show(this.end, to.left, to.bottom)
    if (main.empty) this.start.hidden = false
    this.menu.hidden = this.extending !== null || this.handleDrag !== null
    // Without a selection there is nothing to cut or copy.
    for (const button of this.menu.querySelectorAll<HTMLButtonElement>('[data-action="cut"], [data-action="copy"]')) button.hidden = main.empty
    if (!this.menu.hidden) {
      const width = this.menu.offsetWidth || 280
      // Over the note, not over the sidebar beside it, as far as the pane is wide enough for the bar.
      const pane = (this.view.dom.closest('.workspace') ?? this.view.dom).getBoundingClientRect()
      const leftEdge = Math.max(8, Math.min(pane.left + 4, window.innerWidth - width - 8))
      const left = Math.min(Math.max(leftEdge, (from.left + to.left) / 2 - width / 2), window.innerWidth - width - 8)
      const top = from.top - 52
      this.menu.style.left = `${left}px`
      this.menu.style.top = `${top < 8 ? to.bottom + HANDLE_SIZE + 6 : top}px`
    }
  }

  private hide(): void {
    this.active = false
    this.start.hidden = true
    this.end.hidden = true
    this.menu.hidden = true
  }

  update(update: ViewUpdate): void {
    if (!this.active) return
    if (update.docChanged && update.state.selection.main.empty && !this.extending) this.hide()
    else if (update.selectionSet || update.geometryChanged || update.viewportChanged || update.docChanged) this.schedule()
  }

  destroy(): void {
    window.cancelAnimationFrame(this.frame)
    window.removeEventListener('scroll', this.schedule, true)
    window.removeEventListener('resize', this.schedule)
    window.removeEventListener('pointerdown', this.onWindowPointerDown, true)
    this.endExtend()
    this.start.remove()
    this.end.remove()
    this.menu.remove()
  }
}

const plugin = ViewPlugin.fromClass(TouchSelectionPlugin, {
  eventHandlers: {
    contextmenu(event: MouseEvent) {
      if (!isTouchLongPressEvent(event)) return false
      if (!this.longPress(event, isTouchReleasedEvent(event))) return false
      event.preventDefault()
      return true
    },
    click(event: MouseEvent) {
      this.tapped(event)
      return false
    },
    mousedown(event: MouseEvent) {
      if (!this.releaseMouse()) return false
      event.preventDefault()
      return true
    },
  },
})

export const touchSelection: Extension = plugin
