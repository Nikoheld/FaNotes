import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, setSearchQuery } from '@codemirror/search'
import type { EditorState } from '@codemirror/state'
import { runScopeHandlers, type EditorView, type Panel, type ViewUpdate } from '@codemirror/view'

const MATCH_LIMIT = 999

/** Plain mode is literal: \theta or \text must not be unquoted into a tab or a backslash.
 * Regex mode keeps its escapes, and the PDF find (pdfFind.ts) uses the same split. */
export const buildFindQuery = (fields: { search: string; replace: string; caseSensitive: boolean; wholeWord: boolean; regexp: boolean }): SearchQuery => (
  new SearchQuery({ ...fields, literal: !fields.regexp })
)

/** Label for the find bar: the current hit, the hit count, or an invalid pattern. */
export const findMatchStatus = (state: EditorState, query: SearchQuery): string => {
  if (!query.search) return ''
  if (!query.valid) return 'Ungültiger Ausdruck'
  const selected = state.selection.main
  const cursor = query.getCursor(state)
  let count = 0
  let index = 0
  for (;;) {
    const step = cursor.next()
    if (step.done) break
    count += 1
    const match = step.value
    if (!index && match.from === selected.from && match.to === selected.to) index = count
    if (count === MATCH_LIMIT && !cursor.next().done) return `${MATCH_LIMIT}+`
  }
  if (!count) return 'Keine Treffer'
  if (index) return `${index} von ${count}`
  return count === 1 ? '1 Treffer' : `${count} Treffer`
}

/**
 * Ctrl+H: opens the find bar (prefilled from the selection) and puts the cursor in the replace field, or in the search field
 * while there is nothing to search for yet.
 */
export const openFindAndReplace = (view: EditorView): boolean => {
  openSearchPanel(view)
  const replace = view.dom.querySelector<HTMLInputElement>('.fanotes-find input[name="replace"]')
  if (replace && !view.state.readOnly && getSearchQuery(view.state).search) replace.focus({ preventScroll: true })
  return true
}

const svg = (paths: string[]) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  element.setAttribute('viewBox', '0 0 24 24')
  element.setAttribute('width', '14')
  element.setAttribute('height', '14')
  element.setAttribute('fill', 'none')
  element.setAttribute('stroke', 'currentColor')
  element.setAttribute('stroke-width', '2')
  element.setAttribute('stroke-linecap', 'round')
  element.setAttribute('stroke-linejoin', 'round')
  element.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    element.append(path)
  }
  return element
}

export type FindBarDom = {
  dom: HTMLDivElement
  searchField: HTMLInputElement
  replaceField: HTMLInputElement
  count: HTMLElement
  replaceRow: HTMLElement
  caseButton: HTMLButtonElement
  wordButton: HTMLButtonElement
  regexpButton: HTMLButtonElement
  prevButton: HTMLButtonElement
  nextButton: HTMLButtonElement
  closeButton: HTMLButtonElement
  replaceButton: HTMLButtonElement
  replaceAllButton: HTMLButtonElement
  pressed: (button: HTMLButtonElement) => boolean
  setPressed: (button: HTMLButtonElement, on: boolean) => void
}

/**
 * The markup of the find bar, shared by the note editor (CodeMirror panel) and PDF notes, so both look the same:
 * field, count, previous, next, case / word / regex toggles, close, and a second row for replace. The caller wires
 * the behaviour; `onToggle` runs after a toggle button flips.
 */
