import { memo, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import type { Element as HastElement, ElementContent } from 'hast'
import { Check } from 'lucide-react'
import { translateUiText } from '../i18n'
import {
  noteTextVaultLink,
  openableNoteTextLink,
  remarkNoteTextBlankLines,
  remarkNoteTextDialect,
  remarkNoteTextScripts,
  remarkNoteTextSoftBreaks,
  remarkNoteTextWikiLinks,
} from '../lib/noteTextMarkdown'
import { NoteTextPicture } from './NoteTextPicture'
import { foldedLineRanges, recallHeadingFolds } from '../lib/headingFolds'
import { vaultImageLine } from '../lib/vaultImages'
import { rehypeNoteTextSource } from '../lib/noteTextCaret'
import { blankNoteTextDetails, findNoteTextDetails, remarkNoteTextDetails, remarkNoteTextFolds } from '../lib/noteTextDetails'

type NoteTextFieldMarkdownProps = {
  text: string
  /** Flip the task on a 1-based source line. */
  onToggleTask: (line: number) => void
  onOpenLink: (href: string) => void
  /** The open note: local pictures are read next to it. Without it they stay their alt text. */
  notePath?: string
  /** The box's folded headings, as folded in its editor. */
  foldKey?: string
  /** The box is open: its editor covers this view. Drawn again when it closes (headings may have been folded there). */
  editing?: boolean
  /** The host opens links to notes and PDF pages (`[[…]]`, relative links) too. */
  vaultLinks?: boolean
}

const REHYPE_PLUGINS = [rehypeNoteTextSource, rehypeKatex]
const REMARK_PLUGINS = [remarkGfm, remarkMath, remarkNoteTextDialect, remarkNoteTextScripts, remarkNoteTextSoftBreaks, remarkNoteTextBlankLines]
const VAULT_LINK_REMARK_PLUGINS = [remarkGfm, remarkMath, remarkNoteTextDialect, remarkNoteTextWikiLinks, remarkNoteTextScripts, remarkNoteTextSoftBreaks, remarkNoteTextBlankLines]

const isElement = (node: ElementContent | undefined): node is HastElement => node?.type === 'element'

/** The GFM checkbox sits in the item itself (tight list) or in its first paragraph (loose list). */
const taskCheckbox = (item: HastElement | undefined): HastElement | null => {
  if (!item) return null
  for (const child of item.children) {
    if (!isElement(child)) continue
    if (child.tagName === 'input') return child
    if (child.tagName === 'p') {
      const nested = child.children.find((grand) => isElement(grand) && grand.tagName === 'input')
      return isElement(nested) ? nested : null
    }
    return null
  }
  return null
}

const readableTarget = (target: string) => {
  try {
    return /^(?:https?|mailto):/iu.test(target) ? target : decodeURIComponent(target)
  } catch {
    return target
  }
}

const keepFromSheet = (event: ReactPointerEvent<HTMLElement>) => {
  event.stopPropagation()
}

function NoteTextFieldMarkdownView({ text, onToggleTask, onOpenLink, notePath, foldKey, vaultLinks = false }: NoteTextFieldMarkdownProps) {
  const folds = findNoteTextDetails(text)
  const folded = foldKey && text.includes('#') ? foldedLineRanges(text, recallHeadingFolds(foldKey)) : []
  const plugins = vaultLinks ? VAULT_LINK_REMARK_PLUGINS : REMARK_PLUGINS
  const components: Components = {
    // A collapsible block of the note: the header folds it, a click on its text opens the box for typing.
    details: ({ node }) => {
      const block = folds[Number(node?.properties?.['data-md-details'] ?? node?.properties?.dataMdDetails)]
      if (!block) return null
      return (
        <details className="note-text-md-details" open={block.open} data-md-block={block.from}>
          <summary onClick={(event) => event.stopPropagation()}>{block.summary}</summary>
          <NoteTextFieldMarkdown text={block.body} onToggleTask={(line) => onToggleTask(line + block.bodyLine - 1)} onOpenLink={onOpenLink} notePath={notePath} vaultLinks={vaultLinks} />
        </details>
      )
    },
    a: ({ href, children }) => {
      const target = openableNoteTextLink(href) ?? (vaultLinks ? noteTextVaultLink(href) : null)
      return (
        <a
          href={target ?? undefined}
          data-i18n-ignore-attrs="title"
      title={target ? readableTarget(target) : undefined}
          rel="noreferrer noopener"
          onPointerDown={keepFromSheet}
          onMouseDown={(event) => { if (target) event.preventDefault() }}
          onClick={(event: ReactMouseEvent<HTMLAnchorElement>) => {
            event.preventDefault()
            // An inert link behaves like the rest of the text: it opens the editor.
            if (!target) return
            event.stopPropagation()
            onOpenLink(target)
          }}
        >
          {children}
        </a>
      )
    },
    // Task checkboxes are drawn by the list item, so they can be toggled.
    input: () => null,
    li: ({ node, className, children }) => {
      const box = taskCheckbox(node)
      const line = node?.position?.start.line
      if (!box || !line) return <li className={className}>{children}</li>
      const checked = Boolean(box.properties?.checked)
      return (
        <li className={checked ? 'note-text-md-task is-done' : 'note-text-md-task'}>
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            // The rendered text is user content and skipped by the DOM translator.
            aria-label={translateUiText(checked ? 'Als offen markieren' : 'Als erledigt markieren')}
            className="note-text-md-check"
            onPointerDown={(event) => {
              event.stopPropagation()
              // Ticking a task must not open the box for typing.
              event.preventDefault()
            }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              onToggleTask(line)
            }}
          >
            {checked && <Check aria-hidden="true" strokeWidth={3} />}
          </button>
          {children}
        </li>
      )
    },
    // The same frame as the table of a note (the editor's table widget), so a table does not change when the box opens.
    table: ({ children }) => (
      <div className="cm-table-shell">
        <div className="cm-table-body">
          <div className="cm-table-scroll"><table className="cm-table">{children}</table></div>
          <div className="cm-table-add cm-table-add-column" aria-hidden="true" />
        </div>
        <div className="cm-table-add cm-table-add-row" aria-hidden="true" />
      </div>
    ),
    // A code block shows its fence lines like the editor does (muted), and its lines as plain text.
    pre: ({ node, children }) => {
      const code = node?.children.find((child): child is HastElement => isElement(child) && child.tagName === 'code')
      const classes = code?.properties?.className
      const language = Array.isArray(classes) ? String(classes.find((name) => String(name).startsWith('language-')) ?? '').slice(9) : ''
      return (
        <div className="note-text-md-code">
          <div className="note-text-md-fence" aria-hidden="true">{`\`\`\`${language}`}</div>
          <pre>{children}</pre>
          <div className="note-text-md-fence" aria-hidden="true">{'```'}</div>
        </div>
      )
    },
    // A line that is one local picture shows it, like the editor. A picture from the web is never loaded (it would also blank the canvas export).
    img: ({ node, alt, src }) => (notePath !== undefined && typeof src === 'string' && vaultImageLine(text.split('\n')[(node?.position?.start.line ?? 0) - 1] ?? '')) ? (
      <NoteTextPicture source={src} alt={alt ?? ''} notePath={notePath} from={node?.position?.start.offset} />
    ) : (
      <span className="note-text-md-image" data-md-from={node?.position?.start.offset} data-md-to={node?.position?.end.offset}>{alt || ''}</span>
    ),
  }
  return (
    <ReactMarkdown remarkPlugins={folds.length || folded.length ? [...plugins.slice(0, -1), remarkNoteTextDetails(folds), ...plugins.slice(-1), remarkNoteTextFolds(folded)] : plugins} rehypePlugins={REHYPE_PLUGINS} components={components} skipHtml>
      {blankNoteTextDetails(text, folds)}
    </ReactMarkdown>
  )
}

/** Re-parses only when the text changes; callers pass callbacks that read current state. */
export const NoteTextFieldMarkdown = memo(NoteTextFieldMarkdownView, (before, after) => before.text === after.text && before.vaultLinks === after.vaultLinks && before.notePath === after.notePath && before.foldKey === after.foldKey && before.editing === after.editing)
