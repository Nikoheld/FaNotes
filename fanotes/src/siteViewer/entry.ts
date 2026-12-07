// Entry of the website viewer bundle (public/viewer/viewer-core.js). The small page script loads it on the first file.
import { loadCatalog, t } from './i18n'
import { NoteViewer } from './viewer'

let viewer: NoteViewer | null = null
let ready: Promise<void> | null = null

const q = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)

const showError = (message: string) => {
  const box = q('[data-error]')
  if (!box) return
  box.textContent = message
  box.hidden = !message
}

/** Opens one file in this tab. Never uploads anything; reports problems on the page instead of throwing. */
export const openViewerFile = async (file: File): Promise<boolean> => {
  ready ??= loadCatalog()
  await ready
  const drop = q('[data-drop]')
  const app = q('[data-app]')
  document.body.dataset.viewerState = 'loading'
  showError('')
  try {
    viewer ??= new NoteViewer(() => undefined)
    await viewer.openFile(file)
    if (drop) drop.hidden = true
    if (app) app.hidden = false
    document.body.dataset.viewerState = 'ready'
    return true
  } catch (error) {
    document.body.dataset.viewerState = 'error'
    showError(viewer?.describeError(error) ?? t('Die Datei konnte nicht gelesen werden.'))
    return false
  }
}
