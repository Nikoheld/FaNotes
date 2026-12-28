import type { ReactNode } from 'react'
import { translateUiText } from '../i18n'
import { createRoot, type Root as ReactRoot } from 'react-dom/client'
import { isolateHistory, redo, undo } from '@codemirror/commands'
import { getSearchQuery, setSearchQuery } from '@codemirror/search'
import { EditorSelection, EditorState, StateField } from '@codemirror/state'
import { EditorView, runScopeHandlers, WidgetType } from '@codemirror/view'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  FileCode2,
  Trash2,
} from 'lucide-react'
import {
  deleteColumn,
  deleteRow,
  escapeTableCell,
  fillCells,
  findTableBlocks,
  getCell,
  insertColumn,
  insertRow,
  keepCellEdit,
  parseTableLines,
  serializeTable,
  setCell,
  setColumnAlign,
  tableColumnCount,
  tableRowCount,
  type TableAlign,
  type TableBlock,
  type TableModel,
} from '../lib/markdownTable'
import { cellEditText, cellRawToEdit, domPositionAt, editOffsetOf, renderInlineMarkdown, tabularText, type InlineRenderContext } from '../lib/markdownTableDom'

import { docFlags } from '../lib/cmDocFlags'
import { buildFindQuery } from '../lib/editorFindBar'
import { windowIsInactive } from '../lib/windowFocus'

const blockCache = new WeakMap<object, TableBlock[]>()

/** Pipe tables of the document, cached per document version. */
export function tableBlocksOf(state: EditorState): TableBlock[] {
  let blocks = blockCache.get(state.doc)
  if (!blocks) {
    blocks = state.doc.length > 4 && docFlags(state.doc).pipe
      ? findTableBlocks(state.doc.lines, (number) => {
        const line = state.doc.line(number)
        return { text: line.text, from: line.from, to: line.to }
      })
      : []
    blockCache.set(state.doc, blocks)
  }
  return blocks
}

type ControllerHost = HTMLElement & { __tableController?: TableController }

/**
 * Whether the latest document change was an undo / redo (the editor's history, from any path:
 * keyboard, toolbar, menu). Tables read it while they adopt the new text: only a history step
 * moves the caret to the changed cell. Register it with the editor.
 */
export const tableWidgetState = StateField.define<boolean>({
  create: () => false,
  update: (_, transaction) => transaction.docChanged && (transaction.isUserEvent('undo') || transaction.isUserEvent('redo')),
})

const COMMIT_DELAY_MS = 350

type ToolbarState = {
  row: number
  column: number
  rows: number
  columns: number
  align: TableAlign
  editable: boolean
}

type ToolbarActions = {
  rowAbove: () => void
  rowBelow: () => void
  columnLeft: () => void
  columnRight: () => void
  removeRow: () => void
  removeColumn: () => void
  align: (align: TableAlign) => void
  removeTable: () => void
  source: () => void
}

function TableToolbar({ state, actions }: { state: ToolbarState; actions: ToolbarActions }) {
  const off = !state.editable
  const button = (label: string, icon: ReactNode, run: () => void, options: { disabled?: boolean; pressed?: boolean; text?: string; danger?: boolean } = {}) => (
    <button
      type="button"
      aria-label={translateUiText(label)}
      title={translateUiText(label)}
      aria-pressed={options.pressed}
      className={options.danger ? 'cm-table-tool is-danger' : 'cm-table-tool'}
      disabled={off || options.disabled}
      onClick={run}
    >
      {icon}
      {options.text ? <span>{translateUiText(options.text)}</span> : null}
    </button>
  )
  const size = 15
  return (
    <div className="cm-table-toolbar" role="toolbar" aria-label={translateUiText('Tabelle bearbeiten')} onPointerDown={(event) => event.preventDefault()}>
      {button('Zeile oberhalb einfügen', <BetweenHorizontalStart size={size} />, actions.rowAbove, { disabled: state.row === 0 })}
      {button('Zeile unterhalb einfügen', <BetweenHorizontalEnd size={size} />, actions.rowBelow)}
      {button('Spalte links einfügen', <BetweenVerticalStart size={size} />, actions.columnLeft)}
      {button('Spalte rechts einfügen', <BetweenVerticalEnd size={size} />, actions.columnRight)}
      <i className="cm-table-tool-sep" aria-hidden="true" />
      {button('Links ausrichten', <AlignLeft size={size} />, () => actions.align('left'), { pressed: state.align === 'left' })}
      {button('Zentrieren', <AlignCenter size={size} />, () => actions.align('center'), { pressed: state.align === 'center' })}
      {button('Rechts ausrichten', <AlignRight size={size} />, () => actions.align('right'), { pressed: state.align === 'right' })}
      <i className="cm-table-tool-sep" aria-hidden="true" />
      {button('Zeile löschen', <Trash2 size={size} />, actions.removeRow, { disabled: state.row === 0 || state.rows <= 2, text: 'Zeile', danger: true })}
      {button('Spalte löschen', <Trash2 size={size} />, actions.removeColumn, { disabled: state.columns <= 1, text: 'Spalte', danger: true })}
      {button('Tabelle löschen', <Trash2 size={size} />, actions.removeTable, { text: 'Tabelle', danger: true })}
      <i className="cm-table-tool-sep" aria-hidden="true" />
      {button('Markdown-Quelltext bearbeiten', <FileCode2 size={size} />, actions.source)}
    </div>
  )
}

