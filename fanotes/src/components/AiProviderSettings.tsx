import { Bot, Cloud, Cpu, KeyRound, LoaderCircle, RefreshCw, Server, ShieldCheck, Sparkles, Terminal, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AiConnection, AiModel, AiProviderId, AppSettings } from '../types'
import { getUiLanguage } from '../i18n'
import { aiConnectionFromSettings } from '../lib/aiProviderConnection'

export type ProviderDefinition = { id: AiProviderId; title: string; short: string; description: string; kind: 'local' | 'cloud'; icon: ReactNode }

export const PROVIDERS: ProviderDefinition[] = [
  { id: 'lmstudio', title: 'LM Studio', short: 'LM', description: 'Lokale OpenAI-kompatible Modelle', kind: 'local', icon: <Server size={15} /> },
  { id: 'ollama', title: 'Ollama', short: 'OL', description: 'Lokale und installierte Ollama-Modelle', kind: 'local', icon: <Cpu size={15} /> },
  { id: 'openai', title: 'OpenAI', short: 'OA', description: 'Responses API und verfügbare Modelle', kind: 'cloud', icon: <Cloud size={15} /> },
  { id: 'gemini', title: 'Gemini', short: 'GE', description: 'Google Gemini generateContent', kind: 'cloud', icon: <Sparkles size={15} /> },
  { id: 'anthropic', title: 'Anthropic', short: 'AN', description: 'Claude Messages API', kind: 'cloud', icon: <Bot size={15} /> },
  { id: 'grok', title: 'Grok', short: 'GR', description: 'API-Schlüssel oder Grok-Build-Abo', kind: 'cloud', icon: <Zap size={15} /> },
  { id: 'opencode', title: 'OpenCode', short: 'OC', description: 'Konfigurierte OpenCode-Provider', kind: 'local', icon: <Terminal size={15} /> },
]

const connectionFromSettings = aiConnectionFromSettings

