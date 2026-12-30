import { PdfShareHint } from './PdfShareHint'
import { Check, Copy, Link2 } from 'lucide-react'
import { forwardRef, useEffect, useRef, useState } from 'react'
import type { ShareMode } from '../lib/sync/share'
import { shareModeHint } from '../lib/sync/shareUx'
import { copyText } from '../lib/copyText'

export type ShareLinkDialogState = {
  path?: string
  link: string
  mode: ShareMode
  /** Name of what was shared. */
  title: string
  /** An earlier running link was found: nothing new was uploaded. */
  reused?: boolean
}

type Props = {
  state: ShareLinkDialogState
  onClose: () => void
  onCopied?: (ok: boolean) => void
}

/** The link of a new (or already running) share: the link is selected, Enter or the button copies it with visible feedback. */
export const ShareLinkDialog = forwardRef<HTMLElement, Props>(function ShareLinkDialog({ state, onClose, onCopied }, ref) {
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(() => { input.current?.focus(); input.current?.select() }, [state.link])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const copy = async () => {
    const ok = await copyText(state.link)
    onCopied?.(ok)
    setCopied(ok)
    window.clearTimeout(timer.current)
    if (ok) timer.current = window.setTimeout(() => setCopied(false), 2200)
  }
  return (
    <div className="modal-backdrop confirm-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={ref} className="confirm-dialog share-link-dialog" role="dialog" aria-modal="true" aria-labelledby="fanotes-share-link-title" onPointerDown={(event) => event.stopPropagation()}>
        <header className="confirm-dialog-header">
          <span className="confirm-dialog-icon"><Link2 size={16} /></span>
          <div><h3 id="fanotes-share-link-title">{state.reused ? 'Das ist schon freigegeben.' : 'Die Freigabe wurde erstellt.'}</h3></div>
        </header>
        <div className="confirm-dialog-body">
          <b className="share-link-title" data-i18n-ignore>{state.title}</b>
          <small>{state.mode === 'live' ? 'Live' : state.mode === 'edit' ? 'Gemeinsam' : 'Kopie'}</small>
          <small>{shareModeHint(state.mode)}<PdfShareHint path={state.path ?? ''} /></small>
          <input
            ref={input}
            data-i18n-ignore
            readOnly
            value={state.link}
            aria-label="Freigabe-Link"
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void copy() } }}
          />
          <small className="share-link-copied" role="status" aria-live="polite">{copied ? 'Link kopiert' : ''}</small>
        </div>
        <div className="confirm-dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Schließen</button>
          <button type="button" className={`primary-button share-copy-button${copied ? ' is-copied' : ''}`} onClick={() => { void copy() }}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copied ? 'Kopiert' : 'Link kopieren'}
          </button>
        </div>
      </section>
    </div>
  )
})