export const createFindBarDom = (onToggle: () => void): FindBarDom => {
  const searchField = document.createElement('input')
  searchField.type = 'text'
  searchField.name = 'search'
  searchField.placeholder = 'Suchen'
  searchField.setAttribute('aria-label', 'Suchbegriff')
  searchField.setAttribute('main-field', 'true')
  searchField.autocomplete = 'off'
  searchField.spellcheck = false
  searchField.setAttribute('form', '')

  const replaceField = document.createElement('input')
  replaceField.type = 'text'
  replaceField.name = 'replace'
  replaceField.placeholder = 'Ersetzen'
  replaceField.setAttribute('aria-label', 'Ersatztext')
  replaceField.autocomplete = 'off'
  replaceField.spellcheck = false
  replaceField.setAttribute('form', '')

  const count = document.createElement('small')
  count.className = 'fanotes-find__count'

  const pressed = (button: HTMLButtonElement) => button.getAttribute('aria-pressed') === 'true'
  const setPressed = (button: HTMLButtonElement, on: boolean) => {
    button.setAttribute('aria-pressed', on ? 'true' : 'false')
    button.classList.toggle('is-active', on)
  }
  const toggle = (button: HTMLButtonElement) => {
    setPressed(button, !pressed(button))
    onToggle()
  }

  const iconButton = (name: string, label: string, graphic: SVGSVGElement | string, onClick?: () => void) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.name = name
    button.className = 'fanotes-find__icon'
    button.setAttribute('aria-label', label)
    button.title = label
    if (typeof graphic === 'string') button.textContent = graphic
    else button.append(graphic)
    button.addEventListener('mousedown', (event) => event.preventDefault())
    if (onClick) button.addEventListener('click', onClick)
    return button
  }

  const caseButton = iconButton('case', 'Gross- und Kleinschreibung', 'Aa', () => toggle(caseButton))
  const wordButton = iconButton('word', 'Ganzes Wort', 'ab', () => toggle(wordButton))
  const regexpButton = iconButton('re', 'Regulärer Ausdruck', '.*', () => toggle(regexpButton))
  for (const button of [caseButton, wordButton, regexpButton]) button.setAttribute('aria-pressed', 'false')
  const prevButton = iconButton('prev', 'Vorheriger Treffer', svg(['M15 18l-6-6 6-6']))
  const nextButton = iconButton('next', 'Nächster Treffer', svg(['M9 18l6-6-6-6']))
  const closeButton = iconButton('close', 'Suche schließen', svg(['M18 6L6 18', 'M6 6l12 12']))

  const textButton = (name: string, label: string) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.name = name
    button.className = 'fanotes-find__action'
    button.textContent = label
    button.addEventListener('mousedown', (event) => event.preventDefault())
    return button
  }
  const replaceButton = textButton('replace', 'Ersetzen')
  const replaceAllButton = textButton('replaceAll', 'Alle ersetzen')

  const dom = document.createElement('div')
  dom.className = 'fanotes-find'
  dom.setAttribute('role', 'search')
  dom.setAttribute('aria-label', 'Suchen und ersetzen')

  const searchRow = document.createElement('div')
  searchRow.className = 'fanotes-find__row'
  const searchLabel = document.createElement('label')
  searchLabel.className = 'fanotes-find__field'
  searchLabel.append(
    svg(['M21 21l-4.3-4.3', 'M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16z']),
    searchField,
  )
  searchRow.append(searchLabel, count, prevButton, nextButton, caseButton, wordButton, regexpButton, closeButton)

  const replaceRow = document.createElement('div')
  replaceRow.className = 'fanotes-find__row fanotes-find__replace'
  const replaceLabel = document.createElement('label')
  replaceLabel.className = 'fanotes-find__field'
  replaceLabel.append(replaceField)
  replaceRow.append(replaceLabel, replaceButton, replaceAllButton)
  dom.append(searchRow, replaceRow)

  return {
    dom, searchField, replaceField, count, replaceRow, caseButton, wordButton, regexpButton,
    prevButton, nextButton, closeButton, replaceButton, replaceAllButton, pressed, setPressed,
  }
}

/**
 * Find and replace bar for the note editor. It follows the PDF search row
 * (field, count, previous, next, close) and adds replace on a second row.
 * The bar is positioned by CSS so it does not push the paper sheet down.
 */
