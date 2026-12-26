/**
 * Turns a raw file-system or Electron IPC error into a short message for the
 * user. The raw text carries absolute temp paths ("rename 'C:\Users\...tmp'")
 * and the channel name; neither helps anyone and neither is shown.
 */
const IPC_PREFIX = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/u

const CODE_MESSAGES: Record<string, string> = {
  EPERM: 'Die Datei ist schreibgeschützt oder gesperrt.',
  EACCES: 'Kein Zugriff auf die Datei.',
  EBUSY: 'Die Datei wird von einem anderen Programm verwendet.',
  ENOENT: 'Die Datei wurde nicht gefunden.',
  ENOSPC: 'Auf dem Datenträger ist kein Speicherplatz mehr frei.',
  ENOTDIR: 'Der Pfad verweist nicht auf einen Ordner.',
  EISDIR: 'Hier wird eine Datei erwartet, gefunden wurde ein Ordner.',
  EEXIST: 'Es gibt bereits eine Datei oder einen Ordner mit diesem Namen.',
  EROFS: 'Der Datenträger ist schreibgeschützt.',
  EMFILE: 'Zu viele Dateien sind gleichzeitig geöffnet. Schließe andere Programme und versuche es erneut.',
  ENAMETOOLONG: 'Der Name oder Pfad ist zu lang.',
  ENOTEMPTY: 'Der Ordner ist nicht leer.',
  EXDEV: 'Die Datei liegt auf einem anderen Datenträger und kann nicht verschoben werden.',
  EIO: 'Der Datenträger meldet einen Lesefehler.',
  ETIMEDOUT: 'Der Datenträger oder das Netzwerk antwortet nicht.',
  ENETUNREACH: 'Das Netzwerk ist nicht erreichbar.',
  EHOSTUNREACH: 'Das Netzwerk ist nicht erreichbar.',
  ECONNREFUSED: 'Die Verbindung wurde abgelehnt.',
}
const CODE_PATTERN = new RegExp(`\\b(${Object.keys(CODE_MESSAGES).join('|')})\\b`, 'u')

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : typeof error === 'string' ? error : '')

export const fileErrorCode = (error: unknown): string | null => {
  const match = CODE_PATTERN.exec(messageOf(error))
  return match ? match[1] : null
}

