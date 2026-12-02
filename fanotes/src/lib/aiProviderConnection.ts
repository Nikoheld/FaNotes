import type { AiConnection, AiProviderId, AppSettings } from '../types'

type AiConnectionSettings = Pick<AppSettings,
  'lmStudioModel' | 'ollamaModel' | 'openCodeModel' |
  'openAiModel' | 'openAiApiKey' | 'geminiModel' | 'geminiApiKey' |
  'anthropicModel' | 'anthropicApiKey' | 'grokModel' | 'grokApiKey' | 'grokBuildRefreshToken'>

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
)

/** The saved connection of one provider, as the AI panel and "Answer with AI" send it. */
export const aiConnectionFromSettings = (provider: AiProviderId, settings: AppSettings): AiConnection => {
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
  const connection = aiConnectionFromSettings(settings.aiProvider, settings)
  if (!filled(connection.model)) return null
  if (connection.provider === 'grok' && connection.grokUsage === 'build') return filled(settings.grokBuildRefreshToken) ? connection : null
  if (['openai', 'gemini', 'anthropic', 'grok'].includes(connection.provider) && !filled(connection.apiKey)) return null
  return connection
}
