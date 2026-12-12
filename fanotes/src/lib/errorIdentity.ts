// Which error message was shown, without the message. A shown sentence can hold note names and paths, so neither it
// nor a hash of it may leave the device. Instead it is looked up among the app's own sentences (the translation
// catalog and the sentence templates with placeholders), and only which one it was is kept: the hash of the app's own
// German source text, the same for everybody. A sentence that is not in there is identified by its error code and the
// place in the app bundle that showed it.
import { hashText } from './diagnostics.mjs'
import { getUiLanguage, type UiLanguage } from '../i18n'
import { UI_TEMPLATE_RULES } from './uiTemplates'

type Template = { source: string; parts: string[]; weight: number }
type Index = { exact: Map<string, string>; templates: Template[]; prefixes: string[] }

/** A sentence shorter than this is no proof of anything (it could be part of a note name). */
const MIN_LITERAL = 12
const PLACEHOLDER = /\{[a-z]+\d*\}/u

const CATALOGS: Record<Exclude<UiLanguage, 'de'>, () => Promise<{ default: unknown }>> = {
  en: () => import('../../resources/i18n/en.json'),
  fr: () => import('../../resources/i18n/fr.json'),
  it: () => import('../../resources/i18n/it.json'),
}

const templateOf = (shown: string, source: string): Template | null => {
  const parts = shown.split(PLACEHOLDER)
  const weight = parts.reduce((sum, part) => sum + part.trim().length, 0)
  return weight >= MIN_LITERAL ? { source, parts, weight } : null
}

/** `catalog`: German source -> shown text. `german`: the German sources themselves are shown, too. */
export const buildErrorIndex = (catalog: Record<string, string>, rules: ReadonlyArray<readonly [string, string]> = UI_TEMPLATE_RULES as never): Index => {
  const exact = new Map<string, string>()
  const templates: Template[] = []
  const add = (shown: string, source: string) => {
    if (PLACEHOLDER.test(shown)) {
      const template = templateOf(shown, source)
      if (template) templates.push(template)
    } else if (!exact.has(shown)) exact.set(shown, source)
  }
  for (const [source, shown] of Object.entries(catalog)) { add(source, source); add(shown, source) }
  for (const [source, english] of rules) { add(source, source); add(english, source) }
  templates.sort((left, right) => right.weight - left.weight)
  const prefixes = [...exact.keys()].filter((text) => text.length >= MIN_LITERAL).sort((left, right) => right.length - left.length)
  return { exact, templates, prefixes }
}

/** The whole message is this template: every literal part in order, the first and the last at the ends. */
const fits = (message: string, parts: string[]) => {
  const first = parts[0]
  const last = parts[parts.length - 1]
  if (!message.startsWith(first) || !message.endsWith(last) || message.length < first.length + last.length) return false
  let at = first.length
  const end = message.length - last.length
  for (const part of parts.slice(1, -1)) {
    if (!part) continue
    const found = message.indexOf(part, at)
    if (found < 0 || found + part.length > end) return false
    at = found + part.length
  }
  return true
}

/** The German source text of the app's own sentence that `message` is, or ''. */
export const sourceOfMessage = (message: string, index: Index): string => {
  const text = message.trim()
  const known = index.exact.get(text)
  if (known !== undefined) return known
  const template = index.templates.find((item) => fits(text, item.parts))
  if (template) return template.source
  // "The app's sentence. And the detail that came with the error."
  const prefix = index.prefixes.find((item) => text.startsWith(item) && /^(?:[\s:(]|$)/u.test(text.slice(item.length)))
  return prefix ? index.exact.get(prefix)! : ''
}

let loaded: { language: UiLanguage; index: Promise<Index> } | null = null
const indexForLanguage = () => {
  const language = getUiLanguage()
  if (loaded?.language !== language) {
    // German has no catalog of its own; the English one lists every German source.
    const index = CATALOGS[language === 'de' ? 'en' : language]().then((module) => buildErrorIndex(module.default as Record<string, string>))
    loaded = { language, index }
    index.catch(() => { if (loaded?.index === index) loaded = null })
  }
  return loaded!.index
}

/** The hash of the app sentence `message` came from (12 hex), or '' when it is not one of them. */
export const templateHashOf = async (message: string): Promise<string> => {
  try {
    const source = sourceOfMessage(message, await indexForLanguage())
    return source ? hashText(source) : ''
  } catch {
    return ''
  }
}