const settingsForConnection = (connection: AiConnection, includeSecret: boolean): Partial<AppSettings> => {
  if (connection.provider === 'lmstudio') return { lmStudioBaseUrl: connection.baseUrl, lmStudioModel: connection.model, ...(includeSecret ? { lmStudioApiToken: connection.apiKey } : {}) }
  if (connection.provider === 'ollama') return { ollamaBaseUrl: connection.baseUrl, ollamaModel: connection.model, ...(includeSecret ? { ollamaApiToken: connection.apiKey } : {}) }
  if (connection.provider === 'openai') return { openAiModel: connection.model, ...(includeSecret ? { openAiApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'gemini') return { geminiModel: connection.model, ...(includeSecret ? { geminiApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'anthropic') return { anthropicModel: connection.model, ...(includeSecret ? { anthropicApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'grok') return { grokModel: connection.model, grokUsage: connection.grokUsage === 'build' ? 'build' : 'api', ...(includeSecret ? { grokApiKey: connection.apiKey } : {}) }
  return { openCodeBaseUrl: connection.baseUrl, openCodeModel: connection.model, openCodeUsername: connection.username || 'opencode', ...(includeSecret ? { openCodePassword: connection.apiKey } : {}) }
}

export const modelMeta = (entry: AiModel) => [entry.publisher, entry.params, entry.quantization, entry.maxContextLength ? `${Math.round(entry.maxContextLength / 1000)}k Kontext` : ''].filter(Boolean).join(' · ')

export type AiProviderControl = ReturnType<typeof useAiProvider>

/**
 * Provider part of the AI dialog: which provider is chosen, its connection
 * (address, key, model), the model list and the Grok Build sign-in.
 * The action list and the run/result UI live in AiPanel.
 */
export function useAiProvider({ settings, onSettingsChange, running, onError, onReset }: {
  settings: AppSettings
  onSettingsChange: (settings: Partial<AppSettings>) => void
  running: boolean
  onError: (message: string) => void
  /** Called when the connection changed, so a shown result no longer matches it. */
  onReset: () => void
}) {
  const [provider, setProvider] = useState<AiProviderId>(settings.aiProvider)
  const [connections, setConnections] = useState<Record<AiProviderId, AiConnection>>(() => Object.fromEntries(PROVIDERS.map((entry) => [entry.id, connectionFromSettings(entry.id, settings)])) as Record<AiProviderId, AiConnection>)
  const [models, setModels] = useState<AiModel[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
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
  const persist = useCallback((next: AiConnection, includeSecret = true) => {
    onSettingsChange({ aiProvider: next.provider, ...settingsForConnection(next, includeSecret && !(isWeb && !['lmstudio', 'ollama', 'opencode'].includes(next.provider))) })
  }, [isWeb, onSettingsChange])

  const updateConnection = (changes: Partial<AiConnection>, persistNow = false, includeSecret = true) => {
    const next = { ...connection, ...changes }
    setConnections((current) => ({ ...current, [provider]: next }))
    onReset()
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
    if (isWeb || !window.fanotes.grokBuild) { onError('Grok Build verbindest du in der Desktop-App. Im Browser bleibt der API-Schlüssel.'); return }
    const attempt = buildAttemptRef.current + 1
    buildAttemptRef.current = attempt
    onError('')
    setBuildWaiting(true)
    try {
      const view = await window.fanotes.grokBuild({ action: 'start' })
      if (buildAttemptRef.current !== attempt) return
      if (view?.userCode && view.verificationUri) setBuildLogin({ userCode: view.userCode, verificationUri: view.verificationUri, verificationUriComplete: view.verificationUriComplete })
    } catch (startError) {
      if (buildAttemptRef.current !== attempt) return
      setBuildWaiting(false)
      onError(startError instanceof Error ? startError.message : 'Die Grok-Build-Anmeldung ist fehlgeschlagen.')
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
        if (status.status === 'error') { setBuildWaiting(false); onError(status.error || 'Die Grok-Build-Anmeldung ist fehlgeschlagen.'); return }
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
        onError(pollError instanceof Error ? pollError.message : 'Die Grok-Build-Anmeldung ist fehlgeschlagen.')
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
    onReset()
    onError('')
    onSettingsChange({ aiProvider: nextProvider })
  }

  const loadModels = async () => {
    setModelsLoading(true)
    onError('')
    onReset()
    try {
      const available = await window.fanotes.aiListModels(await accessForRequest(connection))
      setModels(available)
      if (!available.length) { updateConnection({ model: '' }, true, !cloudInWeb); onError(`${definition.title} ist erreichbar, hat aber kein verwendbares Textmodell gemeldet.`); return }
      const selected = available.some((candidate) => candidate.key === connection.model) ? connection.model : available.find((candidate) => candidate.loaded)?.key ?? available[0].key
      updateConnection({ model: selected }, true, !cloudInWeb)
    } catch (loadError) {
      setModels([])
      onError(loadError instanceof Error ? loadError.message : `${definition.title} konnte nicht erreicht werden.`)
    } finally { setModelsLoading(false) }
  }

  const selectedModel = useMemo(() => models.find((candidate) => candidate.key === connection.model) ?? null, [connection.model, models])

  return {
    provider, definition, connection, connections, models, modelsLoading, isWeb, cloudInWeb,
    buildConnected, buildLogin, buildWaiting, selectedModel,
    persist, updateConnection, accessForRequest, chooseGrokUsage, startBuildLogin, signOutBuild, chooseProvider, loadModels,
  }
}

/** One compact list of providers plus the connection form of the chosen one. */
export function AiProviderSettings({ ctl }: { ctl: AiProviderControl }) {
  const {
    provider, definition, connection, models, modelsLoading, isWeb, cloudInWeb,
    buildConnected, buildLogin, buildWaiting, selectedModel,
    persist, updateConnection, chooseGrokUsage, startBuildLogin, signOutBuild, chooseProvider, loadModels,
  } = ctl
  return (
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
  )
}
