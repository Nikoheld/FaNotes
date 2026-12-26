import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FilePlus2, Globe, LoaderCircle, ShieldAlert, X } from 'lucide-react'
import { buildHtmlView, scanHtmlResources, type HtmlRemoteResult } from '../lib/htmlFile'
import { uiFormat, uiText } from '../i18n'

type Props = {
  path: string
  title: string
  onClose: () => void
  /** Converts the page into a Markdown note next to it and opens that note. */
  onConvert: (path: string, html: string, remote: Map<string, HtmlRemoteResult> | null) => Promise<void>
}

type Loaded = { html: string; localImages: Map<string, string>; localStyles: Map<string, string> }

/**
 * A web page from the vault, read-only. The page never runs script and never reaches the network or the app:
 * see src/lib/htmlFile.ts for how the frame is isolated.
 */
export function HtmlFileView({ path, title, onClose, onConvert }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState('')
  const [remote, setRemote] = useState<Map<string, HtmlRemoteResult> | null>(null)
  const [remoteFailed, setRemoteFailed] = useState(0)
  const [busy, setBusy] = useState<'remote' | 'convert' | null>(null)
  const pathRef = useRef(path)
  pathRef.current = path

  useEffect(() => {
    let cancelled = false
    setLoaded(null)
    setError('')
    setRemote(null)
    setRemoteFailed(0)
    const api = window.fanotes.htmlFile
    if (!api) { setError(uiText('HTML-Dateien lassen sich nur in der Desktop-App öffnen.', 'HTML files can only be opened in the desktop app.')); return undefined }
    void (async () => {
      try {
        const html = await api.read(path)
        const resources = scanHtmlResources(html, path)
        const localImages = new Map<string, string>()
        const localStyles = new Map<string, string>()
        await Promise.all([
          ...resources.localImages.map(async (target) => {
            try { localImages.set(target, await window.fanotes.readAssetDataUrl(target)) } catch { /* a missing picture stays empty */ }
          }),
          ...resources.localStyles.map(async (target) => {
            try { localStyles.set(target, await api.readStylesheet(target)) } catch { /* a missing stylesheet is skipped */ }
          }),
        ])
        if (!cancelled) setLoaded({ html, localImages, localStyles })
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : uiText('Die Seite konnte nicht geöffnet werden.', 'The page could not be opened.'))
      }
    })()
    return () => { cancelled = true }
  }, [path])

  // Both walk the whole page (up to 16 MB) with a DOMParser: only redo them when the page, its path or the loaded remote items change.
  const view = useMemo(() => (loaded ? buildHtmlView({ html: loaded.html, filePath: path, localImages: loaded.localImages, localStyles: loaded.localStyles, remote }) : null), [loaded, path, remote])
  const remoteItems = useMemo(() => (loaded ? scanHtmlResources(loaded.html, path).remote : []), [loaded, path])

  const loadRemoteOnce = useCallback(async () => {
    const api = window.fanotes.htmlFile
    if (!api || !remoteItems.length) return
    const asked = path
    setBusy('remote')
    try {
      const results = await api.fetchRemote(remoteItems)
      if (pathRef.current === asked) {
        const okItems = results.filter((item) => item.ok)
        setRemote(new Map(okItems.map((item) => [item.url, item])))
        setRemoteFailed(Math.max(0, remoteItems.length - okItems.length))
      }
    } catch {
      if (pathRef.current === asked) {
        setRemote(new Map())
        setRemoteFailed(remoteItems.length)
      }
    } finally {
      setBusy(null)
    }
  }, [path, remoteItems])

  const convert = useCallback(async () => {
    if (!loaded || busy) return
    setBusy('convert')
    try {
      await onConvert(path, loaded.html, remote)
    } finally {
      setBusy(null)
    }
  }, [busy, loaded, onConvert, path, remote])

  return (
    <section className="html-file-view" data-i18n-ignore-attrs="aria-label" aria-label={uiFormat('Webseite {p1}', 'Web page {p1}', { p1: title })} data-html-file={path}>
      <div className="html-file-bar">
        <Globe size={15} aria-hidden="true" />
        <strong className="html-file-title" data-i18n-ignore="" title={path}>{view?.title || title}</strong>
        <span className="html-file-badge">{uiText('Nur lesen', 'Read-only')}</span>
        {view && view.blocked > 0 && !remote && (
          <span className="html-file-blocked" role="status">
            <ShieldAlert size={14} aria-hidden="true" />
            {uiText('Externe Inhalte blockiert', 'External content blocked')}
            <button type="button" onClick={() => void loadRemoteOnce()} disabled={busy !== null}>
              {busy === 'remote' ? <LoaderCircle className="spin" size={13} aria-hidden="true" /> : null}
              {uiText('Einmal laden', 'Load once')}
            </button>
          </span>
        )}
        {remote && remoteFailed > 0 && (
          <span className="html-file-blocked" role="status">
            <ShieldAlert size={14} aria-hidden="true" />
            {uiFormat('Externe Inhalte nicht geladen: {p1}', 'External items not loaded: {p1}', { p1: String(remoteFailed) })}
          </span>
        )}
        <span className="html-file-spacer" />
        <button type="button" className="html-file-action" onClick={() => void convert()} disabled={!loaded || busy !== null} title={uiText('Die Seite als Notiz daneben anlegen', 'Create a note from the page next to it')}>
          {busy === 'convert' ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <FilePlus2 size={15} aria-hidden="true" />}
          <span>{uiText('Als Notiz übernehmen', 'Convert to note')}</span>
        </button>
        <button type="button" className="html-file-close" onClick={onClose} title={uiText('Schließen', 'Close')} aria-label={uiText('Webseite schließen', 'Close web page')}><X size={15} /></button>
      </div>
      {error ? (
        <div className="html-file-status" role="alert">{error}</div>
      ) : !view ? (
        <div className="html-file-status"><LoaderCircle className="spin" size={18} aria-hidden="true" /> {uiText('Seite wird geladen …', 'Loading page …')}</div>
      ) : (
        <iframe
          key={`${path}:${remote ? 'remote' : 'local'}`}
          className="html-file-frame"
        data-i18n-ignore-attrs="title"
          title={uiFormat('Inhalt von {p1}', 'Content of {p1}', { p1: title })}
          // No allow-scripts and no allow-same-origin: an opaque, script-free frame. allow-popups only lets a link
          // ask for a new window, which the main process opens in the system browser instead (src/lib/htmlFile.ts).
          sandbox="allow-popups"
          referrerPolicy="no-referrer"
          srcDoc={view.srcdoc}
        />
      )}
    </section>
  )
}
