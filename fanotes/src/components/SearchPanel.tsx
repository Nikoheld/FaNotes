import { FilePenLine, FileText, LoaderCircle, Search, X } from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SearchHit } from '../types'
import { DocSearchStatus, hitLabel, useDocIndexHits } from './DocSearchStatus'
import { uiFormat, uiText } from '../i18n'
import { searchRows } from '../lib/searchGroups'
import './docSearch.css'

/** Rows rendered at first; more are added while the list is scrolled (snippets are only marked up for visible rows). */
const FIRST_ROWS = 16
const MORE_ROWS = 24

/** The text of a hit with the found words marked, without the "# " in front of a heading. */
const markExcerpt = (text: string, ranges: Array<[number, number]> = []) => {
  const parts: ReactNode[] = []
  let at = /^#{1,6} /u.exec(text)?.[0].length ?? 0
  ranges.forEach(([start, end], index) => {
    if (start < at || end > text.length) return
    if (start > at) parts.push(text.slice(at, start))
    parts.push(<mark key={index}>{text.slice(start, end)}</mark>)
    at = end
  })
  parts.push(text.slice(at))
  return parts
}

/** Existing-search hits for documents the index did not already return. */
const props_hits = (hits: SearchHit[], indexHits: SearchHit[]) => {
  if (!indexHits.length) return hits
  const covered = new Set(indexHits.map((hit) => hit.relativePath))
  return hits.filter((hit) => hit.kind === 'drawing' || !covered.has(hit.relativePath))
}

