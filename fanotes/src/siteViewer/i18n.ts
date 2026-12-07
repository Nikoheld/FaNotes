// Strings of the viewer. The German text is the key (like the rest of the site); /i18n/viewer.<lang>.json maps it to
// en, fr and it. The page's own i18n script translates the static markup; this module translates what the code writes.
export type UiLanguage = 'de' | 'en' | 'fr' | 'it'

let catalog: Record<string, string> = {}
let language: UiLanguage = 'de'

export const uiLanguage = (): UiLanguage => language

export const loadCatalog = async (): Promise<void> => {
  const declared = document.documentElement.dataset.uiLanguage
  language = declared === 'en' || declared === 'fr' || declared === 'it' ? declared : 'de'
  if (language === 'de') return
  try {
    const response = await fetch(`/i18n/viewer.${language}.json`, { cache: 'force-cache' })
    if (response.ok) catalog = await response.json() as Record<string, string>
  } catch {
    catalog = {}
  }
}

export const t = (source: string, vars?: Record<string, string | number>): string => {
  const text = catalog[source] ?? source
  return vars ? text.replace(/\{(\w+)\}/gu, (_all, key: string) => String(vars[key] ?? '')) : text
}

export const locale = () => ({ de: 'de-CH', en: 'en-GB', fr: 'fr-CH', it: 'it-CH' })[language]
