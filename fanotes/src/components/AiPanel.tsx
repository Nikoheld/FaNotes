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

type ActiveNote = { title: string; relativePath: string; markdown: string }
type ActionDefinition = { id: LmStudioAction; title: string; description: string; icon: ReactNode; additive?: boolean }
type ProviderDefinition = { id: AiProviderId; title: string; short: string; description: string; kind: 'local' | 'cloud'; icon: ReactNode }

const PROVIDERS: ProviderDefinition[] = [
  { id: 'lmstudio', title: 'LM Studio', short: 'LM', description: 'Lokale OpenAI-kompatible Modelle', kind: 'local', icon: <Server size={15} /> },
  { id: 'ollama', title: 'Ollama', short: 'OL', description: 'Lokale und installierte Ollama-Modelle', kind: 'local', icon: <Cpu size={15} /> },
  { id: 'openai', title: 'OpenAI', short: 'OA', description: 'Responses API und verfügbare Modelle', kind: 'cloud', icon: <Cloud size={15} /> },
  { id: 'gemini', title: 'Gemini', short: 'GE', description: 'Google Gemini generateContent', kind: 'cloud', icon: <Sparkles size={15} /> },
  { id: 'anthropic', title: 'Anthropic', short: 'AN', description: 'Claude Messages API', kind: 'cloud', icon: <Bot size={15} /> },
  { id: 'grok', title: 'Grok', short: 'GR', description: 'API-Schlüssel oder Grok-Build-Abo', kind: 'cloud', icon: <Zap size={15} /> },
  { id: 'opencode', title: 'OpenCode', short: 'OC', description: 'Konfigurierte OpenCode-Provider', kind: 'local', icon: <Terminal size={15} /> },
]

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

const connectionFromSettings = (provider: AiProviderId, settings: AppSettings): AiConnection => {
  if (provider === 'lmstudio') return { provider, baseUrl: settings.lmStudioBaseUrl, model: settings.lmStudioModel, apiKey: settings.lmStudioApiToken }
  if (provider === 'ollama') return { provider, baseUrl: settings.ollamaBaseUrl, model: settings.ollamaModel, apiKey: settings.ollamaApiToken }
  if (provider === 'openai') return { provider, baseUrl: '', model: settings.openAiModel, apiKey: settings.openAiApiKey }
  if (provider === 'gemini') return { provider, baseUrl: '', model: settings.geminiModel, apiKey: settings.geminiApiKey }
  if (provider === 'anthropic') return { provider, baseUrl: '', model: settings.anthropicModel, apiKey: settings.anthropicApiKey }
  if (provider === 'grok') return { provider, baseUrl: '', model: settings.grokModel, apiKey: settings.grokApiKey, grokUsage: settings.grokUsage === 'build' ? 'build' : 'api' }
  return { provider, baseUrl: settings.openCodeBaseUrl, model: settings.openCodeModel, apiKey: settings.openCodePassword, username: settings.openCodeUsername }
}

