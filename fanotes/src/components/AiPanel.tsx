import { useModalFocus } from '../lib/useModalFocus'
import {
  BookOpenCheck,
  Bot,
  Check,
  CircleAlert,
  Cloud,
  Cpu,
  FileCheck2,
  Highlighter,
  KeyRound,
  Link2,
  Lightbulb,
  ListTree,
  LoaderCircle,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  SpellCheck2,
  Terminal,
  WandSparkles,
  X,
  Zap,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AiConnection, AiModel, AiProviderId, AiTransformResult, AppSettings, LmStudioAction } from '../types'
import { getUiLanguage, getUiLocale } from '../i18n'
import { buildPdfImportantPrompt, parsePdfImportantMarks, type PdfImportantMark, type PdfPageText } from '../lib/pdfImportantMarks'
import { readPdfPageTexts } from '../lib/pdfPageText'
import { MarkdownPreview } from './MarkdownPreview'
import { AiProviderSettings, useAiProvider } from './AiProviderSettings'

type ActiveNote = { title: string; relativePath: string; markdown: string }
type ActionDefinition = { id: LmStudioAction; title: string; description: string; icon: ReactNode; additive?: boolean }


const ACTIONS: ActionDefinition[] = [
  { id: 'markImportant', title: 'Wichtiges markieren', description: 'Markiert wichtige Textstellen mit dem normalen Textmarker. Der Text bleibt unverändert.', icon: <Highlighter size={17} /> },
  { id: 'instruction', title: 'Freien Auftrag ausführen', description: 'Deine eigene Anweisung für diese Notiz ausführen.', icon: <WandSparkles size={17} /> },
  { id: 'spelling', title: 'Rechtschreibung korrigieren', description: 'Grammatik, Zeichensetzung und Tippfehler verbessern.', icon: <SpellCheck2 size={17} /> },
  { id: 'links', title: 'Notizen intelligent verlinken', description: 'Passende Seiten mit Wikilinks verbinden.', icon: <Link2 size={17} /> },
  { id: 'facts', title: 'Fakten prüfen & korrigieren', description: 'Sichere Fehler korrigieren und Unsicherheit markieren.', icon: <ShieldCheck size={17} /> },
  { id: 'style', title: 'Stil und Klarheit verbessern', description: 'Präziser formulieren und den persönlichen Ton erhalten.', icon: <FileCheck2 size={17} /> },
  { id: 'structure', title: 'Markdown strukturieren', description: 'Überschriften, Absätze und Listen sinnvoll ordnen.', icon: <ListTree size={17} /> },
  { id: 'expand', title: 'Wissen sinnvoll ergänzen', description: 'Passende Erklärungen und Beispiele ergänzen.', icon: <Lightbulb size={17} />, additive: true },
  { id: 'summary', title: 'Zusammenfassung ergänzen', description: 'Eine kompakte AI-Zusammenfassung anhängen.', icon: <BookOpenCheck size={17} />, additive: true },
  { id: 'study', title: 'Lernfragen erstellen', description: 'Verständnisfragen mit einklappbaren Antworten ergänzen.', icon: <Sparkles size={17} />, additive: true },
]