/** A path or an errno that must never reach the user. */
const TECHNICAL = /[A-Za-z]:\\|(?:^|[\s"'“„(])[A-Za-z]:\/|(?:^|[\s"'“„(])\/[\w.-]+|\bE[A-Z]{3,}\b|\.tmp\b|\bat\s+\S+\s+\(|\bnode:|\.(?:cjs|mjs|js|tsx?):\d+/u
/** Typical English runtime texts ("Failed to fetch", "TypeError: ...", "Unexpected token"). */
const ENGLISH_RUNTIME = /^(?:[A-Za-z]*Error\b|Failed to\b|Unexpected\b|Cannot\b|Network\b|Load failed|fetch failed|undefined\b|null\b|Request\b|Invalid\b|The \w+)|\b(?:is not a function|is not defined|of undefined|of null|is not iterable|not a valid|ECONN\w*|timed out)\b/u
/** Words and letters that only the app's own German texts contain. */
const GERMAN = /[äöüÄÖÜß]|\b(?:der|die|das|den|dem|und|oder|nicht|kein|keine|wurde|konnte|konnten|bitte|ist|sind|wird|mit|für|auf|Datei|Ordner|Notiz|Vault|Verbindung|fehlgeschlagen|Fehler)\b/u

/** Common English words of runtime and library errors; a text with these and no German marker is not ours. */
const ENGLISH_WORDS = /\b(?:the|is|are|was|were|failed|error|cannot|could|not|unable|to|of|from|invalid|unexpected|network|request|permission|denied|found|exist|exists|open|read|write|reading|writing|response|server|timeout|aborted|refused|reset)\b/iu

/**
 * Whether `text` is one of the app's own German sentences without paths or error codes.
 * A short German sentence without a marker word ("Passwort falsch.") still passes as long as it is not English.
 */
export const isUserFacingGerman = (text: string): boolean =>
  !TECHNICAL.test(text) && !ENGLISH_RUNTIME.test(text) && (GERMAN.test(text) || (/\s/u.test(text) && !ENGLISH_WORDS.test(text)))

/** A localizable German message, or `fallback` when the error is not a known file error. */
export const friendlyFileError = (error: unknown, fallback: string): string => {
  const code = fileErrorCode(error)
  if (code) return CODE_MESSAGES[code]
  const stripped = messageOf(error).replace(IPC_PREFIX, '').trim()
  // Only the app's own German texts pass; English runtime texts, paths and errnos give way to the fallback.
  return stripped && isUserFacingGerman(stripped) ? stripped : fallback
}

/** Errors of the JavaScript runtime and the browser, in no language of the app. */
const RUNTIME_ERROR = /^(?:Uncaught\b|[A-Z][A-Za-z]*(?:Error|Exception):)|^(?:Failed to fetch|fetch failed|Load failed|NetworkError\b|Unexpected (?:token|end)\b|Cannot read propert|undefined\b|null\b)|\b(?:is not a function|is not defined|is not iterable|of undefined|of null)\b/u

/**
 * The text of an error for a dialog or a row: a sentence, never a channel name, a path or an error code. Unlike
 * `friendlyFileError` a sentence in the language of the app passes as well; anything technical gives way to `fallback`,
 * which says what did not work.
 */
export const readableError = (error: unknown, fallback: string): string => {
  const raw = messageOf(error)
  const text = raw.replace(IPC_PREFIX, '').trim()
  const code = fileErrorCode(text)
  if (code) return CODE_MESSAGES[code]
  if (!text || TECHNICAL.test(text) || RUNTIME_ERROR.test(text)) return fallback
  // What comes from the main process is German; an English text from there is one of Node or a library.
  return IPC_PREFIX.test(raw) && !isUserFacingGerman(text) ? fallback : text
}

/** For toasts that receive an already-built message string. */
export const sanitizeToastMessage = (message: string): string => {
  if (IPC_PREFIX.test(message) || CODE_PATTERN.test(message) || ENGLISH_RUNTIME.test(message.trim()) || (TECHNICAL.test(message) && !GERMAN.test(message))) {
    return friendlyFileError(message, 'Die Aktion ist fehlgeschlagen.')
  }
  return message.replace(/(?<![\w.])(?:[A-Za-z]:[\\/]|\/)(?:[^\\/\s“”„"']+[\\/])*([^\\/\s“”„"'.,;:]+)/gu, '$1')
}

/**
 * Vault startup failures: a German sentence that says what to do. A missing or
 * wrong folder gets the vault-specific text instead of the generic file text.
 */
export const friendlyVaultError = (error: unknown): string => {
  const code = fileErrorCode(error)
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'Der Vault-Ordner wurde nicht gefunden.'
  if (code === 'EACCES' || code === 'EPERM') return 'Kein Zugriff auf den Vault-Ordner.'
  return friendlyFileError(error, 'Der Vault ist nicht erreichbar.')
}

/** Fatal startup screen: a German summary, and the technical text (without IPC prefix) only for a collapsible "Details". */
export const describeStartupFailure = (raw: string): { summary: string; details: string | null } => {
  const summary = friendlyFileError(raw, 'FaNotes konnte nicht gestartet werden.')
  const stripped = raw.replace(IPC_PREFIX, '').trim()
  return { summary, details: stripped && stripped !== summary ? stripped.slice(0, 600) : null }
}

/** "file.js:12" from an ErrorEvent source (base name only), so reports can group errors by place. */
export const errorLocation = (filename: unknown, line: unknown): string | undefined => {
  const base = typeof filename === 'string' ? filename.split(/[\\/]/u).pop()?.split('?')[0] ?? '' : ''
  if (!/^[A-Za-z0-9_.-]{1,60}\.m?js$/u.test(base)) return undefined
  return `${base}:${Number.isInteger(line) && Number(line) > 0 ? Number(line) : 0}`
}
