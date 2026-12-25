import { ArrowDown, ArrowUp, Bot, Cloud, Cpu, ExternalLink, KeyRound, LoaderCircle, LogIn, RefreshCw, Server, ShieldAlert, ShieldCheck, Sparkles, Star, Terminal, Trash2, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AiCliState, AiConnection, AiModel, AiProviderId, AppSettings } from '../types'
import { getUiLanguage, uiText, uiFormat } from '../i18n'
import { aiConnectionFromSettings, enabledCliProviders, isCliProvider, isProviderConfigured, moveProvider, orderedProviders, removeProviderChanges } from '../lib/aiProviderConnection'

export type ProviderDefinition = { id: AiProviderId; title: string; short: string; description: string; kind: 'local' | 'cloud' | 'cli'; icon: ReactNode }

export const PROVIDERS: ProviderDefinition[] = [
  { id: 'lmstudio', title: 'LM Studio', short: 'LM', description: 'Lokale OpenAI-kompatible Modelle', kind: 'local', icon: <Server size={15} /> },
  { id: 'ollama', title: 'Ollama', short: 'OL', description: 'Lokale und installierte Ollama-Modelle', kind: 'local', icon: <Cpu size={15} /> },
  { id: 'openai', title: 'OpenAI', short: 'OA', description: 'Responses API und verfügbare Modelle', kind: 'cloud', icon: <Cloud size={15} /> },
  { id: 'gemini', title: 'Gemini', short: 'GE', description: 'Google Gemini generateContent', kind: 'cloud', icon: <Sparkles size={15} /> },
  { id: 'anthropic', title: 'Anthropic', short: 'AN', description: 'Claude Messages API', kind: 'cloud', icon: <Bot size={15} /> },
  { id: 'grok', title: 'Grok', short: 'GR', description: 'API-Schlüssel oder Grok-Build-Abo', kind: 'cloud', icon: <Zap size={15} /> },
  { id: 'opencode', title: 'OpenCode', short: 'OC', description: 'Konfigurierte OpenCode-Provider', kind: 'local', icon: <Terminal size={15} /> },
  { id: 'claudecli', title: 'Claude (Abo)', short: 'CC', description: 'Abo über offizielle CLI: Claude Code', kind: 'cli', icon: <Bot size={15} /> },
  { id: 'codexcli', title: 'ChatGPT (Abo)', short: 'CX', description: 'Abo über offizielle CLI: OpenAI Codex', kind: 'cli', icon: <Cloud size={15} /> },
  { id: 'geminicli', title: 'Gemini (Abo)', short: 'GC', description: 'Abo über offizielle CLI: Gemini CLI', kind: 'cli', icon: <Sparkles size={15} /> },
]

const connectionFromSettings = aiConnectionFromSettings

