import {
  Bold,
  Braces,
  Code,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Italic,
  Link2,
  List,
  ListChecks,
  ListCollapse,
  ListOrdered,
  Minus,
  MoreHorizontal,
  Pilcrow,
  Plus,
  SlidersHorizontal,
  Quote,
  Sigma,
  Strikethrough,
  Subscript,
  Superscript,
  Table2,
  Underline,
  Highlighter,
} from 'lucide-react'
import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { editorFormatStore } from '../lib/wordEditing'
import { createPortal } from 'react-dom'
import { uiFormat, uiText } from '../i18n'
import { operandsForButton, simpleLatexSnippet, type SimpleLatexButton, type SimpleLatexOperands } from '../lib/simpleLatex'
import type { MarkdownFormatAction } from './MarkdownEditor'
import { ToolbarMenu } from './ToolbarMenu'
import { useToolbarSurface } from '../lib/toolbar/layout'
import { defaultSurface } from '../lib/toolbar/profiles'
import { windowTop } from '../lib/windowTop'

type FormattingToolbarProps = {
  disabled?: boolean
  onFormat: (action: MarkdownFormatAction) => void
  onInsertLatex: (button: SimpleLatexButton, operands: SimpleLatexOperands) => void
  onLatexError?: (message: string) => void
  /** Text boxes on the sheet take plain markdown only: no formula inputs. */
  hideLatex?: boolean
  /** Settings toggle: hide every button whose action can simply be typed as Markdown. */
  hideTypeable?: boolean
  /** Extra controls at the end of the bar (the text-box bar adds size, colour and remove). */
  trailing?: ReactNode
  /** How many 24 px buttons `trailing` occupies, so the overflow menu can be computed. */
  trailingSlots?: number
  /** Open the "Mehr" menu on first paint (static markup checks). */
  defaultMoreOpen?: boolean
  /** Show bold, superscript, lists … as pressed while the caret of the note editor is in them. */
  trackActive?: boolean
  /** The ¶ toggle: Markdown marks shown (true) or hidden Word-like (false). Omitted hides the toggle. */
  showMarks?: boolean
  onToggleMarks?: () => void
  /** The note toolbar: follows the user's toolbar profile. The text-box bar keeps the default layout. */
  customizable?: boolean
}

const noSnapshot = () => ''
const noSubscribe = () => () => undefined

const LATEX_BUTTONS: Array<{ id: SimpleLatexButton; label: string; glyph: string }> = [
  { id: 'fraction', label: 'Bruch', glyph: 'a/b' },
  { id: 'sqrt', label: 'Quadratwurzel', glyph: '√' },
  { id: 'superscript', label: 'Potenz aᵇ', glyph: 'aᵇ' },
  { id: 'subscript', label: 'Index aᵢ', glyph: 'aᵢ' },
  { id: 'plus', label: 'Plus', glyph: '+' },
  { id: 'minus', label: 'Minus', glyph: '−' },
  { id: 'equals', label: 'Gleich', glyph: '=' },
  { id: 'pi', label: 'Pi', glyph: 'π' },
  { id: 'alpha', label: 'Alpha', glyph: 'α' },
]

type ActionEntry = {
  action: MarkdownFormatAction
  label: string
  shortcut?: string
  icon: typeof Bold
}

/** Singular and plural of the table grid cell label ("1 Zeile und 1 Spalte"). */
export const tableGridLabel = (rows: number, columns: number) => {
  const values = { p1: rows, p2: columns }
  if (rows === 1) {
    return columns === 1
      ? uiText('Tabelle mit 1 Zeile und 1 Spalte einfügen', 'Insert table with 1 row and 1 column')
      : uiFormat('Tabelle mit 1 Zeile und {p2} Spalten einfügen', 'Insert table with 1 row and {p2} columns', values)
  }
  return columns === 1
    ? uiFormat('Tabelle mit {p1} Zeilen und 1 Spalte einfügen', 'Insert table with {p1} rows and 1 column', values)
    : uiFormat('Tabelle mit {p1} Zeilen und {p2} Spalten einfügen', 'Insert table with {p1} rows and {p2} columns', values)
}

/** Heading levels live in one menu so the bar shows no digits. */
const HEADINGS: ActionEntry[] = [
  { action: 'heading1', label: 'Überschrift 1', icon: Heading1 },
  { action: 'heading2', label: 'Überschrift 2', icon: Heading2 },
  { action: 'heading3', label: 'Überschrift 3', icon: Heading3 },
  { action: 'heading4', label: 'Überschrift 4', icon: Heading4 },
  { action: 'heading5', label: 'Überschrift 5', icon: Heading5 },
  { action: 'heading6', label: 'Überschrift 6', icon: Heading6 },
]

