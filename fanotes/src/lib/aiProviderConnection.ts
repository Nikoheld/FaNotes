import type { AiConnection, AiProviderId, AppSettings } from '../types'

type AiConnectionSettings = Pick<AppSettings,
  'lmStudioModel' | 'ollamaModel' | 'openCodeModel' |
  'openAiModel' | 'openAiApiKey' | 'geminiModel' | 'geminiApiKey' |
  'anthropicModel' | 'anthropicApiKey' | 'grokModel' | 'grokApiKey' | 'grokBuildRefreshToken'> & Partial<Pick<AppSettings, 'aiCliProviders'>>

const filled = (value?: string) => typeof value === 'string' && value.trim() !== ''

/** A saved model or cloud key means the provider was connected. Default server addresses do not. */
export const hasConnectedAiProvider = (settings: AiConnectionSettings) => (
  filled(settings.lmStudioModel)
  || filled(settings.ollamaModel)
  || filled(settings.openCodeModel)
  || filled(settings.openAiModel)
  || filled(settings.openAiApiKey)
  || filled(settings.geminiModel)
  || filled(settings.geminiApiKey)
  || filled(settings.anthropicModel)
  || filled(settings.anthropicApiKey)
  || filled(settings.grokModel)
  || filled(settings.grokApiKey)
  || filled(settings.grokBuildRefreshToken)
  || filled(settings.aiCliProviders)
)

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  lmstudio: 'LM Studio', ollama: 'Ollama', openai: 'OpenAI', gemini: 'Gemini', anthropic: 'Anthropic', grok: 'Grok', opencode: 'OpenCode',
  claudecli: 'Claude (Abo)', codexcli: 'ChatGPT (Abo)', geminicli: 'Gemini (Abo)',
}

const isWebApp = () => typeof window !== 'undefined' && window.fanotes?.platform === 'web'

/** Subscription providers that use the vendor's own command line tool (Claude Code, Codex, Gemini CLI). */
export const CLI_PROVIDER_IDS: ReadonlyArray<AiProviderId> = ['claudecli', 'codexcli', 'geminicli']
export const isCliProvider = (provider: string): provider is 'claudecli' | 'codexcli' | 'geminicli' => (CLI_PROVIDER_IDS as ReadonlyArray<string>).includes(provider)
const ALL_PROVIDER_IDS: ReadonlyArray<AiProviderId> = ['lmstudio', 'ollama', 'openai', 'gemini', 'anthropic', 'grok', 'opencode', ...CLI_PROVIDER_IDS]
const idList = (value: string | undefined) => (value ?? '').split(',').map((entry) => entry.trim()).filter((entry): entry is AiProviderId => (ALL_PROVIDER_IDS as ReadonlyArray<string>).includes(entry))
export const enabledCliProviders = (settings: Pick<AppSettings, 'aiCliProviders'>) => idList(settings.aiCliProviders).filter(isCliProvider)

/** Has this provider been set up (a saved model or key, or a switched-on subscription CLI)? */
export const isProviderConfigured = (provider: AiProviderId, settings: AppSettings): boolean => {
  if (isCliProvider(provider)) return enabledCliProviders(settings).includes(provider)
  if (provider === 'lmstudio') return filled(settings.lmStudioModel)
  if (provider === 'ollama') return filled(settings.ollamaModel)
  if (provider === 'opencode') return filled(settings.openCodeModel)
  if (provider === 'openai') return filled(settings.openAiModel) || filled(settings.openAiApiKey)
  if (provider === 'gemini') return filled(settings.geminiModel) || filled(settings.geminiApiKey)
  if (provider === 'anthropic') return filled(settings.anthropicModel) || filled(settings.anthropicApiKey)
  return filled(settings.grokModel) || filled(settings.grokApiKey) || filled(settings.grokBuildRefreshToken)
}

/**
 * The configured providers in use order: the default first (the chosen `aiProvider`), then the saved order, then
 * any other configured one. Everything after the first is a fallback.
 */
export const orderedProviders = (settings: AppSettings): AiProviderId[] => {
  const configured = ALL_PROVIDER_IDS.filter((id) => isProviderConfigured(id, settings))
  const wanted = [settings.aiProvider, ...idList(settings.aiProviderOrder)]
  const ordered = [...new Set(wanted)].filter((id) => configured.includes(id))
  return [...ordered, ...configured.filter((id) => !ordered.includes(id))]
}

/** The saved order after moving a provider to a new place (`index` 0 makes it the default). */
export const moveProvider = (settings: AppSettings, provider: AiProviderId, index: number): Pick<AppSettings, 'aiProvider' | 'aiProviderOrder'> => {
  const rest = orderedProviders(settings).filter((id) => id !== provider)
  rest.splice(Math.max(0, Math.min(rest.length, index)), 0, provider)
  return { aiProvider: rest[0], aiProviderOrder: rest.join(',') }
}