export function SearchPanel({
  query,
  hits: hostHitsInput,
  loading,
  failed = false,
  focus,
  onQueryChange,
  onOpen,
  onClose,
}: {
  query: string
  hits: SearchHit[]
  loading: boolean
  failed?: boolean
  /** A new token puts the cursor into the field; `words` were there at that moment and are selected, so typing replaces them. */
  focus: { token: number; words: string }
  onQueryChange: (value: string) => void
  onOpen: (hit: SearchHit) => void
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const resultRefs = useRef<Array<HTMLButtonElement | null>>([])
  // Document index (PDF pages, scans, worksheets) first; the existing search
  // keeps drawings and anything the index has not read yet.
  const [indexVersion, setIndexVersion] = useState(0)
  const bumpIndex = useCallback(() => setIndexVersion((value) => value + 1), [])
  // The index search is a synchronous scan: let the keystroke paint first, and drop the work when typing continues.
  const deferredQuery = useDeferredValue(query)
  const indexHits = useDocIndexHits(deferredQuery, indexVersion)
  const hits = useMemo(() => [...indexHits, ...props_hits(hostHitsInput, indexHits)], [indexHits, hostHitsInput])
  /** Notes whose further places were asked for. */
  const [openedNotes, setOpenedNotes] = useState<ReadonlySet<string>>(() => new Set())
  const rows = useMemo(() => searchRows(hits, openedNotes), [hits, openedNotes])
  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    // Something typed since is no old text: selected, the next letter would replace it.
    if (focus.words && input.value === focus.words) input.select()
  }, [focus])
  const [rowLimit, setRowLimit] = useState(FIRST_ROWS)
  const pendingFocus = useRef<number | null>(null)
  useEffect(() => { setRowLimit(FIRST_ROWS); setOpenedNotes(new Set()) }, [query])
  useEffect(() => { resultRefs.current.length = rows.length }, [rows.length])
  /** Enter was pressed for this query before its hits were there: the first one opens as soon as they are. */
  const [enterFor, setEnterFor] = useState<string | null>(null)
  const settled = !loading && deferredQuery === query
  const first = rows[0]?.kind === 'hit' ? rows[0].hit : null
  useEffect(() => {
    if (enterFor === null) return
    if (enterFor === query && !settled) return
    setEnterFor(null)
    if (enterFor === query && first) onOpen(first)
  }, [enterFor, first, onOpen, query, settled])
  useEffect(() => {
    if (pendingFocus.current === null) return
    resultRefs.current[pendingFocus.current]?.focus()
    pendingFocus.current = null
  }, [openedNotes, rowLimit])
  const visibleRows = rows.length > rowLimit ? rows.slice(0, rowLimit) : rows
  const focusResult = (index: number) => {
    setEnterFor(null)
    if (!rows.length) return
    const target = (index + rows.length) % rows.length
    if (target >= rowLimit) {
      pendingFocus.current = target
      setRowLimit(target + MORE_ROWS)
      return
    }
    resultRefs.current[target]?.focus()
  }
  const growRows = (list: HTMLElement) => {
    if (rowLimit < rows.length && list.scrollTop + list.clientHeight > list.scrollHeight - 600) setRowLimit((value) => value + MORE_ROWS)
  }
  return (
    <aside className="search-panel" aria-label="Vault-Suche">
      <header><div><span className="eyebrow">Im gesamten Vault</span><h2>Notizen durchsuchen</h2></div><button className="icon-button" type="button" title="Suche schließen (Esc)" aria-label="Suche schließen" onClick={onClose}><X size={17} /></button></header>
      <div className="sidebar-search" role="search"><Search aria-hidden="true" size={15} /><input ref={inputRef} value={query} aria-label="Suchbegriff" placeholder="Text, Dateinamen, Handschrift …" onChange={(event) => onQueryChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'ArrowDown' && hits.length) { event.preventDefault(); focusResult(0) } else if (event.key === 'Enter' && !event.repeat && !event.nativeEvent.isComposing && query.trim().length >= 2) { event.preventDefault(); setEnterFor(query) } }} />{loading && <LoaderCircle className="spin" aria-label="Suche läuft" size={15} />}{query && !loading && <button className="search-clear" type="button" aria-label="Suchbegriff löschen" title="Suche leeren" onClick={() => onQueryChange('')}><X size={13} /></button>}</div>
      <DocSearchStatus onIndexChanged={bumpIndex} />
      <div className="search-summary" aria-live="polite">{failed && !loading ? 'Die Suche ist fehlgeschlagen.' : query.trim().length >= 2 && !loading ? `${hits.length} ${hits.length === 1 ? 'Treffer' : 'Treffer'}` : 'Text und unsichtbare Handschrift'}</div>
      <div className="search-results" onScroll={(event) => growRows(event.currentTarget)}>
        {query.trim().length < 2 && <div className="empty-mini"><Search size={22} /><strong>Finde alles wieder</strong><p>Tippe mindestens zwei Zeichen. Auch noch nicht konvertierte Handschrift wird durchsucht.</p><p>Pfeil nach unten springt zu den Treffern, Esc schließt die Suche.</p></div>}
        {query.trim().length >= 2 && !loading && failed && <div className="empty-mini"><p>Die Suche ist fehlgeschlagen.</p></div>}
        {query.trim().length >= 2 && !loading && !failed && !hits.length && <div className="empty-mini"><strong>Keine Treffer für „<span data-i18n-ignore="">{query}</span>“</strong><p>Prüfe die Schreibweise oder suche nach einem kürzeren Begriff. Frisch geschriebene Handschrift wird im Hintergrund indexiert.</p><button type="button" className="empty-mini-action" onClick={() => { onQueryChange(''); inputRef.current?.focus() }}>Suche leeren</button></div>}
        {visibleRows.map((row, index) => {
          const onArrows = (event: KeyboardEvent) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); focusResult(index + 1) }
            if (event.key === 'ArrowUp') { event.preventDefault(); if (index === 0) inputRef.current?.focus(); else focusResult(index - 1) }
          }
          if (row.kind === 'more') return (
            <button ref={(element) => { resultRefs.current[index] = element }} type="button" className="search-more" key={`more:${row.path}`} title={row.path} onClick={() => { pendingFocus.current = index; setOpenedNotes((current) => new Set(current).add(row.path)) }} onKeyDown={onArrows}>
              <b>+{row.hidden}</b> <span>weitere Stellen in dieser Notiz</span>
            </button>
          )
          const { hit } = row
          return (
          <button ref={(element) => { resultRefs.current[index] = element }} type="button" key={`${hit.kind ?? 'note'}:${hit.relativePath}:${hit.unit ?? ''}:${hit.page ?? ''}:${index}`} onClick={() => onOpen(hit)} onKeyDown={onArrows}>
            <span className="search-result-title">{hit.kind === 'drawing' ? <FilePenLine size={14} /> : <FileText size={14} />}<strong>{hit.title}</strong><b>{hit.matches}</b></span>
            <small>{hit.kind === 'drawing' ? uiText('Handschrift-Seite · unsichtbar transkribiert', 'Handwritten page · invisibly transcribed') : hit.unit ? <><span className="doc-hit-where">{hitLabel(hit)}</span> · {hit.relativePath}</> : hit.relativePath}</small>
            <p>{markExcerpt(hit.excerpt, hit.highlights)}</p>
            {hit.alsoIn ? <small className="doc-hit-also">{hit.alsoIn === 1 ? uiText('Gleicher Text auch in 1 weiteren Datei', 'Same text in 1 other file') : uiFormat('Gleicher Text auch in {p1} weiteren Dateien', 'Same text in {p1} other files', { p1: hit.alsoIn })}</small> : null}
          </button>
          )
        })}
      </div>
      <footer><kbd>↑</kbd><kbd>↓</kbd><span>Ergebnis wählen</span><kbd>Esc</kbd><span>Schließen</span></footer>
    </aside>
  )
}