/** Frequent actions in bar order; `group` draws a separator between neighbours. */
const PRIMARY: Array<ActionEntry & { group: number }> = [
  { action: 'bold', label: 'Fett', shortcut: 'Strg+B', icon: Bold, group: 1 },
  { action: 'italic', label: 'Kursiv', shortcut: 'Strg+I', icon: Italic, group: 1 },
  { action: 'underline', label: 'Unterstrichen', shortcut: 'Strg+U', icon: Underline, group: 1 },
  { action: 'strike', label: 'Durchgestrichen', icon: Strikethrough, group: 1 },
  { action: 'highlight', label: 'Hervorheben', icon: Highlighter, group: 1 },
  { action: 'inlineCode', label: 'Code', icon: Code, group: 1 },
  { action: 'link', label: 'Link', shortcut: 'Strg+K', icon: Link2, group: 1 },
  { action: 'bulletList', label: 'Aufzählung', icon: List, group: 2 },
  { action: 'numberedList', label: 'Nummerierte Liste', icon: ListOrdered, group: 2 },
  { action: 'checklist', label: 'Aufgabenliste', icon: ListChecks, group: 2 },
  { action: 'quote', label: 'Zitat', icon: Quote, group: 2 },
]

/** Text styles that left the main row; first section of the "Mehr" menu. */
const TEXT_STYLES: ActionEntry[] = [
  { action: 'subscript', label: 'Text tiefgestellt', shortcut: 'Strg+#', icon: Subscript },
  { action: 'superscript', label: 'Text hochgestellt', shortcut: 'Strg+Umschalt++', icon: Superscript },
]

/** Rarely used blocks: always grouped in the "Mehr" menu. `typeable` ones are hidden by the settings toggle. */
const RARE: Array<ActionEntry & { typeable: boolean }> = [
  { action: 'mathBlock', label: 'Mathematikblock', icon: Sigma, typeable: false },
  { action: 'details', label: 'Einklappbarer Bereich', icon: ListCollapse, typeable: false },
  { action: 'codeBlock', label: 'Codeblock', icon: Braces, typeable: true },
  { action: 'horizontalRule', label: 'Trennlinie', icon: Minus, typeable: true },
]

/** Actions that are on or off at the caret (shown pressed). */
const TOGGLES = new Set<MarkdownFormatAction>(['bold', 'italic', 'underline', 'strike', 'subscript', 'superscript', 'highlight', 'inlineCode', 'link', 'bulletList', 'numberedList', 'checklist', 'quote'])

const GRID_MAX = 8
const TABLE_MIN = 1
const TABLE_MAX = 20

/** Parses a size field: a whole number from 1 to 20, or null. */
export const parseTableSize = (value: string): number | null => {
  const text = value.trim()
  if (!/^\d{1,3}$/u.test(text)) return null
  const number = Number(text)
  return number >= TABLE_MIN && number <= TABLE_MAX ? number : null
}

/**
 * One compact menu row: "Tabelle", columns × rows and an insert button (Enter inserts too). The Word-style size grid is
 * only a small flyout beside the menu while the row is hovered or focused, so it never makes the menu taller.
 */