const caretOffset = (cell: HTMLElement) => {
  const selection = cell.ownerDocument.getSelection()
  if (!selection || selection.rangeCount === 0 || !selection.anchorNode || !cell.contains(selection.anchorNode)) return null
  return editOffsetOf(cell, selection.anchorNode, selection.anchorOffset)
}

const placeCaret = (cell: HTMLElement, offset: number | 'end' | 'all') => {
  const doc = cell.ownerDocument
  const selection = doc.getSelection()
  if (!selection) return
  const range = doc.createRange()
  if (offset === 'all' || cell.childNodes.length === 0) {
    range.selectNodeContents(cell)
  } else if (offset === 'end') {
    range.selectNodeContents(cell)
    range.collapse(false)
  } else {
    const at = domPositionAt(cell, offset)
    range.setStart(at.node, at.offset)
    range.collapse(true)
  }
  selection.removeAllRanges()
  selection.addRange(range)
}

/** What the inline buttons of the formatting bar write into a cell: markers around the selection, or around a word to type over. */
const CELL_FORMATS: Partial<Record<string, [open: string, close: string, placeholder: string]>> = {
  bold: ['**', '**', 'fett'],
  italic: ['*', '*', 'kursiv'],
  strike: ['~~', '~~', 'Text'],
  underline: ['<u>', '</u>', 'Text'],
  highlight: ['==', '==', 'Text'],
  subscript: ['<sub>', '</sub>', 'Text'],
  superscript: ['<sup>', '</sup>', 'Text'],
  inlineCode: ['`', '`', 'Code'],
  link: ['[', '](https://)', 'Linktext'],
}

const selectInCell = (cell: HTMLElement, from: number, to: number) => {
  const selection = cell.ownerDocument.getSelection()
  const start = domPositionAt(cell, from)
  const end = domPositionAt(cell, to)
  selection?.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
}

type CellRange = { row1: number; column1: number; row2: number; column2: number }

class TableController {
  readonly dom: ControllerHost
  private readonly scroll: HTMLElement
  private readonly table: HTMLTableElement
  private readonly toolbarHost: HTMLElement
  private readonly root: ReactRoot
  private cells: HTMLTableCellElement[][] = []
  private timer: number | null = null
  private active = { row: 0, column: 0 }
  private editing: HTMLTableCellElement | null = null
  /** The cell whose typed text is not in the document yet (written after COMMIT_DELAY_MS). */
  private pending: { row: number; column: number } | null = null
  /** Set while the table's own Ctrl+Z / Ctrl+Y runs the editor history. */
  private ownHistoryStep = false
  /** Inside `sync` (a CodeMirror update): a dispatch now would throw, so commits wait for the timer. */
  private syncing = false
  private destroyed = false
  private range: CellRange | null = null
  private dragFrom: { row: number; column: number } | null = null
  private readonly onDocumentMouseUp = () => { this.dragFrom = null }

  constructor(
    private readonly view: EditorView,
    private model: TableModel,
    private docText: string,
    private readonly context: InlineRenderContext,
  ) {
    const doc = view.dom.ownerDocument
    this.dom = doc.createElement('div') as ControllerHost
    this.dom.className = 'cm-table-shell'
    this.dom.__tableController = this
    this.toolbarHost = doc.createElement('div')
    this.toolbarHost.className = 'cm-table-toolbar-host'
    this.scroll = doc.createElement('div')
    this.scroll.className = 'cm-table-scroll'
    this.table = doc.createElement('table')
    this.table.className = 'cm-table'
    this.table.setAttribute('role', 'grid')
    this.scroll.append(this.table)
    const addRow = doc.createElement('button')
    addRow.type = 'button'
    addRow.className = 'cm-table-add cm-table-add-row'
    addRow.setAttribute('aria-label', translateUiText('Zeile am Ende hinzufügen'))
    addRow.title = translateUiText('Zeile hinzufügen')
    addRow.textContent = '+'
    const addColumn = doc.createElement('button')
    addColumn.type = 'button'
    addColumn.className = 'cm-table-add cm-table-add-column'
    addColumn.setAttribute('aria-label', translateUiText('Spalte am Ende hinzufügen'))
    addColumn.title = translateUiText('Spalte hinzufügen')
    addColumn.textContent = '+'
    for (const add of [addRow, addColumn]) add.addEventListener('pointerdown', (event) => event.preventDefault())
    addRow.addEventListener('click', () => this.change(insertRow(this.model, tableRowCount(this.model)), { row: tableRowCount(this.model), column: 0 }))
    addColumn.addEventListener('click', () => this.change(insertColumn(this.model, tableColumnCount(this.model)), { row: 0, column: tableColumnCount(this.model) }))
    const body = doc.createElement('div')
    body.className = 'cm-table-body'
    body.append(this.scroll, addColumn)
    this.dom.append(this.toolbarHost, body, addRow)
    this.root = createRoot(this.toolbarHost)

    this.dom.addEventListener('focusin', (event) => this.onFocusIn(event))
    this.dom.addEventListener('focusout', (event) => this.onFocusOut(event))
    this.dom.addEventListener('input', (event) => this.onInput(event))
    this.dom.addEventListener('keydown', (event) => this.onKeyDown(event))
    this.dom.addEventListener('paste', (event) => this.onPaste(event))
    this.dom.addEventListener('copy', (event) => this.onCopy(event, false))
    this.dom.addEventListener('cut', (event) => this.onCopy(event, true))
    this.dom.addEventListener('mousedown', (event) => this.onMouseDown(event))
    this.dom.addEventListener('mouseover', (event) => this.onMouseOver(event))
    this.dom.addEventListener('selectstart', (event) => { if (this.range) event.preventDefault() })
    doc.addEventListener('mouseup', this.onDocumentMouseUp)
    this.dom.addEventListener('dragstart', (event) => event.preventDefault())
    this.render()
  }

