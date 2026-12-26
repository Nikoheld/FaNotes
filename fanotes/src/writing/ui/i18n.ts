import { getUiLanguage, getUiLocale, uiSentence } from '../../i18n'
import type { ParagraphStyle } from '../model/types'

/** Texts of the writing mode's own interface in the language of the app. */
export const L = uiSentence
export const uiEnglish = () => getUiLanguage() === 'en'
export const styleName = (style: ParagraphStyle) => uiSentence(style.name.de, style.name.en)
const formatters = new Map<string, Intl.NumberFormat>()
/** Cached formatter: toLocaleString builds a new one per call, which is slow in long lists. */
export const formatNumber = (value: number) => {
  const locale = getUiLocale()
  let formatter = formatters.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale)
    formatters.set(locale, formatter)
  }
  return formatter.format(value)
}
