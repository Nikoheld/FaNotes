import { LoaderCircle, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { uiSentence, uiWeekdays } from '../i18n'
import { readPageStatsFromNote } from '../lib/famd'
import { cardsFromMarkdown, dueCards, hasStudyCards } from '../lib/flashcards'
import { aggregateStudy, formatStudyDuration, readStudyNotes, type StudyOverview as StudyOverviewModel } from '../lib/studyOverview'
import type { VaultEntry } from '../types'

/** What a note gave, kept while the app runs: only notes that changed since are read again. */
const read = new Map<string, { modifiedAt: string; stats: ReturnType<typeof readPageStatsFromNote>; cards: ReturnType<typeof cardsFromMarkdown> }>()

const markdownNotes = (entries: VaultEntry[]) => {
  const paths: Array<{ path: string; modifiedAt: string }> = []
  const walk = (nodes: VaultEntry[]) => {
    for (const node of nodes) {
      if (node.kind === 'file' && /\.(md|markdown)$/iu.test(node.relativePath)) paths.push({ path: node.relativePath, modifiedAt: String(node.modifiedAt ?? '') })
      if (node.children) walk(node.children)
    }
  }
  walk(entries)
  return paths
}

export function StudyOverview({
  entries,
  onClose,
}: {
  entries: VaultEntry[]
  onClose: () => void
}) {
  const [overview, setOverview] = useState<StudyOverviewModel | null>(null)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number; unread: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const notes = markdownNotes(entries)
      const { unread } = await readStudyNotes(notes, async ({ path, modifiedAt }) => {
        let known = read.get(path)
        if (!known || !modifiedAt || known.modifiedAt !== modifiedAt) {
          const content = await window.fanotes.readFile(path)
          known = { modifiedAt, stats: readPageStatsFromNote(content), cards: hasStudyCards(content) ? cardsFromMarkdown(content) : [] }
          read.set(path, known)
        }
        return { path, stats: known.stats, cards: { due: dueCards(known.cards).length, total: known.cards.length } }
      }, (soFar, done, failed) => {
        if (cancelled) return
        setOverview(aggregateStudy(soFar))
        setProgress({ done, total: notes.length, unread: failed })
      }, () => cancelled)
      if (!cancelled) setProgress({ done: notes.length, total: notes.length, unread })
    }
    void load().catch(() => {
      if (!cancelled) setError('Lernzeit konnte nicht gelesen werden.')
    })
    return () => { cancelled = true }
  }, [entries])

  const weekdays = uiWeekdays()
  const peak = overview ? Math.max(1, ...overview.dwellByWeekday) : 1

  return (
    <section className="study-overview" aria-label="Lernzeit">
      <style>{`
        .study-overview{display:flex;height:100%;min-height:0;flex-direction:column;background:var(--bg)}
        .study-overview__body{flex:1;min-height:0;overflow:auto;padding:8px 0 22px}
        .study-overview__note{margin:0;padding:6px 22px;color:var(--text-muted);font-size:12px}
        .study-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;padding:8px 22px}
        .study-grid article,.study-overview-box{border:1px solid var(--border);border-radius:var(--radius-panel);background:var(--panel);padding:12px 14px}
        .study-grid strong{display:block;font-size:18px}
        .study-grid span,.study-overview-box h3{color:var(--text-muted);font-size:12px}
        .study-overview-box h3{margin:0 0 10px;font-weight:600}
        .study-overview-box p{margin:0;color:var(--text-muted);font-size:12px}
        .study-progress{display:flex;align-items:center;gap:7px;margin:0;padding:4px 22px;color:var(--text-muted);font-size:12px}
        .study-overview-body{display:grid;grid-template-columns:220px minmax(0,1fr);align-items:start;gap:12px;padding:8px 22px 0}
        .study-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;align-items:end;height:120px}
        .study-week i{display:block;border-radius:var(--radius-md) var(--radius-md) var(--radius-xs) var(--radius-xs);background:var(--accent)}
        .study-week b{display:block;margin-top:4px;color:var(--text-muted);font-size:11px;text-align:center}
        .study-subjects{display:grid;gap:8px}
        .study-subjects div{display:grid;grid-template-columns:minmax(0,1.2fr) repeat(3,minmax(0,1fr));gap:8px;font-size:13px}
        @media(max-width:800px){.study-overview-body{grid-template-columns:1fr}.study-subjects div{grid-template-columns:1fr 1fr}}
      `}</style>
      <header className="page-head">
        <h1>Lernzeit</h1>
        <span className="page-head__spacer" />
        <button type="button" className="icon-button" title="Schließen" aria-label="Lernzeit schließen" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="study-overview__body">
      <p className="study-overview__note">Aus den stillen Seitenstatistiken auf diesem Gerät. Nichts wird gesendet.</p>
      {error && <p className="study-overview__note" role="alert">{error}</p>}
      {!error && (!progress || progress.done < progress.total) && <p className="study-progress" role="status"><LoaderCircle className="spin" size={14} aria-hidden="true" /> <span>Notizen werden gelesen …</span>{progress && <span>{progress.done} / {progress.total}</span>}</p>}
      {progress && progress.done === progress.total && progress.unread > 0 && <p className="study-progress"><span>Nicht lesbare Notizen (fehlen in den Zahlen):</span> <b>{progress.unread}</b></p>}
      {overview && <>
        <div className="study-grid">
          <article><span>Auf Seiten</span><strong>{formatStudyDuration(overview.dwellMs)}</strong></article>
          <article><span>Tippen</span><strong>{formatStudyDuration(overview.typingMs)}</strong></article>
          <article><span>Handschrift</span><strong>{formatStudyDuration(overview.inkMs)}</strong></article>
          <article><span>Tinte</span><strong>{Math.round(overview.inkMm)} mm</strong></article>
          {overview.cardsTotal > 0 && <article><span>Karten fällig</span><strong>{overview.cardsDue} / {overview.cardsTotal}</strong></article>}
        </div>
        <div className="study-overview-body">
          <section className="study-overview-box">
            <h3>Wochentage</h3>
            <div className="study-week">
              {[1, 2, 3, 4, 5, 6, 0].map((index) => (
                <div key={index}>
                  <i style={{ height: `${Math.max(4, Math.round((overview.dwellByWeekday[index] / peak) * 96))}px` }} />
                  <b style={index === new Date().getDay() ? { color: 'var(--text)', fontWeight: 700 } : undefined}>{weekdays[index]}</b>
                </div>
              ))}
            </div>
          </section>
          <section className="study-overview-box">
            <h3>Fächer</h3>
            <div className="study-subjects">
              {overview.subjects.length === 0 && <p>Noch keine Seitenstatistik. Öffne eine Notiz in einem Fach, dann erscheint hier die Lernzeit.</p>}
              {overview.subjects.map((row) => (
                <div key={row.subject}>
                  <b data-i18n-ignore="">{row.subject === 'Eingang' ? uiSentence('Eingang', 'Inbox') : row.subject}</b>
                  <span>{formatStudyDuration(row.dwellMs)}</span>
                  <span>{formatStudyDuration(row.typingMs)} Tippen</span>
                  <span>{formatStudyDuration(row.inkMs)} Stift</span>
                  {row.cardsTotal > 0 && <span>{`${row.cardsDue} / ${row.cardsTotal} Karten fällig`}</span>}
                </div>
              ))}
            </div>
          </section>
        </div>
      </>}
      </div>
    </section>
  )
}
