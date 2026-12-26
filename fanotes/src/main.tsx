import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/dm-sans/latin-400.css'
import '@fontsource/dm-sans/latin-600.css'
import './styles.css'
import './touch.css'
import './motion.css'
import './themeControls.css'
import App from './App'
import SubjectBookPopout from './SubjectBookPopout'
import { subjectBookPopoutPath } from './lib/subjectBook'
import { notePopoutId } from './lib/notePopout'
import { initializeUiLocalization, translateUiText } from './i18n'
import type { BootstrapData } from './types'
import { installTouchInput } from './lib/touchInput'
import { installExitMotion } from './lib/motion'
import { installKeepRemembered } from './lib/keepRemembered'
import { installAccessBar } from './lib/audit/accessBar'
import { installAuditClient } from './lib/audit/client'

// Its own chunk: the main window never needs it.
const NotePopoutWindow = lazy(() => import('./NotePopoutWindow'))

installTouchInput()
installExitMotion()
if (window.fanotes?.rememberedWritten) installKeepRemembered(window, () => window.fanotes.rememberedWritten?.())

const notePopoutWindow = Boolean(window.fanotes?.notePopout && notePopoutId(window.location.hash))
installAuditClient({ mainWindow: !notePopoutWindow && !subjectBookPopoutPath(window.location.hash) })

// A subject-book pop-out window renders only the book: the full App there ran a second sync engine and settings
// and workspace writers next to the main window (QA D-5).
const renderApp = (startupBootstrap?: Promise<BootstrapData>) => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {notePopoutWindow
      ? <Suspense fallback={null}><NotePopoutWindow /></Suspense>
      : startupBootstrap && subjectBookPopoutPath(window.location.hash)
        ? <SubjectBookPopout startupBootstrap={startupBootstrap} />
        : <App startupBootstrap={startupBootstrap} />}
  </StrictMode>,
)

if (!window.requestIdleCallback) {
  window.requestIdleCallback = (callback) => window.setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 8 }), 1)
  window.cancelIdleCallback = (handle) => window.clearTimeout(handle)
}

const registerWebApp = () => {
  document.documentElement.dataset.runtime = 'web'
  window.setTimeout(() => {
    try {
      if (sessionStorage.getItem('fanotes-analytics-web-app-session-v1') === '1') return
      sessionStorage.setItem('fanotes-analytics-web-app-session-v1', '1')
    } catch {
      // Private modes can deny session storage. No persistent identifier is
      // required for this anonymous, daily aggregate.
    }
    void fetch('/api/v1/analytics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'web_app_open' }),
      credentials: 'omit',
      cache: 'no-store',
      keepalive: true,
    }).catch(() => undefined)
  }, 1200)
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const register = () => { void navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => undefined) }
    if (document.readyState === 'complete') register()
    else window.addEventListener('load', register, { once: true })
  }
}

// A note's own window gets everything from the main window: it neither starts the vault nor reads the settings file.
const desktopBootstrap = notePopoutWindow ? undefined : window.fanotes?.bootstrap()
// Attach a rejection handler immediately: localization may still be loading
// when a damaged config rejects. App awaits the original promise and renders
// the localized fatal screen, while the browser never reports a transient
// unhandled rejection.
void desktopBootstrap?.catch(() => undefined)
// The editor chunk (CodeMirror and the editor's helpers) sits on the critical path of
// nearly every start, and App only asks for it after its first render. The config
// answer names the note that is about to open, so the download, parse and evaluation
// of the chunk overlap with the English catalog, the first React render and the tree
// IPC instead of following them. PDFs, stories and the first-run setup skip it.
void desktopBootstrap?.then((data) => {
  if (data.onboardingRequired) return
  const last = data.settings?.lastOpenNotePath ?? ''
  if (/\.(?:pdf|story)$/iu.test(last)) return
  void import('./components/MarkdownEditor').catch(() => undefined)
}).catch(() => undefined)

void initializeUiLocalization().then(() => {
  installAccessBar()
  if (window.fanotes) {
    renderApp(desktopBootstrap)
  } else if (import.meta.env.DEV && !new URLSearchParams(location.search).has('web')) {
    void import('./lib/browserPreview').then(({ createBrowserPreviewApi }) => {
      window.fanotes = createBrowserPreviewApi()
      renderApp()
    })
  } else {
    void import('./lib/browserApi').then(({ createBrowserApi }) => {
      window.fanotes = createBrowserApi()
      registerWebApp()
      renderApp()
    }).catch((error: unknown) => {
    const root = document.getElementById('root')
    if (root) {
      root.replaceChildren()
      const surface = document.createElement('main')
      const card = document.createElement('div')
      const mark = document.createElement('div')
      const title = document.createElement('strong')
      const detail = document.createElement('small')
      surface.className = 'boot-surface'
      card.className = 'boot-card'
      mark.className = 'boot-mark'
      mark.textContent = '!'
      title.textContent = translateUiText('FaNotes Web konnte nicht gestartet werden')
      detail.textContent = translateUiText(error instanceof Error ? error.message : 'Unbekannter Browserfehler')
      card.append(mark, title, detail)
      surface.append(card)
      root.append(surface)
    }
    })
  }
})
