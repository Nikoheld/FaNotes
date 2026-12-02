/**
 * Following links in the Markdown editor. A tap (touch or pen) on a rendered
 * link opens it; with the mouse, a plain click opens it only while the
 * formatting marks are shown, and in the Word-like mode (where a click places
 * the caret in the link text, like Word) Ctrl/Cmd+click does. Alt+Enter at the
 * caret always does.
 */
import { syntaxTree } from '@codemirror/language'
import { Facet, type EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import { hyperlinkAt } from './hyperlinks'
import { isWordMode } from './wordEditing'

/** Null leaves links inert (hosts that cannot open them). */
export const openLinkFacet = Facet.define<((href: string) => void) | null, ((href: string) => void) | null>({
  combine: (values) => values[0] ?? null,
})

export const isCodeBlockAt = (state: EditorState, position: number) => {
  let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(position, 1)
  while (node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true
    node = node.parent
  }
  return false
}

const hrefAtPosition = (state: EditorState, position: number) => {
  if (isCodeBlockAt(state, position)) return null
  const line = state.doc.lineAt(position)
  return hyperlinkAt(line.text, position - line.from)?.href ?? null
}

export const openLinkAtCursor = (view: EditorView) => {
  const open = view.state.facet(openLinkFacet)
  const head = view.state.selection.main.head
  // A caret right behind the link still means that link.
  const href = open ? hrefAtPosition(view.state, head) ?? (head > 0 ? hrefAtPosition(view.state, head - 1) : null) : null
  if (!href) return false
  open?.(href)
  return true
}

const PRESS_SLOP_PX = 6
/** Longer presses are a long press (text selection), not a click. */
const PRESS_LIMIT_MS = 600

class LinkOpening {
  private down: { x: number; y: number; at: number; held: boolean; mouse: boolean } | null = null
  private pending: string | null = null

  constructor(private readonly view: EditorView) {
    view.dom.addEventListener('pointerdown', this.onPointerDown, true)
    view.dom.addEventListener('contextmenu', this.onContextMenu, true)
    view.dom.addEventListener('mousedown', this.onMouseDown, true)
    view.dom.addEventListener('click', this.onClick, true)
  }

  destroy() {
    this.view.dom.removeEventListener('pointerdown', this.onPointerDown, true)
    this.view.dom.removeEventListener('contextmenu', this.onContextMenu, true)
    this.view.dom.removeEventListener('mousedown', this.onMouseDown, true)
    this.view.dom.removeEventListener('click', this.onClick, true)
  }

  private hrefUnder(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null
    if (!target || !this.view.contentDOM.contains(target)) return null
    const rendered = target.closest<HTMLElement>('.cm-live-link')
    const plainMouseClick = !event.ctrlKey && !event.metaKey && this.down?.mouse !== false
    if (rendered && !(plainMouseClick && isWordMode(this.view.state))) {
      // Table cells carry the destination; elsewhere it is read from the source behind the label.
      const carried = rendered.closest<HTMLElement>('[data-href]')?.dataset.href
      return carried ?? hrefAtPosition(this.view.state, this.view.posAtDOM(rendered, 0))
    }
    if (!event.ctrlKey && !event.metaKey) return null
    const position = this.view.posAtCoords({ x: event.clientX, y: event.clientY })
    return position === null ? null : hrefAtPosition(this.view.state, position)
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    this.down = { x: event.clientX, y: event.clientY, at: event.timeStamp, held: false, mouse: event.pointerType === 'mouse' }
  }

  private readonly onContextMenu = () => {
    if (this.down) this.down.held = true
  }

  private readonly onMouseDown = (event: MouseEvent) => {
    this.pending = null
    if (event.button !== 0 || event.shiftKey || event.altKey || event.detail > 1) return
    const press = this.down
    if (press && (press.held || event.timeStamp - press.at > PRESS_LIMIT_MS)) return
    const href = this.hrefUnder(event)
    if (!href) return
    // The caret stays where it is: moving it would turn the link back into its source.
    event.preventDefault()
    event.stopPropagation()
    this.pending = href
  }

  private readonly onClick = (event: MouseEvent) => {
    const href = this.pending
    this.pending = null
    if (!href) return
    event.preventDefault()
    event.stopPropagation()
    const press = this.down
    if (press && (press.held || Math.hypot(event.clientX - press.x, event.clientY - press.y) > PRESS_SLOP_PX)) return
    this.view.state.facet(openLinkFacet)?.(href)
  }
}

export const linkOpening = [
  ViewPlugin.fromClass(LinkOpening),
  EditorView.editorAttributes.of({ class: 'cm-links-open' }),
]
