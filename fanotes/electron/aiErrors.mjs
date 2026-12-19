// One error type for every AI provider. `code` is stable and machine-readable
// (see AiErrorCode in src/types.ts); `message` is a static German sentence the
// UI translates through resources/i18n/en.json. Both language texts live here
// so scripts/check-ai-providers.cjs can verify the English catalog has them.
//
// Messages never contain keys, tokens, notes or model names.

export const AI_PROVIDER_LABELS = Object.freeze({
  lmstudio: 'LM Studio', ollama: 'Ollama', openai: 'OpenAI', gemini: 'Gemini', anthropic: 'Anthropic', grok: 'Grok', opencode: 'OpenCode',
  claudecli: 'Claude (Abo)', codexcli: 'ChatGPT (Abo)', geminicli: 'Gemini (Abo)',
})
export const LOCAL_AI_PROVIDERS = Object.freeze(['lmstudio', 'ollama', 'opencode'])

/**
 * Text per code. `default` fits every provider; `local` and `lmstudio` replace
 * it where the advice differs (a local server can be switched on, a cloud key
 * can be wrong).
 */
export const AI_ERROR_TEXTS = Object.freeze({
  unreachable: {
    default: { de: 'Der Anbieter ist nicht erreichbar. Prüfe die Internetverbindung und versuche es noch einmal.', en: 'The provider cannot be reached. Check your internet connection and try again.' },
    local: { de: 'Der lokale Server läuft nicht oder ist unter dieser Adresse nicht erreichbar. Starte ihn und prüfe Adresse und Port.', en: 'The local server is not running or cannot be reached at this address. Start it and check the address and port.' },
    lmstudio: { de: 'LM Studio läuft nicht oder ist unter dieser Adresse nicht erreichbar. Starte den LM-Studio-Server (Developer, Status: Running) und prüfe Adresse und Port.', en: 'LM Studio is not running or cannot be reached at this address. Start the LM Studio server (Developer, status: Running) and check the address and port.' },
  },
  unauthorized: {
    default: { de: 'Der Anbieter lehnt den API-Schlüssel ab. Prüfe den Schlüssel und seine Berechtigungen.', en: 'The provider rejects the API key. Check the key and its permissions.' },
    local: { de: 'Der Server verlangt eine Anmeldung oder lehnt Token oder Passwort ab. Prüfe die Zugangsdaten.', en: 'The server requires a login or rejects the token or password. Check the credentials.' },
    lmstudio: { de: 'LM Studio hat den API-Token abgelehnt. Trage den Token aus LM Studio (Developer, Server-Einstellungen) ein oder schalte die Authentifizierung dort aus.', en: 'LM Studio rejected the API token. Enter the token from LM Studio (Developer, server settings) or turn authentication off there.' },
  },
  noCredit: { default: { de: 'Beim Anbieter ist kein Guthaben oder Kontingent mehr verfügbar. Prüfe Abrechnung und Limits im Konto des Anbieters.', en: 'The provider has no credit or quota left. Check billing and limits in your provider account.' } },
  rateLimit: { default: { de: 'Der Anbieter hat zu viele Anfragen erhalten. Warte einen Moment und versuche es noch einmal.', en: 'The provider received too many requests. Wait a moment and try again.' } },
  serverError: { default: { de: 'Der Anbieter meldet einen Serverfehler. Versuche es später noch einmal.', en: 'The provider reports a server error. Try again later.' } },
  modelMissing: { default: { de: 'Das gewählte Modell gibt es beim Anbieter nicht (mehr) oder dein Zugang darf es nicht nutzen. Lade die Modellliste neu und wähle ein anderes Modell.', en: 'The provider does not have the selected model (any more) or your access is not allowed to use it. Reload the model list and choose another model.' } },
  noModel: {
    default: { de: 'Auf dem Server ist kein Modell geladen. Lade ein Modell und versuche es noch einmal.', en: 'No model is loaded on the server. Load a model and try again.' },
    lmstudio: { de: 'In LM Studio ist kein Modell geladen. Lade ein Modell in LM Studio oder aktiviere dort „Just-in-Time-Laden“.', en: 'No model is loaded in LM Studio. Load a model in LM Studio or turn on “Just-in-time loading” there.' },
  },
  loadFailed: { default: { de: 'Der Server konnte das Modell nicht laden. Prüfe, ob genug Arbeitsspeicher frei ist.', en: 'The server could not load the model. Check that enough memory is free.' } },
  timeout: { default: { de: 'Der Anbieter hat nicht rechtzeitig geantwortet. Ein lokales Modell lädt eventuell noch; versuche es später noch einmal.', en: 'The provider did not respond in time. A local model may still be loading; try again later.' } },
  stalled: { default: { de: 'Der Anbieter hat die Antwort mittendrin abgebrochen. Versuche es noch einmal.', en: 'The provider broke off the answer midway. Try again.' } },
  cancelled: { default: { de: 'Die Anfrage wurde abgebrochen.', en: 'The request was cancelled.' } },
  contextTooLong: { default: { de: 'Die Notiz ist länger als der Kontext des Modells. Wähle ein Modell mit größerem Kontext, erhöhe dort die Kontextlänge oder bearbeite einen kleineren Teil.', en: 'The note is longer than the model’s context. Choose a model with a larger context, raise the context length there, or process a smaller part.' } },
  notVision: { default: { de: 'Das gewählte Modell kann keine Bilder lesen. Wähle ein Modell mit Bildunterstützung (Vision) oder markiere Text statt Handschrift.', en: 'The selected model cannot read images. Choose a model with image support (vision) or select text instead of handwriting.' } },
  badImage: { default: { de: 'Das Bild ist zu groß oder unlesbar und wurde nicht gesendet. Wähle einen kleineren Bereich.', en: 'The picture is too large or unreadable and was not sent. Select a smaller area.' } },
  badResponse: { default: { de: 'Der Anbieter hat keine gültige Antwort geliefert.', en: 'The provider did not return a valid response.' } },
  empty: { default: { de: 'Der Anbieter hat keine Antwort geliefert.', en: 'The provider did not return an answer.' } },
  reasoningOnly: { default: { de: 'Das Modell hat seine ganze Antwortlänge zum Nachdenken verbraucht. Wähle ein Modell ohne langes Nachdenken oder erhöhe dort das Token-Limit.', en: 'The model used its whole answer length for thinking. Choose a model without long thinking or raise its token limit.' } },
  truncated: { default: { de: 'Die Antwort wurde am Token-Limit abgeschnitten und ist unvollständig. Bearbeite einen kleineren Teil oder wähle ein Modell mit längerer Ausgabe.', en: 'The answer was cut off at the token limit and is incomplete. Process a smaller part or choose a model with longer output.' } },
  tooBig: { default: { de: 'Die Antwort des Anbieters ist unerwartet groß.', en: 'The provider’s response is unexpectedly large.' } },
  noModels: {
    default: { de: 'Der Anbieter ist erreichbar, aber es wurde kein Sprachmodell gefunden.', en: 'The provider is reachable, but no language model was found.' },
    local: { de: 'Der Server ist erreichbar, aber es wurde kein Sprachmodell gefunden. Lade zuerst ein Modell herunter.', en: 'The server is reachable, but no language model was found. Download a model first.' },
    lmstudio: { de: 'LM Studio ist erreichbar, aber es wurde kein Sprachmodell gefunden. Lade zuerst ein LLM in LM Studio herunter.', en: 'LM Studio is reachable, but no language model was found. First, download an LLM in LM Studio.' },
  },
  badUrl: {
    default: { de: 'Gib eine vollständige Server-Adresse wie http://127.0.0.1:1234 ein.', en: 'Enter a full server address such as http://127.0.0.1:1234.' },
    lmstudio: { de: 'Gib eine vollständige LM-Studio-Adresse wie http://127.0.0.1:1234 ein.', en: 'Enter a full LM Studio address such as http://127.0.0.1:1234.' },
  },
  cliMissing: { default: { de: 'Das Programm dieses Anbieters ist nicht installiert. Installiere es und melde dich dort an.', en: 'The provider’s command line tool is not installed. Install it and sign in there.' } },
  cliLoggedOut: { default: { de: 'Du bist bei diesem Anbieter nicht angemeldet. Klicke bei den AI-Anbietern auf „Anmelden“.', en: 'You are not signed in with this provider. Click “Sign in” in the AI providers.' } },
  cliUntrusted: { default: { de: 'Die Gemini CLI startet nicht, weil sie dem Arbeitsordner von FaNotes nicht vertraut. Aktualisiere die Gemini CLI und versuche es noch einmal.', en: 'The Gemini CLI does not start because it does not trust FaNotes’ working folder. Update the Gemini CLI and try again.' } },
  cliFailed: { default: { de: 'Das Programm dieses Anbieters hat die Anfrage nicht beantwortet. Prüfe, ob es sich im Terminal starten lässt.', en: 'The provider’s command line tool did not answer the request. Check that it starts in a terminal.' } },
  http: { default: { de: 'Der Anbieter hat die Anfrage abgelehnt.', en: 'The provider rejected the request.' } },
})

