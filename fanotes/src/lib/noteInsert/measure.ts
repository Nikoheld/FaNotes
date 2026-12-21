import { EditorView } from '@codemirror/view'
import { measurePaperFrame } from '../sheetImage'
import type { NoteInsertGeometry, NoteTextBlock } from './api'

const OWN_EDITOR = '.markdown-editor:not(.is-embedded) .cm-editor'

/** Runs `read` with every line laid out (CodeMirror only estimates lines off screen), the way it lays out for printing. */
const withWholeText = <T,>(view: EditorView, read: () => T): T => {
  const internals = view as unknown as { viewState?: { printing?: boolean }; measure?: () => void }
  if (!internals.viewState || typeof internals.measure !== 'function') return read()
  internals.viewState.printing = true
  try {
    internals.measure()
    internals.measure()
    return read()
  } finally {
    internals.viewState.printing = false
    view.requestMeasure()
  }
}

const frameOf = (paper: HTMLElement) => {
  const rect = paper.getBoundingClientRect()
  const zoom = rect.width / Math.max(1, paper.offsetWidth)
  return { rect, zoom: zoom > 0 ? zoom : 1 }
}

const editorOf = (paper: ParentNode) => {
  const node = paper.querySelector<HTMLElement>(OWN_EDITOR)
  return node ? EditorView.findFromDOM(node) : null
}

/** Top and bottom of the line at `offset`, in paper px from the sheet's top edge. */
const lineOn = (view: EditorView, paper: HTMLElement, offset: number) => {
  const { rect, zoom } = frameOf(paper)
  const block = view.lineBlockAt(Math.min(offset, view.state.doc.length))
  const top = (view.documentTop + block.top * view.scaleY - rect.top) / zoom
  return { top, bottom: top + (block.height * view.scaleY) / zoom }
}

/** Width of the text column in paper px. */
export const textColumn = (paper: HTMLElement) => {
  const column = measurePaperFrame(paper)
  return column.unit / Math.max(0.01, column.zoom)
}

/** The open sheet of a typed or handwritten note. `textEnd` is where its last written line ends in the text. */
export const measureSheet = (paper: HTMLElement, textEnd: number, shown: number | null): NoteInsertGeometry | null => {
  const view = editorOf(paper)
  if (!view || !(paper.offsetWidth > 0)) return null
  return withWholeText(view, () => {
    const { rect, zoom } = frameOf(paper)
    const last = lineOn(view, paper, textEnd)
    let contentBottom = textEnd > 0 ? last.bottom : 0
    let flowBottom: number | undefined
    for (const node of paper.querySelectorAll<HTMLElement>('.worksheet-page, .note-text-field, .note-link-marker, .note-link-pin, .worksheet-error')) {
      const box = node.getBoundingClientRect()
      if (!(box.width > 0) || !(box.height > 0)) continue
      contentBottom = Math.max(contentBottom, (box.bottom - rect.top) / zoom)
    }
    for (const node of paper.querySelectorAll<HTMLElement>('.worksheet-layer:not(.is-floating)')) {
      const box = node.getBoundingClientRect()
      // The next block starts below this one's margin (styles.css .worksheet-layer).
      if (box.height > 0) flowBottom = Math.max(flowBottom ?? 0, (box.bottom - rect.top) / zoom + 26)
    }
    return {
      pane: paper.offsetWidth,
      column: textColumn(paper),
      sheetHeight: paper.offsetHeight,
      lineHeight: view.defaultLineHeight,
      textBottom: last.bottom,
      contentBottom,
      // styles.css .has-worksheet: such a sheet fills the window but for 64 px.
      room: Math.max(0, (paper.parentElement?.clientHeight ?? 0) - 64),
      ...(shown ? { shown } : {}),
      ...(flowBottom === undefined ? {} : { flowBottom }),
    }
  })
}

/** Where the start of the inserted part really is now, in paper px from the sheet's top edge; null while it is not shown. */
export const measureAnchor = (paper: HTMLElement, anchor: { kind: 'text'; offset: number } | { kind: 'flow'; id: string }): number | null => {
  if (anchor.kind === 'flow') {
    const layer = paper.querySelector<HTMLElement>(`.worksheet-layer[data-worksheet-id="${CSS.escape(anchor.id)}"]`)
    if (!layer || !(layer.offsetHeight > 0)) return null
    const { rect, zoom } = frameOf(paper)
    return (layer.getBoundingClientRect().top - rect.top) / zoom
  }
  const view = editorOf(paper)
  return view ? withWholeText(view, () => lineOn(view, paper, anchor.offset).top) : null
}

/** A hidden line of the note's own bookkeeping (a picture's or the handwriting's place); never text. */
const HIDDEN_LINE = /^[ \t]*<!--\s*fanotes-[^\n]*-->[ \t]*$/u

/** Blocks of Markdown that must not be torn apart: paragraphs, lists, tables, fences, formulas. */
export const splitTextBlocks = (text: string): Array<{ from: number; to: number }> => {
  const blocks: Array<{ from: number; to: number }> = []
  let from = -1
  let to = 0
  let at = 0
  let fence = ''
  for (const line of text.split('\n')) {
    const opening = /^\s*(`{3,}|~{3,}|\$\$)/u.exec(line)?.[1]
    if (fence) {
      if (opening && opening[0] === fence[0] && opening.length >= fence.length) fence = ''
    } else if (opening && !(opening === '$$' && line.trim().length > 2 && line.trim().endsWith('$$'))) fence = opening
    if ((!line.trim() || HIDDEN_LINE.test(line)) && !fence) {
      if (from >= 0) blocks.push({ from, to })
      from = -1
    } else {
      if (from < 0) from = at
      to = at + line.length
    }
    at += line.length + 1
  }
  if (from >= 0) blocks.push({ from, to })
  return blocks
}

const BOX_CHARS = 7_500

/**
 * The text as boxes of at most `maxHeight` paper px, so a long text does not become a hundred of them. Neighbouring
 * blocks keep the empty lines between them, so every line stays at the height it had. `lineOf` gives the place of the
 * line at an offset.
 */
export const textBoxBlocks = (text: string, lineOf: (offset: number) => { top: number; bottom: number }, maxHeight: number): NoteTextBlock[] => {
  const merged: Array<{ from: number; to: number; top: number; bottom: number }> = []
  for (const { from, to } of splitTextBlocks(text)) {
    const top = lineOf(from).top
    const { bottom } = lineOf(to)
    const last = merged[merged.length - 1]
    if (last && bottom - last.top <= maxHeight && to - last.from <= BOX_CHARS) Object.assign(last, { to, bottom })
    else merged.push({ from, to, top, bottom })
  }
  return merged.map(({ from, to, top, bottom }) => ({ text: text.slice(from, to).split('\n').map((line) => (HIDDEN_LINE.test(line) ? '' : line)).join('\n'), top, height: bottom - top }))
}

/** The text of a laid-out editor in boxes, each with its place on the sheet (`paper` holds the editor). */
export const measureTextBlocks = (paper: HTMLElement, maxHeight: number): NoteTextBlock[] => {
  const node = paper.querySelector<HTMLElement>('.cm-editor')
  const view = node ? EditorView.findFromDOM(node) : null
  if (!view) return []
  const style = getComputedStyle(view.contentDOM)
  const width = view.contentDOM.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
  return withWholeText(view, () => textBoxBlocks(view.state.doc.toString(), (offset) => lineOn(view, paper, offset), maxHeight).map((block) => ({ ...block, width })))
}