  private get editable() {
    return !this.view.state.readOnly && this.view.state.facet(EditorView.editable)
  }

  destroy() {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.destroyed = true
    this.dom.ownerDocument.removeEventListener('mouseup', this.onDocumentMouseUp)
    const root = this.root
    // React refuses to unmount while it is rendering; defer to a task.
    window.setTimeout(() => root.unmount(), 0)
  }

  /** The document text changed from outside (undo, sync, source edit, another view): adopt it. */
  sync(source: string) {
    if (source === this.docText) return
    const parsed = parseTableLines(source.split('\n'))
    if (!parsed) return
    if (this.timer !== null) { window.clearTimeout(this.timer); this.timer = null }
    const history = this.ownHistoryStep || this.view.state.field(tableWidgetState, false) === true
    const hadFocus = this.dom.contains(this.dom.ownerDocument.activeElement)
    const before = this.model
    const editingAt = this.editing ? this.cellOf(this.editing) : null
    const offset = editingAt ? caretOffset(editingAt.cell) : null
    // The cell as typed: saving trims it (a trailing space while typing), the cell must not.
    const live = editingAt ? { row: editingAt.row, column: editingAt.column, text: cellEditText(editingAt.cell) } : null
    let next = parsed
    let keep = { row: this.active.row, column: this.active.column }
    const pending = this.pending
    if (pending) {
      // Typed text not saved yet: never drop it. Put it into the incoming table (its own cell wins,
      // being the newest user action) and save the result after the usual delay.
      const base = parseTableLines(this.docText.split('\n')) ?? parsed
      const merged = keepCellEdit(base, parsed, pending.row, pending.column, getCell(this.model, pending.row, pending.column))
      next = merged.model
      if (pending.row === keep.row && pending.column === keep.column) keep = { row: merged.row, column: merged.column }
      if (live && live.row === pending.row && live.column === pending.column) Object.assign(live, { row: merged.row, column: merged.column })
      this.pending = { row: merged.row, column: merged.column }
    }
    this.docText = source
    this.model = next
    this.editing = null
    // Replacing the focused cell fires focusout, whose commit would dispatch inside this update.
    this.syncing = true
    try {
      this.render()
      if (hadFocus) this.refocusAfterSync(before, next, history, keep, offset, live)
    } finally {
      this.syncing = false
    }
    if (this.pending) this.schedule()
  }

  private refocusAfterSync(before: TableModel, next: TableModel, history: boolean, keep: { row: number; column: number }, offset: number | null, live: { row: number; column: number; text: string } | null) {
    if (history) {
      // Undo / redo: put the caret where the text changed, not at the end of whatever cell was active.
      const changed = this.firstChange(before, next)
      if (changed) { this.focusCell(changed.row, changed.column, changed.offset); return }
    }
    // Any other change (sync, another view): the caret stays in its cell, at its offset.
    const row = Math.max(0, Math.min(keep.row, tableRowCount(next) - 1))
    const column = Math.max(0, Math.min(keep.column, tableColumnCount(next) - 1))
    const cell = this.cells[row]?.[column]
    if (cell && !history && live?.row === row && live.column === column && live.text !== cellRawToEdit(getCell(next, row, column)) && escapeTableCell(live.text) === getCell(next, row, column)) {
      // Same text as stored, only untrimmed: keep it as typed, caret included.
      this.focusCell(row, column, 'end')
      cell.textContent = live.text
      placeCaret(cell, offset === null ? 'end' : Math.min(offset, live.text.length))
      return
    }
    const length = cellRawToEdit(getCell(next, row, column)).length
    this.focusCell(row, column, history || offset === null ? 'end' : Math.min(offset, length))
  }

