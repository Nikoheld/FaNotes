// The DOM-free part of the note export's HTML: the Markdown parse and the body render. `htmlWorker.ts` runs it off the
// window's thread, so it must not import anything that touches the DOM (or the app's larger modules) at load time.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { markdownSanitizeSchema } from '../markdownSanitizeSchema'
import { parseSheetAlt } from './sheetAlt'
import { collectImageSources, leadingTitleHeading, parseNoteMarkdown, remarkDisplayMathLines } from './ast'

// Footnote links point inside the page; the sanitizer prefixes every id with "user-content-", so the target does too.
const safeHref = (value: string) => /^(?:https?:|mailto:)/iu.test(value.trim()) ? value.trim() : /^#[\w-]+$/u.test(value.trim()) ? `#user-content-${value.trim().slice(1)}` : ''

/** What the body render needs to know first: the cleaned Markdown, its picture sources, whether it starts with the title. */
export type NoteHtmlScan = { markdown: string; sources: string[]; startsWithTitle: boolean }

/** Parses already cleaned Markdown (`prepareNoteMarkdown`): its pictures and whether it starts with "# <title>". */
export function scanPreparedNote(markdown: string, title: string): NoteHtmlScan {
  const tree = parseNoteMarkdown(markdown)
  return { markdown, sources: collectImageSources(tree), startsWithTitle: Boolean(leadingTitleHeading(tree, title.trim() || 'FaNotes')) }
}

/** Renders the Markdown body (no document shell). Pictures are replaced by their data URLs. */
export function renderMarkdownBody(markdown: string, images: Map<string, string>, language: 'de' | 'en' = 'de'): string {
  const components = {
    // A folded section prints open: the page shows everything the note holds.
    details: ({ children }: { children?: ReactNode }): ReactNode => createElement('details', { open: true }, children),
    img: ({ src, alt }: { src?: string; alt?: string }): ReactNode => {
      const url = src ? images.get(src) : undefined
      const sheet = parseSheetAlt(alt)
      return url
        ? createElement('img', sheet
          ? { src: url, alt: '', style: { width: `${sheet.width * 100}%`, marginLeft: `${sheet.x * 100}%` } }
          : { src: url, alt: alt ?? '' })
        : createElement('span', { className: 'missing-image' }, alt ? `[${alt}]` : '[Bild]')
    },
    a: ({ href, children }: { href?: string; children?: ReactNode }): ReactNode => {
      const target = href ? safeHref(href) : ''
      return target ? createElement('a', { href: target }, children) : createElement('span', null, children)
    },
    pre: ({ children, node }: { children?: ReactNode; node?: { children?: Array<{ children?: Array<{ value?: string }> }> } }): ReactNode => {
      const text = node?.children?.[0]?.children?.map((child) => child.value ?? '').join('') ?? ''
      return createElement('pre', { className: text.split('\n').length > 38 ? 'long' : undefined }, children)
    },
    table: ({ children, node }: { children?: ReactNode; node?: { children?: unknown[] } }): ReactNode => {
      const rows = JSON.stringify(node ?? {}).split('"tagName":"tr"').length - 1
      return createElement('table', { className: rows > 22 ? 'long' : undefined }, children)
    },
  }
  return renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: [remarkGfm, remarkMath, remarkDisplayMathLines],
    remarkRehypeOptions: language === 'en'
      ? { footnoteLabel: 'Footnotes', footnoteBackLabel: 'Back to the text' }
      : { footnoteLabel: 'Fußnoten', footnoteBackLabel: 'Zurück zum Text' },
    rehypePlugins: [
      rehypeRaw,
      [rehypeSanitize, markdownSanitizeSchema],
      [rehypeKatex, { output: 'html', strict: false, trust: false, maxExpand: 1000, maxSize: 50, throwOnError: false }],
    ],
    // Local image paths stay as written: they are looked up in the resolved map above.
    urlTransform: (value: string) => value,
    components,
  } as never, markdown))
}
