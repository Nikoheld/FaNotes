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
  Quote,
  Sigma,
  Strikethrough,
  Subscript,
  Superscript,
  Table2,
  Underline,
  Highlighter,
} from 'lucide-react'
import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { editorFormatStore } from '../lib/wordEditing'
import { uiText } from '../i18n'
import { operandsForButton, simpleLatexSnippet, type SimpleLatexButton, type SimpleLatexOperands } from '../lib/simpleLatex'
import type { MarkdownFormatAction } from './MarkdownEditor'
import { ToolbarMenu } from './ToolbarMenu'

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
}

const noSnapshot = () => ''
const noSubscribe = () => () => undefined

const LATEX_BUTTONS: Array<{ id: SimpleLatexButton; label: string; glyph: string }> = [
  { id: 'fraction', label: 'Bruch', glyph: 'a/b' },
  { id: 'sqrt', label: 'Quadratwurzel', glyph: '√' },
  { id: 'superscript', label: 'Hochgestellt', glyph: 'x²' },
  { id: 'subscript', label: 'Tiefgestellt', glyph: 'x₂' },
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
export const tableGridLabel = (rows: number, columns: number) => (
  uiText(
    `Tabelle mit ${rows} ${rows === 1 ? 'Zeile' : 'Zeilen'} und ${columns} ${columns === 1 ? 'Spalte' : 'Spalten'} einfügen`,
    `Insert table with ${rows} ${rows === 1 ? 'row' : 'rows'} and ${columns} ${columns === 1 ? 'column' : 'columns'}`,
  )
)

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

const GRID_ROWS = 8
const GRID_COLUMNS = 10

/** Word-style picker: hover or arrow over the grid, click to insert a table of that size. */
function TableGridPicker({ disabled, onPick }: { disabled: boolean; onPick: (rows: number, columns: number) => void }) {
  const [hover, setHover] = useState({ rows: 0, columns: 0 })
  const cells = []
  for (let row = 1; row <= GRID_ROWS; row += 1) {
    for (let column = 1; column <= GRID_COLUMNS; column += 1) {
      const lit = row <= hover.rows && column <= hover.columns
      cells.push(
        <button
          key={`${row}x${column}`}
          type="button"
                    data-menu-close
          className={lit ? 'ftb-grid-cell is-lit' : 'ftb-grid-cell'}
          aria-label={tableGridLabel(row, column)}
          disabled={disabled}
          tabIndex={row === 1 && column === 1 ? 0 : -1}
          onPointerEnter={() => setHover({ rows: row, columns: column })}
          onFocus={() => setHover({ rows: row, columns: column })}
          onClick={() => onPick(row, column)}
          onKeyDown={(event) => {
            const delta = event.key === 'ArrowRight' ? [0, 1] : event.key === 'ArrowLeft' ? [0, -1] : event.key === 'ArrowDown' ? [1, 0] : event.key === 'ArrowUp' ? [-1, 0] : null
            if (!delta) return
            event.preventDefault()
            const nextRow = Math.max(1, Math.min(GRID_ROWS, row + delta[0]))
            const nextColumn = Math.max(1, Math.min(GRID_COLUMNS, column + delta[1]))
            const grid = event.currentTarget.parentElement
            grid?.querySelectorAll<HTMLButtonElement>('.ftb-grid-cell').forEach((cell) => { cell.tabIndex = -1 })
            const target = grid?.children[(nextRow - 1) * GRID_COLUMNS + nextColumn - 1] as HTMLButtonElement | undefined
            if (target) { target.tabIndex = 0; target.focus() }
          }}
        />,
      )
    }
  }
  return (
    <div className="ftb-section ftb-table-picker" role="group" aria-label="Tabelle einfügen">
      <span className="ftb-heading"><Table2 aria-hidden="true" size={13} /> {hover.rows ? `Tabelle ${hover.rows} × ${hover.columns}` : 'Tabelle einfügen'}</span>
      <div className="ftb-grid" role="group" aria-label="Zeilen und Spalten" style={{ gridTemplateColumns: `repeat(${GRID_COLUMNS}, 1fr)` }} onPointerLeave={() => setHover({ rows: 0, columns: 0 })}>
        {cells}
      </div>
    </div>
  )
}

/** Width of one button plus the gap, in px (matches the CSS). */
const UNIT = 30
const SEPARATOR_RESERVE = 28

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
}: FormattingToolbarProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const activeSnapshot = useSyncExternalStore(trackActive ? editorFormatStore.subscribe : noSubscribe, trackActive ? editorFormatStore.getSnapshot : noSnapshot, noSnapshot)
  const active = new Set(activeSnapshot ? activeSnapshot.split(' ') : [])
  const marksToggle = Boolean(onToggleMarks)
  const reservedSlots = trailingSlots
  // How many primary items fit; everything else moves into "Mehr". Vertical bars scroll, so they show all.
  const [fit, setFit] = useState(PRIMARY.length + 1)
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const measure = () => {
      if (getComputedStyle(root).flexDirection === 'column') { setFit(PRIMARY.length + 1); return }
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

  // The heading menu is item 0, then PRIMARY. The settings toggle drops all of them.
  const showPrimary = !hideTypeable
  const visiblePrimary = showPrimary ? PRIMARY.filter((_, index) => index + 1 < fit) : []
  const headingVisible = showPrimary && fit >= 1
  const overflowPrimary = showPrimary ? PRIMARY.filter((_, index) => index + 1 >= fit) : []
  const rare = RARE.filter((entry) => !(hideTypeable && entry.typeable))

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

  const hasMore = showPrimary || marksToggle || overflowPrimary.length > 0 || rare.length > 0 || !hideLatex
  const textSection = showPrimary || marksToggle

  let previousGroup = 0
  return (
    <div className="formatting-toolbar" ref={rootRef} aria-label="Markdown formatieren" role="toolbar">
      {headingVisible && (
        <ToolbarMenu label="Überschrift" icon={<Heading aria-hidden="true" size={16} strokeWidth={2} />} disabled={disabled}>
          {HEADINGS.map((entry) => row(entry))}
        </ToolbarMenu>
      )}
      {visiblePrimary.map(({ action, label, shortcut, icon: Icon, group }) => {
        const separated = previousGroup !== 0 && previousGroup !== group
        previousGroup = group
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
      })}
      {hasMore && (
        <ToolbarMenu
          className="ftb-more"
          label="Mehr"
          icon={<MoreHorizontal aria-hidden="true" size={16} strokeWidth={2} />}
          disabled={disabled}
          defaultOpen={defaultMoreOpen}
        >
          {!headingVisible && showPrimary && HEADINGS.map((entry) => row(entry))}
          {overflowPrimary.map((entry) => row(entry))}
          {textSection && (!headingVisible || overflowPrimary.length > 0) && showPrimary ? <hr className="ftb-rule" /> : null}
          {textSection && <span className="ftb-label">Text</span>}
          {showPrimary && TEXT_STYLES.map((entry) => row(entry))}
          {marksToggle && (
            <button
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
          )}
          <div className="ftb-insert">
            <span className="ftb-label">Block einfügen</span>
            <TableGridPicker disabled={disabled} onPick={(rows, columns) => onFormat(`table:${rows}x${columns}`)} />
            {rare.map((entry) => row(entry))}
          </div>
          {!hideLatex && (
            <div className="ftb-section simple-latex-tools" role="group" aria-label="Einfaches LaTeX" title="Zahlen oder Wörter. Die Schaltflächen setzen die Formel.">
              <span className="ftb-heading"><Sigma aria-hidden="true" size={13} /> Formel</span>
              <div className="ftb-latex-inputs">
                <input
                  aria-label="Erstes Stück"
                  disabled={disabled}
                  placeholder="Zahl oder Wort"
                  spellCheck={false}
                  value={firstPiece}
                  onChange={(event) => setFirstPiece(event.target.value)}
                />
                <input
                  aria-label="Zweites Stück"
                  disabled={disabled}
                  placeholder="Zahl oder Wort"
                  spellCheck={false}
                  value={secondPiece}
                  onChange={(event) => setSecondPiece(event.target.value)}
                />
              </div>
              <div className="ftb-latex-buttons">
                {LATEX_BUTTONS.map(({ id, label, glyph }) => (
                  <button
                    aria-label={label}
                    data-menu-close
                    disabled={disabled}
                    key={id}
                    onClick={() => insertLatex(id)}
                    title={label}
                    type="button"
                  >
                    {glyph}
                  </button>
                ))}
              </div>
            </div>
          )}
        </ToolbarMenu>
      )}
      {trailing ? <><i className="ftb-sep" aria-hidden="true" />{trailing}</> : null}
    </div>
  )
})
