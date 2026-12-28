import { createFindBarDom } from './editorFindBar'
import { EMPTY_PDF_FIND_QUERY, type PdfFindQuery } from './pdfFind'

export type PdfFindBarOptions = {
  /** Element the floating bar lives in (inside `.app-shell`, so the theme variables apply). */
  parent: HTMLElement
  /** The note area the bar floats over: its visible top-right corner is where the bar sits. */
  area: HTMLElement
  onQuery: (query: PdfFindQuery) => void
  onStep: (direction: 1 | -1) => void
  onClose: () => void
  onReplace: () => void
  onReplaceAll: () => void
}

export type PdfFindBar = {
  setCount: (text: string) => void
  setInvalid: (invalid: boolean) => void
  /** The replace row only shows while the current match is in a text box (PDF text itself cannot be replaced). */
  setReplaceAvailable: (available: boolean) => void
  setQuery: (query: PdfFindQuery) => void
  focus: (replace?: boolean) => void
  readonly element: HTMLElement
  destroy: () => void
}

/**
 * The find bar of PDF notes: the same markup and CSS as the note editor's (`createFindBarDom`), the same keys
 * (Enter / Shift+Enter step, Ctrl+F selects the field, Ctrl+H the replace field, Esc closes) and the same counter.
 * It is pinned to the visible top-right corner of the note area and never moves the document.
 */
export const createPdfFindBar = (options: PdfFindBarOptions): PdfFindBar => {
  const parts = createFindBarDom(() => commit())
  const { dom, searchField, replaceField, count, caseButton, wordButton, regexpButton, pressed } = parts
  dom.classList.add('is-pdf-find', 'is-readonly')

  const host = document.createElement('div')
  host.className = 'fanotes-find-host'
  host.append(dom)
  options.parent.append(host)

  let last = EMPTY_PDF_FIND_QUERY
  const read = (): PdfFindQuery => ({
    search: searchField.value,
    replace: replaceField.value,
    caseSensitive: pressed(caseButton),
    wholeWord: pressed(wordButton),
    regexp: pressed(regexpButton),
  })
  const commit = () => {
    const next = read()
    if (JSON.stringify(next) === JSON.stringify(last)) return
    last = next
    options.onQuery(next)
  }
  searchField.addEventListener('input', commit)
  replaceField.addEventListener('input', commit)
  parts.prevButton.addEventListener('click', () => options.onStep(-1))
  parts.nextButton.addEventListener('click', () => options.onStep(1))
  parts.closeButton.addEventListener('click', () => options.onClose())
  parts.replaceButton.addEventListener('click', () => options.onReplace())
  parts.replaceAllButton.addEventListener('click', () => options.onReplaceAll())

  const replaceAvailable = () => !dom.classList.contains('is-readonly')
  dom.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey
    if (mod && !event.altKey && !event.shiftKey && (event.key === 'h' || event.key === 'H')) {
      event.preventDefault()
      if (replaceAvailable()) {
        replaceField.focus({ preventScroll: true })
        replaceField.select()
      }
      return
    }
    if (mod && !event.altKey && !event.shiftKey && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault()
      searchField.focus({ preventScroll: true })
      searchField.select()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      options.onClose()
      return
    }
    if (event.key === 'F3' && !mod && !event.altKey) {
      event.preventDefault()
      options.onStep(event.shiftKey ? -1 : 1)
      return
    }
    if (event.key !== 'Enter') return
    // Enter on a focused button (close, toggles, prev/next) activates that button; only the fields step or replace.
    if (event.target !== searchField && event.target !== replaceField) return
    event.preventDefault()
    if (event.target === replaceField) {
      if (replaceAvailable()) options.onReplace()
      return
    }
    options.onStep(event.shiftKey ? -1 : 1)
  })

  // Pin to the visible top-right corner of the note area (screen pixels; the host is fixed, so zoom and rotation of
  // the sheet underneath never move it).
  let pinFrame = 0
  const pin = () => {
    pinFrame = 0
    const rect = options.area.getBoundingClientRect()
    // Only the part of the area that is on screen (a narrow window can clip the area at the right edge).
    const left = Math.max(0, rect.left)
    const top = Math.max(0, rect.top)
    const right = Math.min(window.innerWidth, rect.right)
    const bottom = Math.min(window.innerHeight, rect.bottom)
    host.style.left = `${Math.round(left)}px`
    host.style.top = `${Math.round(top)}px`
    host.style.width = `${Math.max(0, Math.round(right - left))}px`
    host.style.maxHeight = `${Math.max(0, Math.round(bottom - top))}px`
  }
  const schedulePin = () => { if (!pinFrame) pinFrame = requestAnimationFrame(pin) }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePin) : null
  observer?.observe(options.area)
  window.addEventListener('resize', schedulePin, { passive: true })
  // The area can move without changing size (sidebar, split pane).
  const poll = window.setInterval(schedulePin, 500)
  pin()

  return {
    element: dom,
    setCount(text) {
      if (count.dataset.source === text) return
      count.dataset.source = text
      count.textContent = text
    },
    setInvalid(invalid) { searchField.classList.toggle('is-invalid', invalid) },
    setReplaceAvailable(available) { dom.classList.toggle('is-readonly', !available) },
    setQuery(query) {
      last = query
      if (searchField.value !== query.search) searchField.value = query.search
      if (replaceField.value !== query.replace) replaceField.value = query.replace
      parts.setPressed(caseButton, query.caseSensitive)
      parts.setPressed(wordButton, query.wholeWord)
      parts.setPressed(regexpButton, query.regexp)
    },
    focus(replace = false) {
      const field = replace && replaceAvailable() ? replaceField : searchField
      field.focus({ preventScroll: true })
      field.select()
    },
    destroy() {
      if (pinFrame) cancelAnimationFrame(pinFrame)
      window.clearInterval(poll)
      window.removeEventListener('resize', schedulePin)
      observer?.disconnect()
      host.remove()
    },
  }
}