  /** First cell whose text differs, with the caret offset at the end of the changed stretch. */
  private firstChange(before: TableModel, after: TableModel): { row: number; column: number; offset: number } | null {
    const rows = Math.min(tableRowCount(before), tableRowCount(after))
    const columns = Math.min(tableColumnCount(before), tableColumnCount(after))
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const old = cellRawToEdit(getCell(before, row, column))
        const next = cellRawToEdit(getCell(after, row, column))
        if (old === next) continue
        let suffix = 0
        const prefix = (() => { let at = 0; while (at < old.length && at < next.length && old[at] === next[at]) at += 1; return at })()
        while (suffix < old.length - prefix && suffix < next.length - prefix && old[old.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix += 1
        return { row, column, offset: next.length - suffix }
      }
    }
    return null
  }

  // ---- rendering -----------------------------------------------------------

  private showRendered(cell: HTMLElement, row: number, column: number) {
    cell.replaceChildren()
    renderInlineMarkdown(getCell(this.model, row, column), cell, this.context)
  }

  private render() {
    const doc = this.dom.ownerDocument
    const editable = this.editable
    this.table.replaceChildren()
    this.cells = []
    this.range = null
    this.table.classList.remove('is-ranging')
    const make = (row: number) => {
      const tr = doc.createElement('tr')
      const line: HTMLTableCellElement[] = []
      for (let column = 0; column < tableColumnCount(this.model); column += 1) {
        const cell = doc.createElement(row === 0 ? 'th' : 'td')
        cell.dataset.row = String(row)
        cell.dataset.column = String(column)
        cell.setAttribute('role', row === 0 ? 'columnheader' : 'gridcell')
        cell.setAttribute('contenteditable', editable ? 'plaintext-only' : 'false')
        cell.spellcheck = true
        const align = this.model.align[column]
        if (align) cell.style.textAlign = align
        this.showRendered(cell, row, column)
        tr.append(cell)
        line.push(cell)
      }
      this.cells.push(line)
      return tr
    }
    const thead = doc.createElement('thead')
    thead.append(make(0))
    const tbody = doc.createElement('tbody')
    for (let row = 1; row < tableRowCount(this.model); row += 1) tbody.append(make(row))
    this.table.append(thead, tbody)
    this.renderToolbar()
  }

  private renderToolbar() {
    if (this.destroyed) return
    const state: ToolbarState = {
      row: this.active.row,
      column: this.active.column,
      rows: tableRowCount(this.model),
      columns: tableColumnCount(this.model),
      align: this.model.align[this.active.column] ?? null,
      editable: this.editable,
    }
    const at = this.active
    const actions: ToolbarActions = {
      rowAbove: () => { if (at.row > 0) this.change(insertRow(this.model, at.row), { row: at.row, column: at.column }) },
      rowBelow: () => this.change(insertRow(this.model, at.row + 1), { row: at.row + 1, column: at.column }),
      columnLeft: () => this.change(insertColumn(this.model, at.column), { row: at.row, column: at.column }),
      columnRight: () => this.change(insertColumn(this.model, at.column + 1), { row: at.row, column: at.column + 1 }),
      removeRow: () => {
        if (at.row === 0 || tableRowCount(this.model) <= 2) return
        this.change(deleteRow(this.model, at.row), { row: Math.min(at.row, tableRowCount(this.model) - 2), column: at.column })
      },
      removeColumn: () => {
        if (tableColumnCount(this.model) <= 1) return
        this.change(deleteColumn(this.model, at.column), { row: at.row, column: Math.min(at.column, tableColumnCount(this.model) - 2) })
      },
      align: (align) => this.change(setColumnAlign(this.model, at.column, this.model.align[at.column] === align ? null : align), at),
      removeTable: () => this.removeTable(),
      source: () => this.editSource(),
    }
    this.root.render(<TableToolbar state={state} actions={actions} />)
  }

  // ---- document ------------------------------------------------------------

  private locate(): TableBlock | null {
    let position: number
    try { position = this.view.posAtDOM(this.dom) } catch { return null }
    return tableBlocksOf(this.view.state).find((block) => block.from === position) ?? null
  }

  /** Writes the model into the note as one transaction. */
  private commit(isolate: boolean) {
    if (this.syncing) return
    if (this.timer !== null) { window.clearTimeout(this.timer); this.timer = null }
    if (!this.editable || this.destroyed) return
    const text = serializeTable(this.model)
    if (text === this.docText) { this.pending = null; return }
    const block = this.locate()
    if (!block || block.source !== this.docText) return
    this.pending = null
    this.docText = text
    this.view.dispatch({
      changes: { from: block.from, to: block.to, insert: text },
      userEvent: 'table.edit',
      annotations: isolate ? isolateHistory.of('full') : undefined,
    })
  }