export function aiErrorText(code, provider, language = 'de') {
  const entry = AI_ERROR_TEXTS[code] ?? AI_ERROR_TEXTS.http
  const variant = entry[provider] ?? (LOCAL_AI_PROVIDERS.includes(provider) ? entry.local : undefined) ?? entry.default
  return variant[language]
}

export class AiError extends Error {
  constructor(code, provider = '', status = 0, detail = '') {
    super(aiErrorText(code, provider))
    this.name = 'AiError'
    this.code = code
    this.provider = provider
    this.status = status
    /** Server's own message, trimmed, for the UI to show under the sentence. Secrets removed by the caller. */
    this.detail = String(detail ?? '').slice(0, 400)
  }
}

/** Every German and English sentence, for the i18n check. */
export function allAiErrorTexts() {
  const pairs = []
  for (const entry of Object.values(AI_ERROR_TEXTS)) for (const variant of Object.values(entry)) pairs.push([variant.de, variant.en])
  return pairs
}

/**
 * Maps an HTTP failure to a code. `detail` is the server's message text.
 * `retryable` codes (rateLimit, serverError) are retried before this is shown.
 */
export function classifyHttpFailure(status, detail, { hadImage = false } = {}) {
  const text = String(detail ?? '').toLowerCase()
  if (status === 401 || status === 403) {
    if (/(billing|credit|quota|payment|insufficient|exceeded your current)/u.test(text)) return 'noCredit'
    return 'unauthorized'
  }
  if (status === 402 || /(insufficient[_ ]quota|exceeded your current quota|credit balance|out of credits?|billing|payment required|resource_exhausted.*quota|quota exceeded)/u.test(text)) return 'noCredit'
  if (/(context[_ ]length|context window|n_ctx|exceeds the (?:available )?context|prompt is too long|input is too long|maximum number of tokens|input token count|too many tokens|tokens to keep|reduce the length)/u.test(text)) return 'contextTooLong'
  if (hadImage && /(image|vision|multimodal|mmproj|modalit)/u.test(text)) return 'notVision'
  if (/no models? (?:are |is )?loaded|no model is currently loaded|model is not loaded/u.test(text)) return 'noModel'
  if (/failed to load|error loading model|insufficient (?:system )?(?:memory|resources)|not enough memory|requires more system memory/u.test(text)) return 'loadFailed'
  if (status === 429 || /rate[_ ]limit|too many requests/u.test(text)) return 'rateLimit'
  if (status === 404 || /model[^.]*(?:not found|does not exist|unknown|cannot be found|not supported)|(?:not found|unknown)[^.]*model/u.test(text)) return 'modelMissing'
  if (status >= 500 || status === 529) return 'serverError'
  return 'http'
}

export const isRetryableCode = (code) => code === 'rateLimit' || code === 'serverError'

/** Removes the key from text that might echo it back. */
export function scrubSecret(text, secret) {
  const value = String(text ?? '')
  return secret && secret.length >= 6 ? value.split(secret).join('***') : value
}
