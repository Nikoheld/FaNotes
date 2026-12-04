const languages = navigator.languages?.length ? navigator.languages : [navigator.language]
let preference = 'system'
try { preference = localStorage.getItem('fanotes.uiLanguage') || 'system' } catch {}
const SHIPPED = ['de', 'en', 'fr', 'it']
const systemLanguage = (() => {
  if (languages.some((language) => /^de(?:[-_]|$)/iu.test(language || ''))) return 'de'
  for (const language of languages) {
    const match = /^(de|en|fr|it)(?:[-_]|$)/iu.exec(language || '')
    if (match) return match[1].toLowerCase()
  }
  return 'en'
})()
const language = SHIPPED.includes(preference) ? preference : systemLanguage
const english = language !== 'de'
document.documentElement.lang = language === 'en' ? 'en' : `${language}-CH`
document.querySelector('link[rel="manifest"]')?.setAttribute('href', language === 'en' ? './manifest.en.webmanifest' : './manifest.webmanifest')
if (english) {
  const description = document.querySelector('meta[name="description"]')
  if (description) description.setAttribute('content', 'FaNotes Web – Markdown, handwriting, mathematics, and worksheets directly in your browser.')
  const status = document.querySelector('[data-boot-status]')
  if (status) status.textContent = 'Opening workspace'
}