function TableRow({ disabled, onPick }: { disabled: boolean; onPick: (rows: number, columns: number) => void }) {
  const [columns, setColumns] = useState('3')
  const [rows, setRows] = useState('3')
  const [touched, setTouched] = useState(false)
  const [over, setOver] = useState(false)
  const [hover, setHover] = useState({ rows: 0, columns: 0 })
  const [flyout, setFlyout] = useState<{ left: number; top: number } | null>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const parsedColumns = parseTableSize(columns)
  const parsedRows = parseTableSize(rows)
  const invalid = touched && (parsedColumns === null || parsedRows === null)
  const insert = () => {
    setTouched(true)
    if (parsedColumns === null || parsedRows === null) return
    onPick(parsedRows, parsedColumns)
  }
  const leaveTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(leaveTimer.current), [])
  const show = () => {
    window.clearTimeout(leaveTimer.current)
    const rect = rowRef.current?.closest('.ftb-popover')?.getBoundingClientRect() ?? rowRef.current?.getBoundingClientRect()
    const row = rowRef.current?.getBoundingClientRect()
    if (!rect || !row) return
    const width = 8 + GRID_MAX * 16
    const left = rect.right + 6 + width <= window.innerWidth ? rect.right + 6 : Math.max(4, rect.left - 6 - width)
    setFlyout({ left, top: Math.max(4 + windowTop(), Math.min(row.top, window.innerHeight - width - 40)) })
    setOver(true)
  }
  // A short delay lets the pointer cross the gap between the row and the flyout.
  const hide = () => {
    window.clearTimeout(leaveTimer.current)
    leaveTimer.current = window.setTimeout(() => { setOver(false); setHover({ rows: 0, columns: 0 }) }, 160)
  }
  // The grid grows one step beyond the hovered cell, up to 8 × 8.
  const gridColumns = Math.min(GRID_MAX, Math.max(4, hover.columns + 1))
  const gridRows = Math.min(GRID_MAX, Math.max(4, hover.rows + 1))
  const cells = []
  for (let row = 1; row <= gridRows; row += 1) {
    for (let column = 1; column <= gridColumns; column += 1) {
      cells.push(
        <button
          key={`${row}x${column}`}
          type="button"
          data-menu-close
          className={row <= hover.rows && column <= hover.columns ? 'ftb-grid-cell is-lit' : 'ftb-grid-cell'}
          aria-label={tableGridLabel(row, column)}
          disabled={disabled}
          tabIndex={-1}
          onPointerEnter={() => setHover({ rows: row, columns: column })}
          onClick={() => onPick(row, column)}
        />,
      )
    }
  }
  const sizeInput = (label: string, value: string, set: (next: string) => void, parsed: number | null) => (
    <input
      aria-label={label}
      aria-invalid={touched && parsed === null ? true : undefined}
      className="ftb-table-size"
      disabled={disabled}
      inputMode="numeric"
      max={TABLE_MAX}
      min={TABLE_MIN}
      type="number"
      value={value}
      onChange={(event) => { set(event.target.value); setTouched(true) }}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        event.stopPropagation()
        // Through the button, so the click closes the menu like every other action.
        setTouched(true)
        rowRef.current?.querySelector<HTMLButtonElement>('.ftb-table-insert')?.click()
      }}
    />
  )
  return (
    <div
      ref={rowRef}
      className={invalid ? 'ftb-table-row is-invalid' : 'ftb-table-row'}
      role="group"
      aria-label="Tabelle"
      onPointerEnter={show}
      onPointerLeave={hide}
      onFocus={show}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hide() }}
    >
      <Table2 aria-hidden="true" size={15} strokeWidth={2} />
      <span className="ftb-table-label">Tabelle</span>
      {sizeInput('Spalten', columns, setColumns, parsedColumns)}
      <span aria-hidden="true">×</span>
      {sizeInput('Zeilen', rows, setRows, parsedRows)}
      <button type="button" className="ftb-table-insert" aria-label="Tabelle einfügen" title={invalid ? 'Zahl von 1 bis 20' : 'Tabelle einfügen'} disabled={disabled || invalid} data-menu-close={invalid ? undefined : ''} onClick={insert}>
        <Plus aria-hidden="true" size={14} strokeWidth={2.4} />
      </button>
      {over && flyout ? createPortal(
        <div className="ftb-grid" role="group" aria-label="Zeilen und Spalten" style={{ left: flyout.left, top: flyout.top, gridTemplateColumns: `repeat(${gridColumns}, 14px)` }}>
          {cells}
        </div>,
        document.body,
      ) : null}
    </div>
  )
}

/** Width of one button plus the gap, in px (matches the CSS). */
const UNIT = 30
const SEPARATOR_RESERVE = 28

const ENTRIES = new Map<string, ActionEntry & { group?: number; typeable?: boolean }>([
  ...PRIMARY.map((entry) => [entry.action, { ...entry, typeable: true }] as const),
  ...TEXT_STYLES.map((entry) => [entry.action, { ...entry, typeable: true }] as const),
  ...RARE.map((entry) => [entry.action, entry] as const),
])

/** Items the "hide buttons that can be typed as Markdown" setting removes. */
const isTypeable = (id: string) => id === 'heading' || ENTRIES.get(id)?.typeable === true

const SECTION_OF = new Map<string, string>([['subscript', 'text'], ['superscript', 'text'], ['marks', 'text'], ['table', 'block'], ['mathBlock', 'block'], ['details', 'block'], ['codeBlock', 'block'], ['horizontalRule', 'block'], ['latex', 'formula']])
const FIXED_DEFAULT = defaultSurface('format')