export const createEditorFindPanel = (view: EditorView): Panel => {
  let query = getSearchQuery(view.state)
  let statusFrame = 0

  const parts = createFindBarDom(() => commit())
  const { dom, searchField, replaceField, count, caseButton, wordButton, regexpButton, pressed } = parts
  parts.prevButton.addEventListener('click', () => { findPrevious(view) })
  parts.nextButton.addEventListener('click', () => { findNext(view) })
  parts.closeButton.addEventListener('click', () => { closeSearchPanel(view) })
  parts.replaceButton.addEventListener('click', () => { if (!view.state.readOnly) replaceNext(view) })
  parts.replaceAllButton.addEventListener('click', () => { if (!view.state.readOnly) replaceAll(view) })

  const paintStatus = () => {
    const text = findMatchStatus(view.state, query)
    if (count.dataset.source === text) return
    count.dataset.source = text
    count.textContent = text
  }

  const scheduleStatus = () => {
    if (statusFrame) return
    statusFrame = requestAnimationFrame(() => {
      statusFrame = 0
      paintStatus()
    })
  }

  const applyQuery = (next: SearchQuery) => {
    query = next
    if (searchField.value !== next.search) searchField.value = next.search
    if (replaceField.value !== next.replace) replaceField.value = next.replace
    const flags: Array<[HTMLButtonElement, boolean]> = [
      [caseButton, next.caseSensitive],
      [wordButton, next.wholeWord],
      [regexpButton, next.regexp],
    ]
    for (const [button, on] of flags) {
      button.setAttribute('aria-pressed', on ? 'true' : 'false')
      button.classList.toggle('is-active', on)
    }
    searchField.classList.toggle('is-invalid', Boolean(next.search) && !next.valid)
  }

  const commit = () => {
    const next = buildFindQuery({
      search: searchField.value,
      replace: replaceField.value,
      caseSensitive: pressed(caseButton),
      wholeWord: pressed(wordButton),
      regexp: pressed(regexpButton),
    })
    searchField.classList.toggle('is-invalid', Boolean(next.search) && !next.valid)
    if (!next.eq(query)) {
      query = next
      view.dispatch({ effects: setSearchQuery.of(next) })
    }
    scheduleStatus()
  }

  searchField.addEventListener('input', commit)
  replaceField.addEventListener('input', commit)
  dom.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey
    if (mod && !event.altKey && !event.shiftKey && (event.key === 'h' || event.key === 'H') && !view.state.readOnly) {
      event.preventDefault()
      replaceField.focus({ preventScroll: true })
      replaceField.select()
      return
    }
    if (mod && !event.altKey && !event.shiftKey && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault()
      searchField.focus({ preventScroll: true })
      searchField.select()
      return
    }
    // Enter on a focused button (close, toggles, prev/next, replace) activates that button natively.
    if (event.key === 'Enter' && event.target !== searchField && event.target !== replaceField) return
    if (runScopeHandlers(view, event, 'search-panel')) {
      event.preventDefault()
      return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (event.target === replaceField) {
      if (!view.state.readOnly) replaceNext(view)
      return
    }
    if (event.shiftKey) findPrevious(view)
    else findNext(view)
  })

  // The bar is absolutely positioned inside the editor, but follows the visible part of the note: the scroll
  // container moves under it, so its offset is recomputed from the container's rectangle. It never adds height.
  let pinFrame = 0
  let scrollHost: HTMLElement | null = null
  // The target the scroll listener was actually attached to (pin() may fill scrollHost later).
  let scrollTarget: HTMLElement | Window | null = null
  const scrollParent = (): HTMLElement | null => {
    for (let node: HTMLElement | null = view.dom.parentElement; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1) return node
    }
    return null
  }
  const pin = () => {
    pinFrame = 0
    const host = dom.parentElement
    // In a text box lib/boxTableToolbar.ts places the bar.
    if (!host || view.dom.closest('.note-text-field-editor')) return
    const area = (scrollHost ??= scrollParent())
    const editor = view.dom.getBoundingClientRect()
    const visibleTop = area ? area.getBoundingClientRect().top : 0
    const visibleBottom = area ? area.getBoundingClientRect().bottom : window.innerHeight
    // A zoomed or rotated sheet is scaled by a transform: convert screen pixels back to layout pixels.
    const scale = view.dom.offsetHeight ? editor.height / view.dom.offsetHeight || 1 : 1
    const offset = (visibleTop - editor.top) / scale + 10
    const limit = (Math.min(editor.bottom, visibleBottom) - editor.top) / scale - dom.offsetHeight - 10
    host.style.top = `${Math.round(Math.min(offset, Math.max(limit, 10)))}px`
  }
  const schedulePin = () => { if (!pinFrame) pinFrame = requestAnimationFrame(pin) }
  const onScroll = () => schedulePin()

  applyQuery(query)
  dom.classList.toggle('is-readonly', view.state.readOnly)

  return {
    dom,
    top: true,
    mount() {
      searchField.select()
      paintStatus()
      scrollHost = scrollParent()
      scrollTarget = scrollHost ?? window
      scrollTarget.addEventListener('scroll', onScroll, { passive: true })
      window.addEventListener('resize', onScroll, { passive: true })
      pin()
    },
    update(update: ViewUpdate) {
      dom.classList.toggle('is-readonly', update.view.state.readOnly)
      for (const transaction of update.transactions) {
        for (const effect of transaction.effects) {
          if (effect.is(setSearchQuery) && !effect.value.eq(query)) applyQuery(effect.value)
        }
      }
      if (update.docChanged || update.selectionSet) scheduleStatus()
      if (update.geometryChanged || update.heightChanged) schedulePin()
    },
    destroy() {
      if (statusFrame) cancelAnimationFrame(statusFrame)
      if (pinFrame) cancelAnimationFrame(pinFrame)
      scrollTarget?.removeEventListener('scroll', onScroll)
      scrollTarget = null
      window.removeEventListener('resize', onScroll)
    },
  }
}