const settingsForConnection = (connection: AiConnection, includeSecret: boolean): Partial<AppSettings> => {
  if (isCliProvider(connection.provider)) return {}
  if (connection.provider === 'lmstudio') return { lmStudioBaseUrl: connection.baseUrl, lmStudioModel: connection.model, ...(includeSecret ? { lmStudioApiToken: connection.apiKey } : {}) }
  if (connection.provider === 'ollama') return { ollamaBaseUrl: connection.baseUrl, ollamaModel: connection.model, ...(includeSecret ? { ollamaApiToken: connection.apiKey } : {}) }
  if (connection.provider === 'openai') return { openAiModel: connection.model, ...(includeSecret ? { openAiApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'gemini') return { geminiModel: connection.model, ...(includeSecret ? { geminiApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'anthropic') return { anthropicModel: connection.model, ...(includeSecret ? { anthropicApiKey: connection.apiKey } : {}) }
  if (connection.provider === 'grok') return { grokModel: connection.model, grokUsage: connection.grokUsage === 'build' ? 'build' : 'api', ...(includeSecret ? { grokApiKey: connection.apiKey } : {}) }
  return { openCodeBaseUrl: connection.baseUrl, openCodeModel: connection.model, openCodeUsername: connection.username || 'opencode', ...(includeSecret ? { openCodePassword: connection.apiKey } : {}) }
}

export const modelMeta = (entry: AiModel) => [entry.publisher, entry.params, entry.quantization, entry.vision ? uiText('Bild', 'Image') : '', entry.loadedContextLength || entry.maxContextLength ? `${Math.round((entry.loadedContextLength || entry.maxContextLength || 0) / 1000)}k ${uiText('Kontext', 'context')}` : ''].filter(Boolean).join(' · ')

export type AiStatus = { state: 'unknown' | 'testing' | 'ready' | 'idle' | 'error'; message: string; notice: string; count?: number; loaded?: number }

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
  const [status, setStatus] = useState<AiStatus>({ state: 'unknown', message: '', notice: '' })
  const testAttemptRef = useRef(0)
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
    // Editing a provider never takes the default away from the one that already is the default.
    const keepDefault = settings.aiProvider !== next.provider && isProviderConfigured(settings.aiProvider, settings)
    onSettingsChange({ ...(keepDefault ? {} : { aiProvider: next.provider }), ...settingsForConnection(next, includeSecret && !(isWeb && !['lmstudio', 'ollama', 'opencode'].includes(next.provider))) })
  }, [isWeb, onSettingsChange, settings])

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
    // Browsing providers only changes the view; the default is set in the list below or by connecting a first provider.
    if (!orderedProviders(settings).length) onSettingsChange({ aiProvider: nextProvider })
  }

  /**
   * Connection test and model list in one call. Shows the provider's own state (running, no model loaded, bad key,
   * no credit ...) and keeps the saved model when the provider still has it, otherwise falls back to a loaded or
   * recommended one and says so.
   */
  const loadModels = async (silent = false) => {
    const target = connectionRef.current
    const attempt = ++testAttemptRef.current
    setModelsLoading(true)
    setStatus({ state: 'testing', message: '', notice: '' })
    if (!silent) { onError(''); onReset() }
    try {
      const access = await accessForRequest(target)
      const test = window.fanotes.aiTest ? await window.fanotes.aiTest(access) : null
      if (testAttemptRef.current !== attempt) return
      if (test && !test.ok) {
        setModels([])
        setStatus({ state: 'error', message: test.message, notice: '' })
        return
      }
      const available = test ? test.models : await window.fanotes.aiListModels(access)
      if (testAttemptRef.current !== attempt) return
      setModels(available)
      if (!available.length) {
        updateConnection({ model: '' }, true, !cloudInWeb)
        setStatus({ state: 'error', message: `${definition.title} ist erreichbar, hat aber kein verwendbares Textmodell gemeldet.`, notice: '' })
        return
      }
      const keeps = available.some((candidate) => candidate.key === target.model)
      const selected = keeps ? target.model : available.find((candidate) => candidate.loaded)?.key ?? available[0].key
      if (selected !== target.model) updateConnection({ model: selected }, true, !cloudInWeb)
      const loadedCount = available.filter((candidate) => candidate.loaded).length
      const idle = test ? test.state === 'idle' : false
      setStatus({
        state: idle ? 'idle' : 'ready',
        message: '',
        notice: target.model && !keeps ? 'Das gespeicherte Modell gibt es nicht mehr. Ein anderes wurde gewählt.' : '',
        count: available.length,
        loaded: loadedCount,
      })
    } catch (loadError) {
      if (testAttemptRef.current !== attempt) return
      setModels([])
      setStatus({ state: 'error', message: loadError instanceof Error ? loadError.message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/u, '') : `${definition.title} konnte nicht erreicht werden.`, notice: '' })
    } finally { if (testAttemptRef.current === attempt) setModelsLoading(false) }
  }

  // Test the chosen provider when the dialog opens and whenever another one is chosen, as far as it is set up.
  useEffect(() => {
    if (isCliProvider(provider)) { setStatus({ state: 'unknown', message: '', notice: '' }); void refreshCli(provider); return undefined }
    const current = connectionRef.current
    const setUp = definition.kind === 'local' ? Boolean(current.model || current.baseUrl) : (current.grokUsage === 'build' ? buildConnected : Boolean(current.apiKey)) && !isWeb
    if (setUp) void loadModels(true)
    else setStatus({ state: 'unknown', message: '', notice: '' })
    return () => { testAttemptRef.current += 1 }
  }, [provider])

  // ---- subscription CLIs (Claude Code, Codex, Gemini CLI): the CLI keeps the login, FaNotes only the choice ----
  const [cliState, setCliState] = useState<AiCliState | null>(null)
  const [cliBusy, setCliBusy] = useState(false)
  const [cliWaiting, setCliWaiting] = useState(false)
  const cliTarget = useRef(provider)
  cliTarget.current = provider
  async function refreshCli(target: AiProviderId) {
    if (!window.fanotes.aiCli) return
    setCliBusy(true)
    try {
      const state = await window.fanotes.aiCli({ action: 'status', provider: target }) as AiCliState
      if (cliTarget.current !== target) return
      setCliState(state)
      if (state.loggedIn) setCliWaiting(false)
    } catch { if (cliTarget.current === target) setCliState(null) } finally { setCliBusy(false) }
  }
  const loginCli = async () => {
    if (!window.fanotes.aiCli) return
    onError('')
    try {
      const result = await window.fanotes.aiCli({ action: 'login', provider }) as { started: boolean; reason?: string }
      if (!result.started) onError(result.reason === 'noTerminal' ? 'Es wurde kein Terminal gefunden. Melde dich im Terminal mit dem Befehl des Anbieters an.' : 'Die Anmeldung konnte nicht gestartet werden.')
      else setCliWaiting(true)
    } catch { onError('Die Anmeldung konnte nicht gestartet werden.') }
  }
  // After "Anmelden" the state is checked again until it shows the login (or the dialog changes).
  useEffect(() => {
    if (!cliWaiting) return undefined
    const timer = window.setInterval(() => void refreshCli(cliTarget.current), 3000)
    const stop = window.setTimeout(() => setCliWaiting(false), 5 * 60_000)
    return () => { window.clearInterval(timer); window.clearTimeout(stop) }
  }, [cliWaiting, provider]) // eslint-disable-line react-hooks/exhaustive-deps
  const setCliEnabled = (enabled: boolean) => {
    const current = enabledCliProviders(settings)
    const next = enabled ? [...new Set([...current, provider])] : current.filter((id) => id !== provider)
    const order = orderedProviders(settings).filter((id) => id !== provider)
    onSettingsChange({ aiCliProviders: next.join(','), aiProviderOrder: (enabled ? [...order, provider] : order).join(','), ...(enabled && !order.length ? { aiProvider: provider } : {}) })
  }
  /** Removes a provider's setup (model, key, login choice) and lets the next one in the order take over. */
  const removeProvider = (id: AiProviderId) => {
    onSettingsChange(removeProviderChanges(settings, id))
    setConnections((current) => ({ ...current, [id]: { ...current[id], model: '', apiKey: '', ...(id === 'grok' ? { grokUsage: 'api' as const } : {}) } }))
    if (id === 'grok') setBuildConnected(false)
    if (id === provider) { setModels([]); setStatus({ state: 'unknown', message: '', notice: '' }) }
    onReset()
  }

  const selectedModel = useMemo(() => models.find((candidate) => candidate.key === connection.model) ?? null, [connection.model, models])

  return {
    provider, definition, connection, connections, models, modelsLoading, status, isWeb, cloudInWeb,
    buildConnected, buildLogin, buildWaiting, selectedModel,
    persist, updateConnection, accessForRequest, chooseGrokUsage, startBuildLogin, signOutBuild, chooseProvider, loadModels,
    settings, onSettingsChange, cliState, cliBusy, cliWaiting, refreshCli, loginCli, setCliEnabled, removeProvider,
  }
}

