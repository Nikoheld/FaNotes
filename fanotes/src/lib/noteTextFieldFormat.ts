import { translateUiText } from '../i18n'
import { caretAfterLineFormat, formatLines, type LineFormat } from './lineFormat'
import { newTableText } from './markdownTable'
import { fenceIsOpen } from './noteEveryday'
import type { MarkdownFormatAction } from '../components/MarkdownEditor'

/** Result of a formatting action on a plain text box: the new text and the selection to restore. */
export type TextFieldEdit = { text: string; start: number; end: number }

const wrap = (text: string, start: number, end: number, before: string, after: string, placeholder: string): TextFieldEdit => {
  const selected = text.slice(start, end) || placeholder
  const next = `${text.slice(0, start)}${before}${selected}${after}${text.slice(end)}`
  return { text: next, start: start + before.length, end: start + before.length + selected.length }
}

/** A block button on the lines of the selection, as in the note editor: the caret stays at its letter. */
const lines = (text: string, start: number, end: number, action: LineFormat): TextFieldEdit => {
  const from = start > 0 ? text.lastIndexOf('\n', start - 1) + 1 : 0
  // A selection that ends at the start of a line does not touch that line.
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end
  const lineEnd = text.indexOf('\n', last)
  const to = lineEnd === -1 ? text.length : lineEnd
  const old = text.slice(from, to).split('\n')
  const next = formatLines(old, action, fenceIsOpen(text.slice(0, from).split('\n')))
  const place = (position: number) => {
    let before = from
    let after = from
    for (let index = 0; index < old.length; index += 1) {
      if (position <= before + old[index].length) return after + caretAfterLineFormat(old[index], next[index], position - before)
      before += old[index].length + 1
      after += next[index].length + 1
    }
    return position + after - before
  }
  return { text: `${text.slice(0, from)}${next.join('\n')}${text.slice(to)}`, start: place(start), end: place(end) }
}

const template = (text: string, start: number, end: number, tpl: string, placeholder: string): TextFieldEdit => {
  const selected = text.slice(start, end) || placeholder
  const at = tpl.indexOf('{{selection}}')
  const insert = tpl.replace('{{selection}}', () => selected)
  return { text: `${text.slice(0, start)}${insert}${text.slice(end)}`, start: start + at, end: start + at + selected.length }
}

/** Applies a markdown toolbar action to the text of a placed text box (same actions as the note editor). */
export function formatTextFieldText(text: string, start: number, end: number, action: MarkdownFormatAction): TextFieldEdit {
  const sized = /^table:(\d+)x(\d+)$/u.exec(action)
  if (sized) return template(text, start, end, `\n${newTableText(Number(sized[1]), Number(sized[2]), '{{selection}}')}\n`, translateUiText('Eintrag'))
  switch (action) {
    case 'heading1':
    case 'heading2':
    case 'heading3':
    case 'heading4':
    case 'heading5':
    case 'heading6':
    case 'quote':
    case 'bulletList':
    case 'numberedList':
    case 'checklist': return lines(text, start, end, action)
    case 'bold': return wrap(text, start, end, '**', '**', translateUiText('fetter Text'))
    case 'italic': return wrap(text, start, end, '*', '*', translateUiText('kursiver Text'))
    case 'strike': return wrap(text, start, end, '~~', '~~', translateUiText('durchgestrichener Text'))
    case 'underline': return wrap(text, start, end, '<u>', '</u>', translateUiText('unterstrichen'))
    case 'highlight': return wrap(text, start, end, '<mark>', '</mark>', translateUiText('hervorgehoben'))
    case 'subscript': return wrap(text, start, end, '<sub>', '</sub>', translateUiText('tiefgestellt'))
    case 'superscript': return wrap(text, start, end, '<sup>', '</sup>', translateUiText('hochgestellt'))
    case 'inlineCode':
      return text.slice(start, end).includes('\n')
        ? template(text, start, end, '\n```\n{{selection}}\n```\n', 'Code')
        : wrap(text, start, end, '`', '`', 'Code')
    case 'link': {
      const label = text.slice(start, end) || translateUiText('Linktext')
      const insert = `[${label}](https://)`
      const urlStart = start + label.length + 3
      return { text: `${text.slice(0, start)}${insert}${text.slice(end)}`, start: urlStart, end: urlStart + 8 }
    }
    case 'codeBlock': return template(text, start, end, '\n```\n{{selection}}\n```\n', 'Code')
    case 'table': return template(text, start, end, `\n${newTableText(3, 3, '{{selection}}')}\n`, translateUiText('Eintrag'))
    case 'mathBlock': return template(text, start, end, '\n$$\n{{selection}}\n$$\n', 'f(x) = x^2')
    case 'details': return template(text, start, end, `\n<details>\n<summary>${translateUiText('Titel')}</summary>\n\n{{selection}}\n\n</details>\n`, translateUiText('Einklappbarer Inhalt'))
    case 'horizontalRule': return template(text, start, end, '\n\n---\n\n{{selection}}', '')
    default: return { text, start, end }
  }
}