  /** Flush a pending cell edit now (before saving, undo or leaving). */
  flush() { this.commit(false) }

  private schedule() {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => { this.timer = null; this.commit(false) }, COMMIT_DELAY_MS)
  }

  /** A structural edit: one undo step of its own. */
  private change(next: TableModel, focus: { row: number; column: number } | null) {
    if (!this.editable) return
    this.commit(true)
    this.model = next
    this.editing = null
    this.render()
    this.commit(true)
    if (focus) this.focusCell(Math.max(0, Math.min(focus.row, tableRowCount(next) - 1)), Math.max(0, Math.min(focus.column, tableColumnCount(next) - 1)), 'all')
  }

  private removeTable() {
    this.commit(true)
    const block = this.locate()
    if (!block || !this.editable) return
    const to = Math.min(this.view.state.doc.length, block.to + 1)
    this.view.dispatch({
      changes: { from: block.from, to },
      selection: EditorSelection.cursor(block.from),
      userEvent: 'table.delete',
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    })
    this.view.focus()
  }

  private editSource() {
    this.commit(true)
    const block = this.locate()
    if (!block) return
    this.view.dispatch({ selection: EditorSelection.cursor(block.from), scrollIntoView: true })
    this.view.focus()
  }

  private exit(direction: 'up' | 'down') {
    this.commit(false)
    const block = this.locate()
    if (!block) return
    const state = this.view.state
    if (direction === 'up') {
      if (block.from > 0) {
        this.view.dispatch({ selection: EditorSelection.cursor(block.from - 1), scrollIntoView: true })
      } else {
        this.view.dispatch({ changes: { from: 0, insert: '\n' }, selection: EditorSelection.cursor(0), scrollIntoView: true })
      }
    } else if (block.to < state.doc.length) {
      this.view.dispatch({ selection: EditorSelection.cursor(block.to + 1), scrollIntoView: true })
    } else {
      this.view.dispatch({ changes: { from: block.to, insert: '\n' }, selection: EditorSelection.cursor(block.to + 1), scrollIntoView: true })
    }
    this.view.focus()
  }

  // ---- focus & keyboard ----------------------------------------------------

  focusCell(row: number, column: number, where: 'end' | 'all' | number = 'end') {
    const cell = this.cells[row]?.[column]
    if (!cell) return
    this.active = { row, column }
    cell.focus({ preventScroll: false })
    if (this.editing !== cell) this.onFocusIn({ target: cell } as unknown as Event)
    placeCaret(cell, where)
  }

  private cellOf(target: EventTarget | null): { cell: HTMLTableCellElement; row: number; column: number } | null {
    const cell = (target as HTMLElement | null)?.closest?.('th, td') as HTMLTableCellElement | null
    if (!cell || !this.dom.contains(cell)) return null
    return { cell, row: Number(cell.dataset.row), column: Number(cell.dataset.column) }
  }

  private onFocusIn(event: Event) {
    const hit = this.cellOf(event.target)
    if (!hit) return
    this.active = { row: hit.row, column: hit.column }
    if (this.editing !== hit.cell && this.editable) {
      const raw = cellRawToEdit(getCell(this.model, hit.row, hit.column))
      this.editing = hit.cell
      hit.cell.classList.add('is-editing')
      // Plain cells keep the caret where it was clicked; formatted ones switch to their Markdown source.
      if (cellEditText(hit.cell) !== raw) {
        hit.cell.textContent = raw
        placeCaret(hit.cell, 'end')
      }
    }
    this.renderToolbar()
  }

  private onFocusOut(event: FocusEvent) {
    // The window lost its activation (symbol panel, other program): the cell keeps the caret.
    if (windowIsInactive()) return
    const hit = this.cellOf(event.target)
    if (!hit) return
    this.commit(false)
    if (this.editing === hit.cell) {
      this.editing = null
      hit.cell.classList.remove('is-editing')
      if (this.cells[hit.row]?.[hit.column] === hit.cell) this.showRendered(hit.cell, hit.row, hit.column)
    }
  }

  private onInput(event: Event) {
    const hit = this.cellOf(event.target)
    if (!hit || !this.editable) return
    this.model = setCell(this.model, hit.row, hit.column, escapeTableCell(cellEditText(hit.cell)))
    this.pending = { row: hit.row, column: hit.column }
    this.schedule()
  }

  /** The cell that has the keyboard, or null. */
  private get focusedCell() {
    return this.editing && this.editable && this.dom.ownerDocument.activeElement === this.editing ? this.editing : null
  }

  /** Runs a button of the formatting bar in the cell that has the caret; null when none has it, false when a cell cannot hold it. */
  format(action: string): boolean | null {
    const cell = this.focusedCell
    if (!cell) return null
    const format = CELL_FORMATS[action]
    const selection = cell.ownerDocument.getSelection()
    if (!format || !selection?.anchorNode || !selection.focusNode || !cell.contains(selection.anchorNode) || !cell.contains(selection.focusNode)) return false
    const [open, close, placeholder] = format
    const text = cellEditText(cell)
    const ends = [editOffsetOf(cell, selection.anchorNode, selection.anchorOffset), editOffsetOf(cell, selection.focusNode, selection.focusOffset)].sort((a, b) => a - b)
    const [from, to] = ends
    const write = (start: number, end: number, insert: string, selectFrom: number, selectTo: number) => {
      selectInCell(cell, start, end)
      cell.ownerDocument.execCommand(insert ? 'insertText' : 'delete', false, insert)
      selectInCell(cell, selectFrom, selectTo)
    }
    // `**` around a word is bold and no italic: only an odd number of stars holds one for italic.
    const stars = (part: string) => /^\**/u.exec(part)![0].length
    const reversed = (part: string) => Array.from(part).reverse().join('')
    const has = (before: string, after: string) => before.endsWith(open) && after.startsWith(close)
      && (action !== 'italic' || (stars(reversed(before)) % 2 === 1 && stars(after) % 2 === 1))
    if (action !== 'link') {
      const inner = text.slice(from, to)
      if (has(text.slice(0, from), text.slice(to))) { write(from - open.length, to + close.length, inner, from - open.length, to - open.length); return true }
      if (inner.length > open.length + close.length && inner.startsWith(open) && inner.endsWith(close)
        && (action !== 'italic' || (stars(inner) % 2 === 1 && stars(reversed(inner)) % 2 === 1))) {
        write(from, to, inner.slice(open.length, -close.length), from, to - open.length - close.length)
        return true
      }
    }
    const body = text.slice(from, to) || translateUiText(placeholder)
    // A link: its address is what is typed next. Everything else keeps the text selected.
    const address = from + open.length + body.length + 2
    write(from, to, `${open}${body}${close}`, action === 'link' ? address : from + open.length, action === 'link' ? address + 'https://'.length : from + open.length + body.length)
    return true
  }

  private onKeyDown(event: KeyboardEvent) {
    const hit = this.cellOf(event.target)
    if (!hit || event.isComposing) return
    const { cell, row, column } = hit
    const mod = event.ctrlKey || event.metaKey
    const key = event.key
    const rows = tableRowCount(this.model)
    const columns = tableColumnCount(this.model)
    const stop = () => { event.preventDefault(); event.stopPropagation() }
    if (this.range) {
      if ((key === 'Delete' || key === 'Backspace') && !mod) { stop(); this.clearRangeCells(); return }
      if (!mod && key !== 'Shift' && key !== 'Control' && key !== 'Meta' && key !== 'Alt') this.setRange(null)
    }
    if (mod && !event.altKey) {
      const lower = key.toLowerCase()
      if (lower === 'z' || lower === 'y') {
        stop()
        this.commit(true)
        this.ownHistoryStep = true
        try {
          if (lower === 'y' || event.shiftKey) redo(this.view)
          else undo(this.view)
        } finally {
          this.ownHistoryStep = false
        }
        return
      }
      if (lower === 's') {
        this.commit(false)
        if (runScopeHandlers(this.view, event, 'editor')) event.preventDefault()
        return
      }
      // The text of the cell first; pressed again, the whole note.
      if (lower === 'a' && !event.shiftKey) {
        const length = cellEditText(cell).length
        if (length && (cell.ownerDocument.getSelection()?.toString().length ?? 0) < length) { stop(); selectInCell(cell, 0, length) }
        return
      }
      if ((lower === 'f' || lower === 'h') && !event.shiftKey) { this.find(event); return }
      const action = event.shiftKey ? undefined : ({ b: 'bold', i: 'italic', u: 'underline', k: 'link' } as Partial<Record<string, string>>)[lower]
      if (action) { stop(); this.format(action) }
      return
    }
    if (key === 'F3' && !event.altKey) { this.find(event); return }
    if (key === 'Tab') {
      stop()
      if (event.shiftKey) {
        if (column > 0) this.focusCell(row, column - 1, 'all')
        else if (row > 0) this.focusCell(row - 1, columns - 1, 'all')
        return
      }
      if (column < columns - 1) this.focusCell(row, column + 1, 'all')
      else if (row < rows - 1) this.focusCell(row + 1, 0, 'all')
      else this.change(insertRow(this.model, rows), { row: rows, column: 0 })
      return
    }
    if (key === 'Enter') {
      stop()
      if (event.shiftKey) { cell.ownerDocument.execCommand('insertText', false, '\n'); return }
      if (row < rows - 1) this.focusCell(row + 1, column, 'all')
      else this.change(insertRow(this.model, rows), { row: rows, column })
      return
    }
    if (key === 'Escape') { stop(); this.exit('down'); return }
    const selection = cell.ownerDocument.getSelection()
    if (!selection?.isCollapsed || event.shiftKey || event.altKey) return
    const offset = caretOffset(cell) ?? 0
    const length = cellEditText(cell).length
    if (key === 'ArrowLeft' && offset === 0) {
      if (column > 0) { stop(); this.focusCell(row, column - 1, 'end') }
      else if (row > 0) { stop(); this.focusCell(row - 1, columns - 1, 'end') }
      return
    }
    if (key === 'ArrowRight' && offset === length) {
      if (column < columns - 1) { stop(); this.focusCell(row, column + 1, 0) }
      else if (row < rows - 1) { stop(); this.focusCell(row + 1, 0, 0) }
      return
    }
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const range = selection.rangeCount ? selection.getRangeAt(0) : null
      const caret = range?.getClientRects()[0] ?? range?.getBoundingClientRect()
      const box = cell.getBoundingClientRect()
      // Only the first / last visual line of a wrapped cell counts as the edge.
      const style = cell.ownerDocument.defaultView?.getComputedStyle(cell)
      const line = (caret && caret.height > 0 ? caret.height : 20) * 0.8
      const padTop = Number.parseFloat(style?.paddingTop ?? '') || 0
      const padBottom = Number.parseFloat(style?.paddingBottom ?? '') || 0
      const edge = key === 'ArrowUp'
        ? !caret || caret.height === 0 || caret.top - (box.top + padTop) < line
        : !caret || caret.height === 0 || (box.bottom - padBottom) - caret.bottom < line
      if (!edge) return
      stop()
      if (key === 'ArrowUp') {
        if (row > 0) this.focusCell(row - 1, column, 'end')
        else this.exit('up')
      } else if (row < rows - 1) {
        this.focusCell(row + 1, column, 'end')
      } else {
        this.exit('down')
      }
    }
  }

  /**
   * Strg+F, Strg+H and F3 in a cell are the note's own: the search starts at this table, with the word selected in the cell.
   * The caret of the note goes beside the table first, because inside it the table would turn into its source.
   */
  private find(event: KeyboardEvent) {
    const picked = this.dom.ownerDocument.getSelection()?.toString().trim() ?? ''
    this.commit(false)
    const block = this.locate()
    if (!block) return
    const { doc } = this.view.state
    const beside = block.from > 0 ? block.from - 1 : Math.min(doc.length, block.to + 1)
    this.view.dispatch({ selection: EditorSelection.cursor(beside) })
    if (!runScopeHandlers(this.view, event, 'editor')) return
    event.preventDefault()
    event.stopPropagation()
    // F3 went to a match without opening the bar: the keyboard goes on in the note, the cell may be gone.
    const focused = this.view.root.activeElement
    if (!focused?.closest('.fanotes-find')) this.view.focus()
    if (picked && picked.length < 80 && !picked.includes('\n') && event.key !== 'F3') {
      const { replace, caseSensitive, wholeWord, regexp } = getSearchQuery(this.view.state)
      this.view.dispatch({ effects: setSearchQuery.of(buildFindQuery({ search: picked, replace, caseSensitive, wholeWord, regexp })) })
      this.view.dom.querySelector<HTMLInputElement>('.fanotes-find input[name="search"]')?.select()
    }
  }

  // ---- selecting across cells ----------------------------------------------

  private setRange(next: CellRange | null) {
    this.range = next
    this.table.classList.toggle('is-ranging', Boolean(next))
    for (const line of this.cells) for (const cell of line) cell.classList.remove('is-selected')
    if (!next) return
    const [row1, row2] = [Math.min(next.row1, next.row2), Math.max(next.row1, next.row2)]
    const [column1, column2] = [Math.min(next.column1, next.column2), Math.max(next.column1, next.column2)]
    for (let row = row1; row <= row2; row += 1) for (let column = column1; column <= column2; column += 1) this.cells[row]?.[column]?.classList.add('is-selected')
  }

  /** Keeps a harmless native selection in the anchor cell so copy / cut / paste events still reach the table. */
  private holdFocusIn(row: number, column: number) {
    const cell = this.cells[row]?.[column]
    if (!cell) return
    if (this.dom.ownerDocument.activeElement !== cell) cell.focus({ preventScroll: true })
    placeCaret(cell, 'all')
  }

  private onMouseDown(event: MouseEvent) {
    if (event.button !== 0) return
    const hit = this.cellOf(event.target)
    if (!hit) return
    if (event.shiftKey && this.dom.contains(this.dom.ownerDocument.activeElement) && (this.active.row !== hit.row || this.active.column !== hit.column)) {
      event.preventDefault()
      const from = this.range ? { row: this.range.row1, column: this.range.column1 } : this.active
      this.setRange({ row1: from.row, column1: from.column, row2: hit.row, column2: hit.column })
      this.holdFocusIn(from.row, from.column)
      return
    }
    this.setRange(null)
    this.dragFrom = { row: hit.row, column: hit.column }
  }

  private onMouseOver(event: MouseEvent) {
    if (!this.dragFrom || (event.buttons & 1) === 0) { this.dragFrom = null; return }
    const hit = this.cellOf(event.target)
    if (!hit) return
    const from = this.dragFrom
    if (hit.row === from.row && hit.column === from.column) {
      if (this.range) this.setRange(null)
      return
    }
    this.setRange({ row1: from.row, column1: from.column, row2: hit.row, column2: hit.column })
    this.active = { row: from.row, column: from.column }
    this.holdFocusIn(from.row, from.column)
  }

  private rangeBounds() {
    const range = this.range
    if (!range) return null
    return {
      row1: Math.min(range.row1, range.row2),
      row2: Math.max(range.row1, range.row2),
      column1: Math.min(range.column1, range.column2),
      column2: Math.max(range.column1, range.column2),
    }
  }

  private clearRangeCells() {
    const bounds = this.rangeBounds()
    if (!bounds || !this.editable) return
    let next = this.model
    for (let row = bounds.row1; row <= bounds.row2; row += 1) for (let column = bounds.column1; column <= bounds.column2; column += 1) next = setCell(next, row, column, '')
    this.change(next, { row: bounds.row1, column: bounds.column1 })
  }

  private onCopy(event: ClipboardEvent, cut: boolean) {
    const bounds = this.rangeBounds()
    if (!bounds || !event.clipboardData) return
    event.preventDefault()
    event.stopPropagation()
    const field = (raw: string) => {
      const value = raw.replace(/\\\|/gu, '|').replace(/<br\s*\/?>/giu, '\n')
      return /[\t\n"]/u.test(value) ? `"${value.replace(/"/gu, '""')}"` : value
    }
    const lines: string[] = []
    for (let row = bounds.row1; row <= bounds.row2; row += 1) {
      const values: string[] = []
      for (let column = bounds.column1; column <= bounds.column2; column += 1) values.push(field(getCell(this.model, row, column)))
      lines.push(values.join('\t'))
    }
    event.clipboardData.setData('text/plain', lines.join('\n'))
    if (cut) this.clearRangeCells()
  }

  private onPaste(event: ClipboardEvent) {
    const hit = this.cellOf(event.target)
    if (!hit || !this.editable) return
    event.preventDefault()
    event.stopPropagation()
    const text = event.clipboardData?.getData('text/plain') ?? ''
    const grid = tabularText(text)
    if (grid && (grid.length > 1 || grid[0].length > 1)) {
      const origin = this.range ? { row: Math.min(this.range.row1, this.range.row2), column: Math.min(this.range.column1, this.range.column2) } : hit
      const next = fillCells(this.model, origin.row, origin.column, grid)
      this.change(next, { row: origin.row, column: origin.column })
      return
    }
    if (this.range) this.setRange(null)
    hit.cell.ownerDocument.execCommand('insertText', false, text.replace(/\r\n?/gu, '\n').replace(/\n+$/u, ''))
  }
}

export type TableWidgetOptions = { math: InlineRenderContext['math'] }

/** A pipe table drawn as an editable grid. The note text stays a GFM pipe table. */
export class TableWidget extends WidgetType {
  constructor(readonly source: string, readonly options: TableWidgetOptions) { super() }

  eq(other: TableWidget) { return other.source === this.source }

  toDOM(view: EditorView) {
    const model = parseTableLines(this.source.split('\n'))
    if (!model) return view.dom.ownerDocument.createElement('div')
    return new TableController(view, model, this.source, { math: this.options.math }).dom
  }

  updateDOM(dom: HTMLElement, view: EditorView) {
    void view
    const controller = (dom as ControllerHost).__tableController
    if (!controller) return false
    controller.sync(this.source)
    return true
  }

  destroy(dom: HTMLElement) {
    ;(dom as ControllerHost).__tableController?.destroy()
  }

  ignoreEvent() { return true }
}

const controllersOf = (view: EditorView) => Array.from(view.dom.querySelectorAll<ControllerHost>('.cm-table-shell'))
  .map((element) => element.__tableController)
  .filter((controller): controller is TableController => Boolean(controller))

/** Writes every pending cell edit into the document (before saving or switching notes). */
export function flushTableEdits(view: EditorView) {
  for (const controller of controllersOf(view)) controller.flush()
}

/** Runs a button of the formatting bar in the table cell that has the caret; null when no cell has it. */
export function formatTableCell(view: EditorView, action: string): boolean | null {
  for (const controller of controllersOf(view)) {
    const done = controller.format(action)
    if (done !== null) return done
  }
  return null
}

/** Moves the caret into a cell of the rendered table that starts at `from`. */
export function focusTableCell(view: EditorView, from: number, row: number | 'last', column = 0): boolean {
  for (const controller of controllersOf(view)) {
    let position = -1
    try { position = view.posAtDOM(controller.dom) } catch { continue }
    if (position !== from) continue
    const last = (controller as unknown as { model: TableModel }).model
    controller.focusCell(row === 'last' ? tableRowCount(last) - 1 : row, column, 'end')
    return true
  }
  return false
}