/** One compact list of providers plus the connection form of the chosen one. */
export function AiProviderSettings({ ctl }: { ctl: AiProviderControl }) {
  const {
    provider, definition, connection, connections, models, modelsLoading, status, isWeb, cloudInWeb,
    buildConnected, buildLogin, buildWaiting, selectedModel,
    persist, updateConnection, chooseGrokUsage, startBuildLogin, signOutBuild, chooseProvider, loadModels,
    settings, onSettingsChange, cliState, cliBusy, cliWaiting, refreshCli, loginCli, setCliEnabled, removeProvider,
  } = ctl
  const isCli = isCliProvider(provider)
  // Without a system keyring the keys are only encoded in config.json: say so where they are typed.
  const [keysReadable, setKeysReadable] = useState(false)
  useEffect(() => {
    let open = true
    if (!isWeb) void window.fanotes.secretsEncrypted?.().then((encrypted) => { if (open) setKeysReadable(!encrypted) }).catch(() => undefined)
    return () => { open = false }
  }, [isWeb])
  return (
            <section className="lm-step ai-provider-step">
              <div className="lm-step-heading"><b>1</b><span><strong>Anbieter wählen</strong><small>Lokal oder Cloud · jederzeit wechselbar</small></span></div>
              <div className="ai-provider-list" role="listbox" aria-label="AI-Anbieter">
                {PROVIDERS.filter((entry) => !(isWeb && entry.kind === 'cli')).map((entry) => {
                  const own = connections[entry.id]
                  const chosen = provider === entry.id
                  const configured = isProviderConfigured(entry.id, settings)
                  const dot = chosen && !isCli ? status.state : configured ? 'saved' : 'unknown'
                  const detail = chosen && status.state === 'testing' ? uiText('Prüfe …', 'Checking …') : chosen && status.state === 'error' ? uiText('Fehler', 'Error') : chosen && status.state === 'idle' ? uiText('Kein Modell geladen', 'No model loaded') : entry.kind === 'cli' ? (configured ? uiText('Aktiv', 'On') : uiText('Abo', 'Subscription')) : own.model ? own.model : entry.kind === 'local' ? uiText('Lokal', 'Local') : 'Cloud'
                  return (
                    <button key={entry.id} type="button" role="option" aria-selected={chosen} className={chosen ? 'is-selected' : ''} onClick={() => chooseProvider(entry.id)} title={entry.description}>
                        <i className={`ai-dot is-${dot}`} aria-hidden="true" />
                        <strong>{entry.title}</strong>
                        <small>{detail}</small>
                    </button>
                  )
                })}
              </div>
              <div className="ai-connection-head"><span>{definition.icon}</span><div><strong>{getUiLanguage() === 'en' ? `Connect ${definition.title}` : `${definition.title} verbinden`}</strong><small>{definition.kind === 'local' ? 'Deine Notiz bleibt im lokalen Netzwerk.' : 'Die Notiz wird zur Verarbeitung an den gewählten Anbieter übertragen.'}</small></div></div>
              {isCli && (
                <>
                  <p className="ai-hint">{uiText('FaNotes nutzt dafür das offizielle Programm des Anbieters. Dort meldest du dich mit deinem eigenen Abo an. FaNotes liest und speichert keine Zugangsdaten, nur deine Auswahl.', 'FaNotes uses the provider’s official command line tool. You sign in there with your own subscription. FaNotes neither reads nor stores any login data, only your choice.')}</p>
                  <p className={`ai-status is-${!cliState ? 'unknown' : !cliState.installed ? 'error' : cliState.loggedIn ? 'ready' : 'idle'}`} role="status">
                    <i className={`ai-dot is-${!cliState ? 'unknown' : !cliState.installed ? 'error' : cliState.loggedIn ? 'ready' : 'idle'}`} aria-hidden="true" />
                    <span>{!cliState ? uiText('Prüfe …', 'Checking …') : !cliState.installed ? uiText('Nicht installiert', 'Not installed') : cliState.loggedIn ? uiText('Installiert · angemeldet', 'Installed · signed in') : cliState.loggedIn === false ? uiText('Installiert · nicht angemeldet', 'Installed · not signed in') : uiText('Installiert · Anmeldung unbekannt', 'Installed · sign-in unknown')}</span>
                  </p>
                  {cliState && !cliState.installed && <p className="ai-hint">{uiText('Installation', 'Install')}: <code>{cliState.install}</code></p>}
                  <div className="ai-build-actions">
                    {cliState?.installed && !cliState.loggedIn && <button type="button" className="secondary-button" onClick={() => void loginCli()}><LogIn size={14} /> {cliWaiting ? uiText('Warte auf die Anmeldung …', 'Waiting for sign-in …') : uiText('Anmelden', 'Sign in')}</button>}
                    {cliState && !cliState.installed && cliState.docs && <button type="button" className="secondary-button" onClick={() => void window.fanotes.openExternal(cliState.docs)}><ExternalLink size={14} /> {uiText('Anleitung', 'Guide')}</button>}
                    <button type="button" className="secondary-button" onClick={() => void refreshCli(provider)} disabled={cliBusy}>{cliBusy ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} {uiText('Erneut prüfen', 'Check again')}</button>
                    {cliState?.installed && <button type="button" className={enabledCliProviders(settings).includes(provider) ? 'secondary-button is-on' : 'secondary-button'} onClick={() => setCliEnabled(!enabledCliProviders(settings).includes(provider))}>{enabledCliProviders(settings).includes(provider) ? uiText('Wird verwendet', 'In use') : uiText('Verwenden', 'Use')}</button>}
                  </div>
                </>
              )}
              {!isCli && (
                <>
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
              {provider === 'lmstudio' && <p className="ai-hint">LM Studio auf dem PC: Developer, Server starten. Für andere Geräte, etwa das Tablet, „Im lokalen Netzwerk bereitstellen“ einschalten und hier die Adresse des PCs eintragen, zum Beispiel http://192.168.1.20:1234. Ein API-Token ist nur nötig, wenn LM Studio die Authentifizierung verlangt.</p>}
              {provider === 'opencode' && <label className="lm-field"><span>Benutzername <i>Standard: opencode</i></span><input value={connection.username ?? ''} autoComplete="username" onChange={(event) => updateConnection({ username: event.target.value })} onBlur={() => persist(connection)} /></label>}
              {!(provider === 'grok' && connection.grokUsage === 'build') && <label className="lm-field"><span>{provider === 'opencode' ? 'Server-Passwort' : definition.kind === 'cloud' ? 'API-Schlüssel' : 'API-Token'} <i>{definition.kind === 'local' ? 'optional' : cloudInWeb ? 'nur diese Sitzung' : keysReadable ? 'unverschlüsselt gespeichert' : 'geschützt gespeichert'}</i></span><div className="ai-secret-field"><KeyRound size={13} /><input type="password" value={connection.apiKey} autoComplete="off" placeholder={definition.kind === 'cloud' ? `${definition.title}-Schlüssel eingeben` : 'Nur bei aktivierter Authentifizierung'} onChange={(event) => updateConnection({ apiKey: event.target.value })} onBlur={() => { if (!cloudInWeb) persist(connection) }} /></div></label>}
              <div className="lm-model-row"><label className="lm-field"><span>Modell</span><select value={connection.model} disabled={modelsLoading || !models.length} onChange={(event) => updateConnection({ model: event.target.value }, true, !cloudInWeb)}><option value="">Modell auswählen …</option>{models.map((candidate) => <option key={candidate.key} value={candidate.key}>{candidate.loaded && definition.kind === 'local' ? '● ' : ''}{candidate.displayName}{candidate.vision ? ` · ${uiText('Bild', 'Image')}` : ''}</option>)}</select></label><button type="button" className="lm-refresh" onClick={() => void loadModels()} disabled={modelsLoading} title="Verbindung prüfen und Modelle laden" aria-label="Verbindung prüfen und Modelle laden">{modelsLoading ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}</button></div>
              {status.state !== 'unknown' && (
                <p className={`ai-status is-${status.state}`} role={status.state === 'error' ? 'alert' : 'status'}>
                  <i className={`ai-dot is-${status.state}`} aria-hidden="true" />
                  <span>{status.state === 'testing' ? 'Verbindung wird geprüft …' : status.state === 'error' ? status.message : status.state === 'idle' ? uiFormat('Verbunden · {p1} Modelle, keines geladen. Das gewählte Modell lädt bei der ersten Nutzung.', 'Connected · {p1} models, none loaded. The chosen model loads on first use.', { p1: status.count ?? 0 }) : definition.kind === 'local' && status.loaded !== undefined ? uiFormat('Verbunden · {p1} Modelle, {p2} geladen', 'Connected · {p1} models, {p2} loaded', { p1: status.count ?? 0, p2: status.loaded }) : uiFormat('Verbunden · {p1} Modelle', 'Connected · {p1} models', { p1: status.count ?? 0 })}</span>
                </p>
              )}
              {status.notice && <p className="ai-hint">{uiText(status.notice, 'The saved model no longer exists. Another one was chosen.')}</p>}
              {selectedModel && <div className="lm-model-card"><span className={selectedModel.loaded ? 'is-loaded' : ''} /><div><strong>{selectedModel.displayName}</strong><small>{modelMeta(selectedModel) || selectedModel.key}</small></div><b>{definition.kind === 'local' ? selectedModel.loaded ? 'bereit' : 'lädt bei Nutzung' : provider === 'grok' && connection.grokUsage === 'build' ? 'Abo' : 'API'}</b></div>}
              {keysReadable && <div className="ai-privacy-note" data-keys-readable><ShieldAlert size={14} /><span><strong>Schlüssel werden hier nicht verschlüsselt</strong><small>Auf diesem Gerät antwortet kein Schlüsselbund (zum Beispiel GNOME Keyring oder KWallet). FaNotes speichert API-Schlüssel darum lesbar in seiner Einstellungsdatei. Nur dein Benutzerkonto darf sie öffnen. Mit einem Schlüsselbund werden sie beim nächsten Speichern verschlüsselt.</small></span></div>}
              {cloudInWeb && <div className="ai-privacy-note"><ShieldCheck size={14} /><span><strong>Nicht im Browser gespeichert</strong><small>Der Schlüssel wird vom FaNotes-Server weder protokolliert noch gesichert und verlässt diesen AI-Dialog nach dem Schließen.</small></span></div>}
              {provider === 'opencode' && <div className="ai-privacy-note"><ShieldCheck size={14} /><span><strong>Sicherer Vorschau-Modus</strong><small>Shell-, Datei-, Web- und Agentenwerkzeuge sind deaktiviert; die temporäre OpenCode-Sitzung wird danach gelöscht.</small></span></div>}
                </>
              )}
              <ProviderOrder settings={settings} onSettingsChange={onSettingsChange} onRemove={removeProvider} onPick={chooseProvider} />
            </section>
  )
}

/** Connected providers in use order: the first is the default, the others are tried in turn when it fails. */
function ProviderOrder({ settings, onSettingsChange, onRemove, onPick }: {
  settings: AppSettings
  onSettingsChange: (changes: Partial<AppSettings>) => void
  onRemove: (id: AiProviderId) => void
  onPick: (id: AiProviderId) => void
}) {
  const order = orderedProviders(settings)
  const [confirming, setConfirming] = useState<AiProviderId | null>(null)
  if (!order.length) return null
  const title = (id: AiProviderId) => PROVIDERS.find((entry) => entry.id === id)?.title ?? id
  return (
    <div className="ai-order" role="group" aria-label={uiText('Reihenfolge der Anbieter', 'Provider order')}>
      <p className="ai-order-head"><strong>{uiText('Reihenfolge', 'Order')}</strong><small>{uiText('Fällt einer aus (Netz, Anmeldung, Limit, Serverfehler), antwortet der nächste.', 'If one fails (network, sign-in, limit, server error), the next one answers.')}</small></p>
      {order.map((id, index) => (
        <div className="ai-order-row" key={id} data-provider={id}>
          <button type="button" className="ai-order-name" onClick={() => onPick(id)}><b>{index + 1}</b><span>{title(id)}</span><small>{index === 0 ? uiText('Standard', 'Default') : uiText('Ersatz', 'Fallback')}</small></button>
          <button type="button" className={index === 0 ? 'icon-button is-on' : 'icon-button'} disabled={index === 0} onClick={() => onSettingsChange(moveProvider(settings, id, 0))} title={uiText('Als Standard festlegen', 'Make default')} aria-label={uiText('Als Standard festlegen', 'Make default')}><Star size={13} /></button>
          <button type="button" className="icon-button" disabled={index === 0} onClick={() => onSettingsChange(moveProvider(settings, id, index - 1))} title={uiText('Nach oben', 'Move up')} aria-label={uiText('Nach oben', 'Move up')}><ArrowUp size={13} /></button>
          <button type="button" className="icon-button" disabled={index === order.length - 1} onClick={() => onSettingsChange(moveProvider(settings, id, index + 1))} title={uiText('Nach unten', 'Move down')} aria-label={uiText('Nach unten', 'Move down')}><ArrowDown size={13} /></button>
          {confirming === id
            ? <button type="button" className="icon-button is-danger" onClick={() => { setConfirming(null); onRemove(id) }} onBlur={() => setConfirming(null)} autoFocus aria-label={uiText('Wirklich entfernen', 'Really remove')} title={uiText('Wirklich entfernen', 'Really remove')}><Trash2 size={13} /></button>
            : <button type="button" className="icon-button" onClick={() => setConfirming(id)} title={uiText('Anbieter entfernen', 'Remove provider')} aria-label={uiText('Anbieter entfernen', 'Remove provider')}><Trash2 size={13} /></button>}
        </div>
      ))}
    </div>
  )
}