/** Settings that forget one provider: model, key, login. It leaves the order and, when it was the default, the next one takes over. */
export const removeProviderChanges = (settings: AppSettings, provider: AiProviderId): Partial<AppSettings> => {
  const remaining = orderedProviders(settings).filter((id) => id !== provider)
  const cleared: Partial<AppSettings> =
    provider === 'lmstudio' ? { lmStudioModel: '', lmStudioApiToken: '' }
      : provider === 'ollama' ? { ollamaModel: '', ollamaApiToken: '' }
        : provider === 'opencode' ? { openCodeModel: '', openCodePassword: '' }
          : provider === 'openai' ? { openAiModel: '', openAiApiKey: '' }
            : provider === 'gemini' ? { geminiModel: '', geminiApiKey: '' }
              : provider === 'anthropic' ? { anthropicModel: '', anthropicApiKey: '' }
                : provider === 'grok' ? { grokModel: '', grokApiKey: '', grokUsage: 'api', grokBuildAccessToken: '', grokBuildRefreshToken: '', grokBuildExpiresAt: 0 }
                  : { aiCliProviders: enabledCliProviders(settings).filter((id) => id !== provider).join(',') }
  return { ...cleared, aiProviderOrder: remaining.join(','), ...(settings.aiProvider === provider ? { aiProvider: remaining[0] ?? 'lmstudio' } : {}) }
}

/** The saved connection of one provider, as the AI panel and "Answer with AI" send it. */
export const aiConnectionFromSettings = (provider: AiProviderId, settings: AppSettings): AiConnection => {
  if (isCliProvider(provider)) return { provider, baseUrl: '', model: 'default', apiKey: '' }
  if (provider === 'lmstudio') return { provider, baseUrl: settings.lmStudioBaseUrl, model: settings.lmStudioModel, apiKey: settings.lmStudioApiToken }
  if (provider === 'ollama') return { provider, baseUrl: settings.ollamaBaseUrl, model: settings.ollamaModel, apiKey: settings.ollamaApiToken }
  if (provider === 'openai') return { provider, baseUrl: '', model: settings.openAiModel, apiKey: settings.openAiApiKey }
  if (provider === 'gemini') return { provider, baseUrl: '', model: settings.geminiModel, apiKey: settings.geminiApiKey }
  if (provider === 'anthropic') return { provider, baseUrl: '', model: settings.anthropicModel, apiKey: settings.anthropicApiKey }
  if (provider === 'grok') return { provider, baseUrl: '', model: settings.grokModel, apiKey: settings.grokApiKey, grokUsage: settings.grokUsage === 'build' ? 'build' : 'api' }
  return { provider, baseUrl: settings.openCodeBaseUrl, model: settings.openCodeModel, apiKey: settings.openCodePassword, username: settings.openCodeUsername }
}

/**
 * The provider chosen in the AI settings, when it is connected and has a model.
 * "Answer with AI" only shows when this is not null.
 */
export const activeAiConnection = (settings: AppSettings): AiConnection | null => {
  if (!hasConnectedAiProvider(settings)) return null
  return defaultAiConnection(settings)
}

/** The connection of one provider when it is complete (model, and key where one is needed), else null. */
const usableConnection = (provider: AiProviderId, settings: AppSettings): AiConnection | null => {
  if (isCliProvider(provider)) return enabledCliProviders(settings).includes(provider) && !isWebApp() ? aiConnectionFromSettings(provider, settings) : null
  const connection = aiConnectionFromSettings(provider, settings)
  if (!filled(connection.model)) return null
  if (connection.provider === 'grok' && connection.grokUsage === 'build') return filled(settings.grokBuildRefreshToken) ? connection : null
  if (['openai', 'gemini', 'anthropic', 'grok'].includes(connection.provider) && !filled(connection.apiKey)) return null
  return connection
}

/** The default connection: the first configured provider in use order that is complete. */
export const defaultAiConnection = (settings: AppSettings): AiConnection | null => {
  for (const id of orderedProviders(settings)) {
    const connection = usableConnection(id, settings)
    if (connection) return connection
  }
  return null
}

/** The other complete providers in order. Sent with a request: the main process tries them when the first one fails. */
export const fallbackAiConnections = (settings: AppSettings, primary: AiConnection): AiConnection[] => orderedProviders(settings)
  .filter((id) => id !== primary.provider)
  .flatMap((id) => {
    const connection = usableConnection(id, settings)
    // Grok Build needs a fresh token per request; it is only the main provider.
    return connection && !(connection.provider === 'grok' && connection.grokUsage === 'build') ? [connection] : []
  })
