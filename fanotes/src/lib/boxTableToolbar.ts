import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'

/**
 * The table toolbar and the find bar in a text box. In a note it sits above the table and is as wide as the table; a box may be narrow, zoomed or at
 * the edge of the sheet, where that cut the toolbar off or put it under the box's move grip. Here it goes where all of it can be
 * reached: above the table, else above the grip, else below the table, always inside the part of the sheet that is on screen.
 */
const GAP = 4
type Span = { left: number; top: number; right: number; bottom: number }

/** Screen position of a `width` x `height` toolbar for `table`; `grip` is the box's move grip. */
export function tableToolbarSpot(table: Span, grip: Span | null, size: { width: number; height: number }, bounds: Span): { left: number; top: number } {
  const left = Math.max(bounds.left + GAP, Math.min(table.left, bounds.right - GAP - size.width))
  const hitsGrip = (top: number) => Boolean(grip && left < grip.right && left + size.width > grip.left && top < grip.bottom && top + size.height > grip.top)
  const fits = (top: number) => top >= bounds.top && top + size.height <= bounds.bottom && !hitsGrip(top)
  const spots = [table.top - GAP - size.height, ...(grip ? [grip.top - GAP - size.height] : []), table.bottom + GAP]
  const top = spots.find(fits) ?? Math.max(bounds.top + GAP, Math.min(table.bottom + GAP, bounds.bottom - GAP - size.height))
  return { left, top }
}

export const boxTableToolbar = ViewPlugin.fromClass(class {
  private readonly scroller: HTMLElement | null
  private readonly place = () => this.view.requestMeasure({ key: this, read: () => null, write: () => this.move() })

  constructor(private readonly view: EditorView) {
    this.scroller = view.dom.closest<HTMLElement>('.paper-view')
    for (const type of ['focusin', 'pointerover']) view.dom.addEventListener(type, this.place)
    this.scroller?.addEventListener('scroll', this.place, { passive: true })
    window.addEventListener('resize', this.place)
  }

  update(update: ViewUpdate) { if (update.geometryChanged || update.docChanged) this.place() }

  destroy() {
    for (const type of ['focusin', 'pointerover']) this.view.dom.removeEventListener(type, this.place)
    this.scroller?.removeEventListener('scroll', this.place)
    window.removeEventListener('resize', this.place)
  }

  private move() {
    const sheet = this.view.dom.closest('.unified-paper')?.getBoundingClientRect()
    if (!sheet) return
    const shown = this.scroller?.getBoundingClientRect()
    const bounds = {
      left: Math.max(sheet.left, shown?.left ?? 0, 0),
      top: Math.max(sheet.top, shown?.top ?? 0, 0),
      right: Math.min(sheet.right, shown?.right ?? window.innerWidth, window.innerWidth),
      bottom: Math.min(sheet.bottom, shown?.bottom ?? window.innerHeight, window.innerHeight),
    }
    const grip = this.view.dom.closest('.note-text-field')?.querySelector('.note-text-field-move')?.getBoundingClientRect() ?? null
    const bar = this.view.dom.querySelector<HTMLElement>('.cm-panels-top')
    const editor = this.view.dom.getBoundingClientRect()
    if (bar?.offsetWidth && editor.width) {
      const zoom = editor.width / this.view.dom.offsetWidth
      bar.style.maxWidth = `${Math.max(160, (bounds.right - bounds.left - GAP * 2) / zoom)}px`
      const spot = tableToolbarSpot(editor, grip, { width: bar.offsetWidth * zoom, height: bar.offsetHeight * zoom }, bounds)
      bar.style.left = `${(spot.left - editor.left) / zoom}px`
      bar.style.top = `${(spot.top - editor.top) / zoom}px`
    }
    for (const shell of this.view.dom.querySelectorAll<HTMLElement>('.cm-table-shell')) {
      const host = shell.querySelector<HTMLElement>('.cm-table-toolbar-host')
      const table = shell.getBoundingClientRect()
      if (!host || !shell.offsetWidth || !table.width) continue
      // The sheet is zoomed: styles are in sheet px, rectangles in screen px.
      const zoom = table.width / shell.offsetWidth
      host.style.maxWidth = `${Math.max(120, (bounds.right - bounds.left - GAP * 2) / zoom)}px`
      const spot = tableToolbarSpot(table, grip, { width: host.offsetWidth * zoom, height: host.offsetHeight * zoom }, bounds)
      host.style.left = `${(spot.left - table.left) / zoom}px`
      host.style.top = `${(spot.top - table.top) / zoom}px`
    }
  }
})