const settingsForConnection = (connection: AiConnection, includeSecret: boolean): Partial<AppSettings> => {
  if (connection.provider === 'lmstudio') return { lmStudioBaseUrl: connection.baseUrl, lmStudioModel: connection.model, ...(includeSecret ? { lmStudioApiToken: connection.apiKey } : {}) }
  if (connection.provider === 'ollama') return { ollamaBaseUrl: connection.baseUrl, ollamaModel: connection.model, ...(includeSecret ? { ollamaApiToken: connection.apiKey } : {}) }
  if (connection.provider === 'openai') return { openAiModel: connection.model, ...(includeSecret ? { openAiApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'gemini') return { geminiModel: connection.model, ...(includeSecret ? { geminiApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'anthropic') return { anthropicModel: connection.model, ...(includeSecret ? { anthropicApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'grok') return { grokModel: connection.model, grokUsage: connection.grokUsage === 'build' ? 'build' : 'api', ...(includeSecret ? { grokApiKey: connection.apiKey } : {}) }
  return { openCodeBaseUrl: connection.baseUrl, openCodeModel: connection.model, openCodeUsername: connection.username || 'opencode', ...(includeSecret ? { openCodePassword: connection.apiKey } : {}) }
}

const modelMeta = (entry: AiModel) => [entry.publisher, entry.params, entry.quantization, entry.maxContextLength ? `${Math.round(entry.maxContextLength / 1000)}k Kontext` : ''].filter(Boolean).join(' · ')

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
  const [provider, setProvider] = useState<AiProviderId>(settings.aiProvider)
  const [connections, setConnections] = useState<Record<AiProviderId, AiConnection>>(() => Object.fromEntries(PROVIDERS.map((entry) => [entry.id, connectionFromSettings(entry.id, settings)])) as Record<AiProviderId, AiConnection>)
  const [models, setModels] = useState<AiModel[]>([])
  const [actions, setActions] = useState<Set<LmStudioAction>>(() => new Set(['spelling']))
  const [instruction, setInstruction] = useState('')
  const [modelsLoading, setModelsLoading] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<AiTransformResult | null>(null)
  const [markPreview, setMarkPreview] = useState<PdfImportantMark[] | null>(null)
  const [pdfPages, setPdfPages] = useState<PdfPageText[] | null>(null)
  const [pdfStatus, setPdfStatus] = useState('')
  const [pdfTruncated, setPdfTruncated] = useState(false)
  const [previewMode, setPreviewMode] = useState<'rendered' | 'source'>('rendered')
  const [buildLogin, setBuildLogin] = useState<{ userCode: string; verificationUri: string; verificationUriComplete?: string } | null>(null)
  const [buildWaiting, setBuildWaiting] = useState(false)
  const [buildConnected, setBuildConnected] = useState(() => settings.grokUsage === 'build' && settings.grokBuildRefreshToken.trim() !== '')
  const isWeb = window.fanotes.platform === 'web'
  const definition = PROVIDERS.find((entry) => entry.id === provider) ?? PROVIDERS[0]
  const connection = connections[provider]
  const cloudInWeb = definition.kind === 'cloud' && isWeb
  const buildSessionRef = useRef({ accessToken: settings.grokBuildAccessToken, refreshToken: settings.grokBuildRefreshToken, expiresAt: settings.grokBuildExpiresAt })
  const buildAttemptRef = useRef(0)
  const buildWaitingRef = useRef(false)
  const connectionRef = useRef(connection)
  const onSettingsChangeRef = useRef(onSettingsChange)
  connectionRef.current = connection
  onSettingsChangeRef.current = onSettingsChange
  buildWaitingRef.current = buildWaiting

  useEffect(() => {
    buildSessionRef.current = { accessToken: settings.grokBuildAccessToken, refreshToken: settings.grokBuildRefreshToken, expiresAt: settings.grokBuildExpiresAt }
    setBuildConnected(settings.grokUsage === 'build' && settings.grokBuildRefreshToken.trim() !== '')
  }, [settings.grokBuildAccessToken, settings.grokBuildExpiresAt, settings.grokBuildRefreshToken, settings.grokUsage])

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

  const persist = useCallback((next: AiConnection, includeSecret = true) => {
    onSettingsChange({ aiProvider: next.provider, ...settingsForConnection(next, includeSecret && !(isWeb && !['lmstudio', 'ollama', 'opencode'].includes(next.provider))) })
  }, [isWeb, onSettingsChange])

  const updateConnection = (changes: Partial<AiConnection>, persistNow = false, includeSecret = true) => {
    const next = { ...connection, ...changes }
    setConnections((current) => ({ ...current, [provider]: next }))
    setResult(null)
    if (persistNow) persist(next, includeSecret)
  }

  const accessForRequest = async (current: AiConnection): Promise<AiConnection> => {
    if (current.provider !== 'grok' || current.grokUsage !== 'build') return current
    if (isWeb || !window.fanotes.grokBuild) throw new Error('Grok Build verbindest du in der Desktop-App. Im Browser bleibt der API-Schlüssel.')
    const session = await window.fanotes.grokBuild({
      action: 'refresh',
      refreshToken: buildSessionRef.current.refreshToken,
      accessToken: buildSessionRef.current.accessToken,
      expiresAt: buildSessionRef.current.expiresAt,
    })
    if (!session?.accessToken) throw new Error('Melde dich zuerst bei Grok Build an.')
    if (session.rotated) {
      buildSessionRef.current = { accessToken: session.accessToken, refreshToken: session.refreshToken ?? '', expiresAt: session.expiresAt ?? 0 }
      onSettingsChange({ grokUsage: 'build', grokBuildAccessToken: session.accessToken, grokBuildRefreshToken: session.refreshToken ?? '', grokBuildExpiresAt: session.expiresAt ?? 0 })
    }
    return { ...current, apiKey: session.accessToken, grokUsage: 'build' }
  }

  const chooseGrokUsage = (usage: 'api' | 'build') => {
    if (usage !== 'build' && buildWaiting) {
      buildAttemptRef.current += 1
      setBuildWaiting(false)
      setBuildLogin(null)
      void window.fanotes.grokBuild?.({ action: 'cancel' })
    }
    const model = usage === 'build' && !connection.model && !isWeb ? 'grok-build' : connection.model
    updateConnection({ grokUsage: usage, model }, true, !cloudInWeb)
  }

  const startBuildLogin = async () => {
    if (isWeb || !window.fanotes.grokBuild) { setError('Grok Build verbindest du in der Desktop-App. Im Browser bleibt der API-Schlüssel.'); return }
    const attempt = buildAttemptRef.current + 1
    buildAttemptRef.current = attempt
    setError('')
    setBuildWaiting(true)
    try {
      const view = await window.fanotes.grokBuild({ action: 'start' })
      if (buildAttemptRef.current !== attempt) return
      if (view?.userCode && view.verificationUri) setBuildLogin({ userCode: view.userCode, verificationUri: view.verificationUri, verificationUriComplete: view.verificationUriComplete })
    } catch (startError) {
      if (buildAttemptRef.current !== attempt) return
      setBuildWaiting(false)
      setError(startError instanceof Error ? startError.message : 'Die Grok-Build-Anmeldung ist fehlgeschlagen.')
    }
  }

  const signOutBuild = () => {
    buildAttemptRef.current += 1
    const keepModel = settings.grokApiKey.trim() !== ''
    setBuildConnected(false)
    setBuildLogin(null)
    setBuildWaiting(false)
    buildSessionRef.current = { accessToken: '', refreshToken: '', expiresAt: 0 }
    setConnections((current) => ({ ...current, grok: { ...current.grok, grokUsage: 'api', model: keepModel ? current.grok.model : '' } }))
    void window.fanotes.grokBuild?.({ action: 'cancel' })
    onSettingsChange({ aiProvider: 'grok', grokUsage: 'api', grokModel: keepModel ? connection.model : '', grokBuildAccessToken: '', grokBuildRefreshToken: '', grokBuildExpiresAt: 0 })
  }

  useEffect(() => {
    if (!buildWaiting || !window.fanotes.grokBuild) return
    let alive = true
    const attempt = buildAttemptRef.current
    const tick = async () => {
      try {
        const status = await window.fanotes.grokBuild?.({ action: 'status' })
        if (!alive || buildAttemptRef.current !== attempt || !status) return
        if (status.status === 'error') { setBuildWaiting(false); setError(status.error || 'Die Grok-Build-Anmeldung ist fehlgeschlagen.'); return }
        if (status.status !== 'ready') return
        const session = await window.fanotes.grokBuild?.({ action: 'take' })
        if (!alive || buildAttemptRef.current !== attempt || !session?.accessToken || !session.refreshToken) return
        buildSessionRef.current = { accessToken: session.accessToken, refreshToken: session.refreshToken, expiresAt: session.expiresAt ?? 0 }
        const model = connectionRef.current.model || 'grok-build'
        setConnections((current) => ({ ...current, grok: { ...current.grok, grokUsage: 'build', model } }))
        setBuildConnected(true)
        setBuildWaiting(false)
        setBuildLogin(null)
        onSettingsChangeRef.current({ aiProvider: 'grok', grokUsage: 'build', grokModel: model, grokBuildAccessToken: session.accessToken, grokBuildRefreshToken: session.refreshToken, grokBuildExpiresAt: session.expiresAt ?? 0 })
      } catch (pollError) {
        if (!alive) return
        setBuildWaiting(false)
        setError(pollError instanceof Error ? pollError.message : 'Die Grok-Build-Anmeldung ist fehlgeschlagen.')
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 1000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [buildWaiting])

  useEffect(() => () => {
    buildAttemptRef.current += 1
    if (buildWaitingRef.current) void window.fanotes.grokBuild?.({ action: 'cancel' })
  }, [])

  const chooseProvider = (nextProvider: AiProviderId) => {
    if (running) return
    setProvider(nextProvider)
    setModels([])
    setResult(null)
    setError('')
    onSettingsChange({ aiProvider: nextProvider })
  }

  const loadModels = async () => {
    setModelsLoading(true)
    setError('')
    setResult(null)
    try {
      const available = await window.fanotes.aiListModels(await accessForRequest(connection))
      setModels(available)
      if (!available.length) { updateConnection({ model: '' }, true, !cloudInWeb); setError(`${definition.title} ist erreichbar, hat aber kein verwendbares Textmodell gemeldet.`); return }
      const selected = available.some((candidate) => candidate.key === connection.model) ? connection.model : available.find((candidate) => candidate.loaded)?.key ?? available[0].key
      updateConnection({ model: selected }, true, !cloudInWeb)
    } catch (loadError) {
      setModels([])
      setError(loadError instanceof Error ? loadError.message : `${definition.title} konnte nicht erreicht werden.`)
    } finally { setModelsLoading(false) }
  }

  const selectedModel = useMemo(() => models.find((candidate) => candidate.key === connection.model) ?? null, [connection.model, models])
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
            <section className="lm-step ai-provider-step">
              <div className="lm-step-heading"><b>1</b><span><strong>Anbieter wählen</strong><small>Lokal oder Cloud · jederzeit wechselbar</small></span></div>
              <div className="ai-provider-grid" role="tablist" aria-label="AI-Anbieter">
                {PROVIDERS.map((entry) => <button type="button" role="tab" aria-selected={provider === entry.id} className={provider === entry.id ? 'is-selected' : ''} key={entry.id} onClick={() => chooseProvider(entry.id)}><span>{entry.icon}</span><span><strong>{entry.title}</strong><small>{entry.description}</small></span><em>{entry.kind === 'local' ? 'Lokal' : 'Cloud'}</em></button>)}
              </div>
              <div className="ai-connection-head"><span>{definition.icon}</span><div><strong>{getUiLanguage() === 'en' ? `Connect ${definition.title}` : `${definition.title} verbinden`}</strong><small>{definition.kind === 'local' ? 'Deine Notiz bleibt im lokalen Netzwerk.' : 'Die Notiz wird zur Verarbeitung an den gewählten Anbieter übertragen.'}</small></div></div>
              {provider === 'grok' && (
                <>
                  <div className="segmented ai-usage-toggle" role="group" aria-label="Grok-Nutzung">
                    <button type="button" className={connection.grokUsage === 'build' ? '' : 'active'} aria-pressed={connection.grokUsage !== 'build'} onClick={() => chooseGrokUsage('api')}>API-Schlüssel</button>
                    <button type="button" className={connection.grokUsage === 'build' ? 'active' : ''} aria-pressed={connection.grokUsage === 'build'} onClick={() => chooseGrokUsage('build')}>Grok Build</button>
                  </div>
                  {connection.grokUsage === 'build' && (isWeb ? (
                    <div className="ai-privacy-note"><ShieldCheck size={14} /><span><strong>Nur in der Desktop-App</strong><small>Die Abo-Anmeldung gibt es nur in der installierten App.</small></span></div>
                  ) : (
                    <>
                      {buildConnected ? (
                        <div className="ai-privacy-note"><ShieldCheck size={14} /><span><strong>Grok Build ist verbunden</strong><small>Die Nutzung zählt zu deinem Abo.</small></span></div>
                      ) : buildLogin ? (
                        <>
                          <p className="ai-build-code">{buildLogin.userCode}</p>
                          <p className="ai-build-hint">Gib diesen Code auf der Anmeldeseite ein.</p>
                        </>
                      ) : (
                        <div className="ai-privacy-note"><ShieldCheck size={14} /><span><strong>Grok-Build-Abo</strong><small>Die Anmeldung zählt zur Abo-Nutzung.</small></span></div>
                      )}
                      <div className="ai-build-actions">
                        {buildLogin && <button type="button" className="secondary-button" onClick={() => { const uri = buildLogin.verificationUriComplete || buildLogin.verificationUri; if (uri) void window.fanotes.openExternal(uri) }}>Anmeldeseite</button>}
                        {buildConnected
                          ? <button type="button" className="secondary-button" onClick={signOutBuild}>Abmelden</button>
                          : <button type="button" className="secondary-button" onClick={() => void startBuildLogin()} disabled={buildWaiting}>{buildWaiting ? 'Warte auf die Anmeldung …' : 'Bei Grok Build anmelden'}</button>}
                      </div>
                    </>
                  ))}
                </>
              )}
              {definition.kind === 'local' && <label className="lm-field"><span>Server-Adresse</span><input value={connection.baseUrl} spellCheck={false} placeholder={provider === 'ollama' ? 'http://127.0.0.1:11434' : provider === 'opencode' ? 'http://127.0.0.1:4096' : 'http://127.0.0.1:1234'} onChange={(event) => updateConnection({ baseUrl: event.target.value })} onBlur={() => persist(connection)} /></label>}
              {provider === 'opencode' && <label className="lm-field"><span>Benutzername <i>Standard: opencode</i></span><input value={connection.username ?? ''} autoComplete="username" onChange={(event) => updateConnection({ username: event.target.value })} onBlur={() => persist(connection)} /></label>}
              {!(provider === 'grok' && connection.grokUsage === 'build') && <label className="lm-field"><span>{provider === 'opencode' ? 'Server-Passwort' : definition.kind === 'cloud' ? 'API-Schlüssel' : 'API-Token'} <i>{definition.kind === 'local' ? 'optional' : cloudInWeb ? 'nur diese Sitzung' : 'geschützt gespeichert'}</i></span><div className="ai-secret-field"><KeyRound size={13} /><input type="password" value={connection.apiKey} autoComplete="off" placeholder={definition.kind === 'cloud' ? `${definition.title}-Schlüssel eingeben` : 'Nur bei aktivierter Authentifizierung'} onChange={(event) => updateConnection({ apiKey: event.target.value })} onBlur={() => { if (!cloudInWeb) persist(connection) }} /></div></label>}
              <div className="lm-model-row"><label className="lm-field"><span>Modell</span><select value={connection.model} disabled={modelsLoading || !models.length} onChange={(event) => updateConnection({ model: event.target.value }, true, !cloudInWeb)}><option value="">Modell auswählen …</option>{models.map((candidate) => <option key={candidate.key} value={candidate.key}>{candidate.loaded ? '● ' : ''}{candidate.displayName}</option>)}</select></label><button type="button" className="lm-refresh" onClick={() => void loadModels()} disabled={modelsLoading} title="Verbindung prüfen und Modelle laden">{modelsLoading ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}</button></div>
              {selectedModel && <div className="lm-model-card"><span className={selectedModel.loaded ? 'is-loaded' : ''} /><div><strong>{selectedModel.displayName}</strong><small>{modelMeta(selectedModel) || selectedModel.key}</small></div><b>{definition.kind === 'local' ? selectedModel.loaded ? 'bereit' : 'lädt bei Nutzung' : provider === 'grok' && connection.grokUsage === 'build' ? 'Abo' : 'API'}</b></div>}
              {cloudInWeb && <div className="ai-privacy-note"><ShieldCheck size={14} /><span><strong>Nicht im Browser gespeichert</strong><small>Der Schlüssel wird vom FaNotes-Server weder protokolliert noch gesichert und verlässt diesen AI-Dialog nach dem Schließen.</small></span></div>}
              {provider === 'opencode' && <div className="ai-privacy-note"><ShieldCheck size={14} /><span><strong>Sicherer Vorschau-Modus</strong><small>Shell-, Datei-, Web- und Agentenwerkzeuge sind deaktiviert; die temporäre OpenCode-Sitzung wird danach gelöscht.</small></span></div>}
            </section>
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