export function AiPanel({ settings, note, vaultNotes, pdfPath = null, onSettingsChange, onApply, onApplyMarks, onClose }: {
  settings: AppSettings
  note: ActiveNote | null
  vaultNotes: Array<{ title: string; relativePath: string }>
  pdfPath?: string | null
  onSettingsChange: (settings: Partial<AppSettings>) => void
  onApply: (markdown: string, relativePath: string) => void
  onApplyMarks?: (marks: PdfImportantMark[]) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLElement>(null)
  useModalFocus(dialogRef)
  const [actions, setActions] = useState<Set<LmStudioAction>>(() => new Set(['spelling']))
  const [instruction, setInstruction] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<AiTransformResult | null>(null)
  const [markPreview, setMarkPreview] = useState<PdfImportantMark[] | null>(null)
  const [pdfPages, setPdfPages] = useState<PdfPageText[] | null>(null)
  const [pdfStatus, setPdfStatus] = useState('')
  const [pdfTruncated, setPdfTruncated] = useState(false)
  const [previewMode, setPreviewMode] = useState<'rendered' | 'source'>('rendered')
  const ai = useAiProvider({ settings, onSettingsChange, running, onError: setError, onReset: () => setResult(null) })
  const { provider, definition, connection, cloudInWeb, selectedModel, modelsLoading, persist, accessForRequest } = ai


  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !running) onClose() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose, running])

  useEffect(() => {
    let alive = true
    setMarkPreview(null)
    setPdfStatus('')
    setPdfTruncated(false)
    if (!pdfPath) {
      setPdfPages([])
      setActions((current) => {
        if (!current.has('markImportant')) return current
        const next = new Set(current)
        next.delete('markImportant')
        if (!next.size) next.add('spelling')
        return next
      })
      return () => { alive = false }
    }
    setPdfPages(null)
    const dropMarkAction = () => setActions((current) => {
      if (!current.has('markImportant')) return current
      const next = new Set(current)
      next.delete('markImportant')
      if (!next.size) next.add('spelling')
      return next
    })
    void readPdfPageTexts(pdfPath).then((extracted) => {
      if (!alive) return
      setPdfPages(extracted.pages)
      setPdfTruncated(extracted.truncated)
      if (!extracted.pages.length) dropMarkAction()
    }).catch((error: unknown) => {
      if (!alive) return
      setPdfPages([])
      dropMarkAction()
      setPdfStatus(error instanceof Error && error.name === 'PasswordException' ? 'Dieses PDF ist passwortgeschützt.' : 'Der PDF-Text konnte nicht gelesen werden.')
    })
    return () => { alive = false }
  }, [pdfPath])


  const textPdf = Boolean(pdfPages?.length)
  const shownActions = textPdf ? ACTIONS : ACTIONS.filter((action) => action.id !== 'markImportant')
  const pdfNote = !pdfPath ? '' : pdfPages === null ? 'PDF-Text wird gelesen …' : pdfStatus ? pdfStatus : pdfPages.length === 0 ? 'Dieses PDF enthält keinen auswählbaren Text.' : pdfTruncated ? 'Nur der vordere Teil des PDFs wird an die AI geschickt.' : ''
  const toggleAction = (action: LmStudioAction) => {
    setResult(null)
    setMarkPreview(null)
    setActions((current) => {
      if (action === 'markImportant') return current.size === 1 && current.has('markImportant') ? new Set<LmStudioAction>() : new Set(['markImportant'])
      const next = new Set(current)
      next.delete('markImportant')
      if (next.has(action)) next.delete(action)
      else next.add(action)
      return next
    })
  }

  const run = async () => {
    if (!note) { setError('Öffne zuerst eine Markdown-Notiz.'); return }
    if (!connection.model) { setError('Wähle zuerst ein AI-Modell.'); return }
    if (!actions.size) { setError('Wähle mindestens eine Aktion.'); return }
    if (actions.has('instruction') && !instruction.trim()) { setError('Schreibe den freien Auftrag in das Textfeld.'); return }
    if (actions.has('markImportant')) {
      if (!pdfPages?.length) { setError('Öffne zuerst ein PDF mit auswählbarem Text.'); return }
      setRunning(true); setError(''); setResult(null); setMarkPreview(null)
      try {
        const transformed = await window.fanotes.aiTransform({ connection: await accessForRequest(connection), title: note.title, relativePath: note.relativePath, markdown: buildPdfImportantPrompt(pdfPages), actions: ['markImportant'], instruction: '', vaultNotes: [] })
        const found = parsePdfImportantMarks(transformed.markdown, pdfPages)
        if (!found.length) setError('Keine wichtige Textstelle konnte im PDF gefunden werden.')
        else setMarkPreview(found)
        persist(connection, !cloudInWeb)
      } catch (runError) { setError(runError instanceof Error ? runError.message : 'Der AI-Auftrag ist fehlgeschlagen.') }
      finally { setRunning(false) }
      return
    }
    setRunning(true); setError(''); setResult(null); setMarkPreview(null)
    try {
      const transformed = await window.fanotes.aiTransform({ connection: await accessForRequest(connection), title: note.title, relativePath: note.relativePath, markdown: note.markdown, actions: [...actions], instruction, vaultNotes })
      setResult(transformed)
      persist(connection, !cloudInWeb)
    } catch (runError) { setError(runError instanceof Error ? runError.message : 'Der AI-Auftrag ist fehlgeschlagen.') }
    finally { setRunning(false) }
  }

  const stats = result ? [result.stats.inputTokens !== undefined ? `${result.stats.inputTokens} Input-Tokens` : '', result.stats.outputTokens !== undefined ? `${result.stats.outputTokens} Output-Tokens` : '', result.stats.tokensPerSecond !== undefined ? `${result.stats.tokensPerSecond.toFixed(1)} Token/s` : ''].filter(Boolean).join(' · ') : ''
  const providerStatus = definition.kind === 'local'
    ? `${definition.title} verarbeitet die Notiz über ${connection.baseUrl || 'den lokalen Server'}`
    : provider === 'grok' && connection.grokUsage === 'build'
      ? 'Direkte Verbindung zu Grok Build. Die Nutzung zählt zu deinem Abo.'
      : cloudInWeb ? `Schlüssel wird nur für diese Sitzung über den FaNotes-Proxy an ${definition.title} weitergereicht` : `Direkte verschlüsselte Verbindung zu ${definition.title}`

  return (
    <div className="modal-backdrop lm-studio-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget && !running) onClose() }}>
      <section ref={dialogRef} className="lm-studio-panel ai-panel" role="dialog" aria-modal="true" aria-labelledby="ai-panel-title">
        <header className="lm-studio-header"><span className="lm-studio-mark"><Bot size={22} /></span><div><span className="eyebrow">Ein Assistent · sieben Anbieter</span><h2 id="ai-panel-title">AI</h2><p>Anbieter und Modell wählen, Aufgaben kombinieren und jede Änderung vor dem Übernehmen prüfen.</p></div><button type="button" className="icon-button" onClick={onClose} disabled={running} aria-label="AI-Menü schließen"><X size={18} /></button></header>
        <div className="lm-studio-body">
          <aside className="lm-studio-config">
            <AiProviderSettings ctl={ai} />
            <section className="lm-step lm-actions-step"><div className="lm-step-heading"><b>2</b><span><strong>Aktionen kombinieren</strong><small>{actions.size} ausgewählt · Mehrfachauswahl möglich</small></span></div><div className="lm-action-grid">{shownActions.map((action) => <button type="button" key={action.id} className={actions.has(action.id) ? 'is-selected' : ''} aria-pressed={actions.has(action.id)} onClick={() => toggleAction(action.id)}><span className="lm-action-icon">{action.icon}</span><span><strong>{action.title}</strong><small>{action.description}</small></span><i>{actions.has(action.id) && <Check size={13} />}</i>{action.additive && <em>ergänzt</em>}</button>)}</div>{pdfNote && <div className="lm-fact-warning">{pdfPages === null ? <LoaderCircle className="spin" size={15} /> : <CircleAlert size={15} />}<span>{pdfNote}</span></div>}{actions.has('instruction') && <label className="lm-field lm-instruction"><span>Dein freier Auftrag</span><textarea value={instruction} rows={4} placeholder="Zum Beispiel: Erkläre jeden Fachbegriff einfacher und ergänze pro Abschnitt ein Beispiel …" onChange={(event) => { setInstruction(event.target.value); setResult(null); setMarkPreview(null) }} /></label>}{actions.has('facts') && <div className="lm-fact-warning"><CircleAlert size={15} /><span>Die Faktenprüfung verwendet das Modellwissen. FaNotes aktiviert dafür keine Websuche und markiert Unsicherheit, statt Live-Quellen vorzutäuschen.</span></div>}</section>
          </aside>
          <div className="lm-studio-preview" role="region" aria-label="Vorschau"><div className="lm-preview-toolbar"><div><span className="eyebrow">3 · Prüfen</span><strong>{result ? `${definition.title} · Ergebnis` : note ? note.title : 'Keine Notiz geöffnet'}</strong></div>{result && <div className="segmented"><button type="button" className={previewMode === 'rendered' ? 'active' : ''} onClick={() => setPreviewMode('rendered')}>Schön</button><button type="button" className={previewMode === 'source' ? 'active' : ''} onClick={() => setPreviewMode('source')}>Markdown</button></div>}</div>
            <div className="lm-preview-surface">{running ? <div className="lm-processing"><span><LoaderCircle className="spin" size={26} /></span><strong>{selectedModel?.displayName ?? connection.model} arbeitet …</strong><p>{actions.has('markImportant') ? 'Die wichtigen Stellen werden gesucht. Der PDF-Text bleibt unverändert.' : actions.size === 1 ? `${definition.title} führt 1 Aktion gemeinsam aus. Die geöffnete Notiz bleibt bis zur Bestätigung unverändert.` : `${definition.title} führt ${actions.size} Aktionen gemeinsam aus. Die geöffnete Notiz bleibt bis zur Bestätigung unverändert.`}</p></div> : markPreview ? <div className="lm-pdf-mark-preview"><strong>Die Stellen werden mit dem normalen Textmarker markiert. Der PDF-Text bleibt unverändert.</strong><ul>{markPreview.map((mark) => <li key={`${mark.page}:${mark.quote}`}><small>Seite {mark.page}</small><span data-i18n-ignore>{mark.quote}</span></li>)}</ul></div> : result ? previewMode === 'rendered' ? <MarkdownPreview content={result.markdown} /> : <textarea className="lm-result-source" value={result.markdown} readOnly spellCheck={false} /> : <div className="lm-preview-empty"><span><Sparkles size={27} /></span><strong>Deine Notiz bleibt unverändert</strong><p>{actions.has('markImportant') ? 'FaNotes sucht wichtige Stellen und markiert sie mit dem normalen Textmarker. Der PDF-Text wird nicht umgeschrieben.' : 'FaNotes erstellt zuerst eine Vorschau. Erst „Ergebnis übernehmen“ ersetzt den Inhalt der geöffneten Markdown-Datei.'}</p>{note && <div><small>Aktuelle Notiz</small><b>{note.relativePath}</b><em>{note.markdown.length.toLocaleString(getUiLocale())} Zeichen</em></div>}</div>}</div>
            {error && <div className="lm-error" role="alert"><CircleAlert size={16} /><span>{error}</span></div>}
            <footer className="lm-studio-footer"><div>{result || markPreview ? <><span><Check size={13} /> Vorschau bereit</span>{stats && <small>{stats}</small>}</> : <><span><ShieldCheck size={13} /> {providerStatus}</span><small>{definition.kind === 'cloud' ? 'Es gelten Datenschutz und Kosten des gewählten Anbieters.' : 'Keine Cloud-Verbindung durch FaNotes.'}</small></>}</div><div>{(result || markPreview) && <button type="button" className="secondary-button" onClick={() => { setResult(null); setMarkPreview(null) }}>Neu bearbeiten</button>}{markPreview ? <button type="button" className="primary-button" onClick={() => { onApplyMarks?.(markPreview); onClose() }}><Check size={15} /> Markierungen übernehmen</button> : result ? <button type="button" className="primary-button" onClick={() => { onApply(result.markdown, note?.relativePath ?? ''); onClose() }}><Check size={15} /> Ergebnis übernehmen</button> : <button type="button" className="primary-button lm-run" onClick={() => void run()} disabled={running || modelsLoading || !note || !connection.model || !actions.size || (actions.has('markImportant') && !textPdf)}>{running ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />} {actions.has('markImportant') ? 'Stellen suchen' : 'Vorschau erzeugen'}</button>}</div></footer>
          </div>
        </div>
      </section>
    </div>
  )
}

export default AiPanel