export const FormattingToolbar = memo(function FormattingToolbar({
  disabled = false,
  onFormat,
  onInsertLatex,
  onLatexError,
  hideLatex = false,
  hideTypeable = false,
  trailing,
  trailingSlots = 0,
  defaultMoreOpen = false,
  trackActive = false,
  showMarks,
  onToggleMarks,
  customizable = false,
}: FormattingToolbarProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const profile = useToolbarSurface('format')
  const layout = customizable ? profile : FIXED_DEFAULT
  const customize = customizable ? profile.customize : undefined
  const activeSnapshot = useSyncExternalStore(trackActive ? editorFormatStore.subscribe : noSubscribe, trackActive ? editorFormatStore.getSnapshot : noSnapshot, noSnapshot)
  const active = new Set(activeSnapshot ? activeSnapshot.split(' ') : [])
  const marksToggle = Boolean(onToggleMarks)
  const reservedSlots = trailingSlots
  // How many bar items fit; the rest moves into "Mehr". Vertical bars scroll, so they show all.
  const [fit, setFit] = useState(1000)
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const measure = () => {
      if (getComputedStyle(root).flexDirection === 'column') { setFit(1000); return }
      const free = root.clientWidth - UNIT * (1 + reservedSlots) - SEPARATOR_RESERVE
      setFit(Math.max(0, Math.floor(free / UNIT)))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [reservedSlots])

  const [firstPiece, setFirstPiece] = useState('')
  const [secondPiece, setSecondPiece] = useState('')
  const insertLatex = (button: SimpleLatexButton) => {
    const operands = operandsForButton(button, firstPiece, secondPiece)
    try {
      simpleLatexSnippet(button, operands)
      onInsertLatex(button, operands)
    } catch (error) {
      onLatexError?.(error instanceof Error ? error.message : 'Nur Zahlen oder Wörter, kein LaTeX-Code.')
    }
  }

  // Items the settings drop for good: typeable ones (settings toggle), the formula box on text boxes, the ¶ toggle without a handler.
  const usable = (id: string) => !(hideTypeable && isTypeable(id)) && !(id === 'latex' && hideLatex) && !(id === 'marks' && !marksToggle)
  const barIds = layout.bar.filter(usable)
  const visibleBar = barIds.slice(0, fit)
  const overflowBar = barIds.slice(fit)
  const moreIds = layout.more.filter(usable)

  const row = (entry: ActionEntry, key = entry.action) => {
    const Icon = entry.icon
    return (
      <button
        key={key}
        type="button"
        role="menuitem"
        className="ftb-row"
        data-menu-close
        aria-label={entry.label}
        aria-pressed={trackActive && TOGGLES.has(entry.action) ? active.has(entry.action) : undefined}
        disabled={disabled}
        onClick={() => onFormat(entry.action)}
      >
        <Icon aria-hidden="true" size={15} strokeWidth={2} />
        <span>{entry.label}</span>
        {entry.shortcut ? <kbd>{entry.shortcut}</kbd> : null}
      </button>
    )
  }

  const marksRow = (
    <button
      key="marks"
      type="button"
      role="menuitemcheckbox"
      className={showMarks ? 'ftb-row is-active' : 'ftb-row'}
      data-note-only
      aria-checked={Boolean(showMarks)}
      aria-label="Formatierungszeichen anzeigen"
      title="Formatierungszeichen anzeigen (Strg+Umschalt+8)"
      disabled={disabled}
      onClick={onToggleMarks}
    >
      <Pilcrow aria-hidden="true" size={15} strokeWidth={2} />
      <span>Formatierungszeichen anzeigen</span>
    </button>
  )

  const latexSection = (
    <div key="latex" className="ftb-section simple-latex-tools" role="group" aria-label="Einfaches LaTeX" title="Zahlen oder Wörter. Die Schaltflächen setzen die Formel.">
      <span className="ftb-heading"><Sigma aria-hidden="true" size={13} /> Formel</span>
      <div className="ftb-latex-inputs">
        <input aria-label="Erstes Stück" disabled={disabled} placeholder="Zahl oder Wort" spellCheck={false} value={firstPiece} onChange={(event) => setFirstPiece(event.target.value)} />
        <input aria-label="Zweites Stück" disabled={disabled} placeholder="Zahl oder Wort" spellCheck={false} value={secondPiece} onChange={(event) => setSecondPiece(event.target.value)} />
      </div>
      <div className="ftb-latex-buttons">
        {LATEX_BUTTONS.map(({ id, label, glyph }) => (
          <button aria-label={label} data-menu-close disabled={disabled} key={id} onClick={() => insertLatex(id)} title={label} type="button">{glyph}</button>
        ))}
      </div>
    </div>
  )

  const menuItem = (id: string): ReactNode => {
    if (id === 'heading') return HEADINGS.map((entry) => row(entry))
    if (id === 'marks') return marksRow
    if (id === 'table') return <TableRow key="table" disabled={disabled} onPick={(rows, columns) => onFormat(`table:${rows}x${columns}`)} />
    if (id === 'latex') return latexSection
    const entry = ENTRIES.get(id)
    return entry ? row(entry) : null
  }

  // Rows of the menu, grouped by section: items that did not fit the bar first, then the menu items in the user's order.
  const menuIds = [...overflowBar, ...moreIds].filter((id) => id === 'heading' || id === 'marks' || id === 'table' || id === 'latex' || ENTRIES.has(id))
  const groups: Array<{ section: string; ids: string[] }> = []
  for (const id of menuIds) {
    const section = overflowBar.includes(id) ? 'bar' : SECTION_OF.get(id) ?? 'bar'
    const last = groups[groups.length - 1]
    if (last && last.section === section) last.ids.push(id)
    else groups.push({ section, ids: [id] })
  }
  const hasMore = groups.length > 0 || Boolean(customize)

  let previousGroup = 0
  const barButton = (id: string, index: number) => {
    if (id === 'heading') {
      return (
        <ToolbarMenu key="heading" label="Überschrift" icon={<Heading aria-hidden="true" size={16} strokeWidth={2} />} disabled={disabled}>
          {HEADINGS.map((entry) => row(entry))}
        </ToolbarMenu>
      )
    }
    if (id === 'marks') {
      return (
        <button
          key="marks"
          type="button"
          aria-label="Formatierungszeichen anzeigen"
          aria-pressed={Boolean(showMarks)}
          className={showMarks ? 'is-active' : ''}
          disabled={disabled}
          title="Formatierungszeichen anzeigen (Strg+Umschalt+8)"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggleMarks}
        >
          <Pilcrow aria-hidden="true" size={16} strokeWidth={2} />
        </button>
      )
    }
    const entry = ENTRIES.get(id)
    if (!entry) return null
    const { action, label, shortcut, icon: Icon, group } = entry
    // A divider only between the neighbours of the original two groups.
    const separated = group !== undefined && previousGroup !== 0 && previousGroup !== group && index > 0
    if (group !== undefined) previousGroup = group
    return (
      <button
        aria-label={label}
        aria-pressed={trackActive && TOGGLES.has(action) ? active.has(action) : undefined}
        className={[separated ? 'has-divider' : '', trackActive && active.has(action) ? 'is-active' : ''].filter(Boolean).join(' ')}
        disabled={disabled}
        key={action}
        // Keep the caret (and a typing mode armed at it) in the note while clicking.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onFormat(action)}
        title={shortcut ? `${label} (${shortcut})` : label}
        type="button"
      >
        <Icon aria-hidden="true" size={16} strokeWidth={2} />
      </button>
    )
  }

  return (
    <div className="formatting-toolbar" ref={rootRef} aria-label="Markdown formatieren" role="toolbar">
      {visibleBar.map((id, index) => barButton(id, index))}
      {hasMore && (
        <ToolbarMenu
          className="ftb-more"
          label="Mehr"
          icon={<MoreHorizontal aria-hidden="true" size={16} strokeWidth={2} />}
          disabled={disabled}
          defaultOpen={defaultMoreOpen}
        >
          {groups.map((group, index) => (
            <Fragment key={`${group.section}-${index}`}>
              {index > 0 ? <hr className="ftb-rule" /> : null}
              {group.section === 'text' ? <span className="ftb-label">Text</span> : null}
              {group.section === 'block' ? <div className="ftb-insert"><span className="ftb-label">Block einfügen</span>{group.ids.map((id) => <Fragment key={id}>{menuItem(id)}</Fragment>)}</div> : group.ids.map((id) => <Fragment key={id}>{menuItem(id)}</Fragment>)}
            </Fragment>
          ))}
          {customize ? (
            <>
              {groups.length > 0 ? <hr className="ftb-rule" /> : null}
              <button type="button" role="menuitem" className="ftb-row" data-menu-close data-note-only aria-label="Werkzeugleiste anpassen …" onClick={customize}>
                <SlidersHorizontal aria-hidden="true" size={15} strokeWidth={2} />
                <span>Werkzeugleiste anpassen …</span>
              </button>
            </>
          ) : null}
        </ToolbarMenu>
      )}
      {trailing ? <><i className="ftb-sep" aria-hidden="true" />{trailing}</> : null}
    </div>
  )
})
