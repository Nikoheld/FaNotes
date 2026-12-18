/**
 * Runs one request against the connected AI provider and streams the text back.
 * This is the single place the action flow talks to a provider; it uses the desktop `aiRun` channel.
 * When the shared provider interface lands, only `startAiRun` changes.
 */

import type { AiConnection, AppSettings } from '../../types'
import { activeAiConnection } from '../aiProviderConnection'
import { uiText } from '../../i18n'

export type AiRunRequest = {
  connection: AiConnection
  system: string
  prompt: string
  imageDataUrl?: string
  maxTokens: number
  temperature: number
  /** Other connected providers: the main process tries them when the first one fails for network, login, rate-limit or 5xx reasons. */
  fallbacks?: AiConnection[]
}
export type AiRunResult = { text: string; model: string; provider: string; fallbackFrom?: string; truncated: boolean; stats: { inputTokens?: number; outputTokens?: number } }
export type AiRunHandle = { cancel: () => void; done: Promise<AiRunResult> }
/** `loading`: the model is being loaded; `retrying`: waiting after a rate limit; `generating`: text is arriving. */
export type AiRunStatus = 'loading' | 'retrying' | 'generating'

export const aiRunSupported = () => typeof window !== 'undefined' && typeof window.fanotes?.aiChat === 'function' && typeof window.fanotes?.onAiStream === 'function'

let counter = 0

/**
 * Starts a streaming request through the shared provider interface (aiChat / onAiStream / aiCancel).
 * `onText` gets everything visible so far each time it grows. Cancel rejects `done` with an AbortError.
 */
export const startAiRun = (request: AiRunRequest, onText: (text: string) => void, onStatus?: (status: AiRunStatus) => void): AiRunHandle => {
  const api = window.fanotes
  if (!aiRunSupported()) return { cancel: () => undefined, done: Promise.reject(new Error(uiText('Die AI-Aktionen gibt es nur in der Desktop-App.', 'AI actions are only available in the desktop app.'))) }
  counter += 1
  const requestId = `act-${Date.now().toString(36)}-${counter}`
  let cancelled = false
  const aborted = () => { const error = new Error('aborted'); error.name = 'AbortError'; return error }
  const off = api.onAiStream?.((event) => {
    if (event.requestId !== requestId || cancelled) return
    if (event.kind === 'text' && typeof event.text === 'string') onText(event.text)
    else if (event.kind === 'status' && event.status) onStatus?.(event.status)
  }) ?? (() => undefined)
  const done = api.aiChat!({
    connection: request.connection,
    messages: [{ role: 'system', content: request.system }, { role: 'user', content: request.prompt, ...(request.imageDataUrl ? { images: [request.imageDataUrl] } : {}) }],
    maxTokens: request.maxTokens,
    temperature: request.temperature,
    ...(request.fallbacks?.length ? { fallbacks: request.fallbacks } : {}),
    requestId,
  }).then((result) => {
    if (cancelled) throw aborted()
    return { text: result.text, model: result.model, provider: result.provider, ...(result.fallbackFrom ? { fallbackFrom: result.fallbackFrom } : {}), truncated: result.truncated, stats: result.stats }
  }, (error: unknown) => {
    if (cancelled) throw aborted()
    throw new Error(readableError(error))
  }).finally(() => off())
  return { cancel: () => { cancelled = true; void api.aiCancel?.(requestId); off() }, done }
}

export const readableError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/u, '') || uiText('Die AI-Anfrage ist fehlgeschlagen.', 'The AI request failed.')
}

/** The connected provider, with a fresh Grok Build token when that login is used. */
export const resolveConnection = async (settings: AppSettings, onSettingsChange: (changes: Partial<AppSettings>) => void): Promise<AiConnection> => {
  const connection = activeAiConnection(settings)
  if (!connection) throw new Error(uiText('Verbinde zuerst einen AI-Anbieter und wähle ein Modell.', 'Connect an AI provider and choose a model first.'))
  if (connection.provider !== 'grok' || connection.grokUsage !== 'build') return connection
  if (window.fanotes.platform === 'web' || !window.fanotes.grokBuild) throw new Error(uiText('Grok Build verbindest du in der Desktop-App.', 'Connect Grok Build in the desktop app.'))
  const session = await window.fanotes.grokBuild({ action: 'refresh', refreshToken: settings.grokBuildRefreshToken, accessToken: settings.grokBuildAccessToken, expiresAt: settings.grokBuildExpiresAt })
  if (!session?.accessToken) throw new Error(uiText('Melde dich zuerst bei Grok Build an.', 'Sign in to Grok Build first.'))
  if (session.rotated) onSettingsChange({ grokUsage: 'build', grokBuildAccessToken: session.accessToken, grokBuildRefreshToken: session.refreshToken ?? '', grokBuildExpiresAt: session.expiresAt ?? 0 })
  return { ...connection, apiKey: session.accessToken, grokUsage: 'build' }
}
