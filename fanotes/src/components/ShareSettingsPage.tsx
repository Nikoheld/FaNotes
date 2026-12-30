import { PdfShareHint } from './PdfShareHint'
import { readableError } from '../lib/fileErrors'
import { Check, Copy, Share2, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { publicShareLive } from '../lib/collab/publicShareLive'
import { copyText } from '../lib/copyText'
import { removeStoppedShare, shareAgeLabel, shareItemLabel, shareModeHint } from '../lib/sync/shareUx'
import { sharePauseLabel } from '../lib/sync/shareSource'
import { fetchedEditorNames } from '../lib/sync/shareEdit'
import {
  currentShareVaultId,
  listRecentShares,
  readShare,
  shareInVault,
  stopShare as shareStopControl,
  type ShareDirectory,
  type ShareMode,
  type SharePort,
  type ShareRenewal,
  type ShareRenewalAnswer,
} from '../lib/sync/share'

export type ShareTarget = { path: string; kind: 'file' | 'folder' }

/** Recent-shares stop button. Same function the publish client uses to revoke a link. */
export { shareStopControl }

export function ShareSettingsPage({
  mode,
  onModeChange,
  directory,
  targets,
  selectedPath,
  onSelectPath,
  publishing,
  lastLink,
  notice,
  onPublish,
  onDirectory,
  renewal,
  port,
  origin,
}: {
  mode: ShareMode
  onModeChange: (mode: ShareMode) => void
  directory: ShareDirectory
  targets: ShareTarget[]
  selectedPath: string
  onSelectPath: (path: string) => void
  publishing: boolean
  lastLink: string | null
  notice: string | null
  onPublish: () => void
  /** `base` is the directory `next` was built from: a later change to the list (a new share) must survive it. */
  onDirectory: (directory: ShareDirectory, base: ShareDirectory) => void
  /** A link that stands still because it is not certain which note it means: what is there now, and the person's yes to it. */
  renewal?: { look: (id: string) => Promise<ShareRenewal | null>; accept: (offer: ShareRenewal) => Promise<ShareRenewalAnswer> }
  port: SharePort
  origin?: string
}) {
  const shares = listRecentShares(directory)
  useSyncExternalStore(publicShareLive.subscribe, publicShareLive.getState, publicShareLive.getState)
  const [vaultId, setVaultId] = useState<string | null>(null)
  useEffect(() => { void currentShareVaultId().then(setVaultId, () => {}) }, [])
  /** Why a running link sends nothing right now, or that the server did not take its last state yet (an editable one keeps that with its live binding). */
  const pausedOf = (item: (typeof shares)[number]) => {
    if (item.stopped || item.mode === 'copy') return null
    if (!shareInVault(item, vaultId) && !(item.mode === 'edit' && publicShareLive.hasShare(item.id))) return 'vault' as const
    return item.mode === 'edit' ? publicShareLive.pausedFor(item.id) : item.paused ?? (item.unsent ? 'unchecked' : null)
  }
  // One link copied at a time shows "Kopiert"; a stop needs a second click within a few seconds (it cannot be undone).
  const [copiedId, setCopiedId] = useState('')
  const [confirmStopId, setConfirmStopId] = useState('')
  const [problem, setProblem] = useState('')
  const timers = useRef<number[]>([])
  useEffect(() => () => { timers.current.forEach((timer) => window.clearTimeout(timer)) }, [])
  const later = (action: () => void, ms: number) => { timers.current.push(window.setTimeout(action, ms)) }
  const copy = async (id: string, link: string) => {
    const ok = await copyText(link)
    setProblem(ok ? '' : 'Kopieren wurde vom Browser blockiert.')
    if (!ok) return
    setCopiedId(id)
    later(() => setCopiedId((current) => (current === id ? '' : current)), 2200)
  }
  const stop = (id: string) => {
    if (confirmStopId !== id) {
      setConfirmStopId(id)
      later(() => setConfirmStopId((current) => (current === id ? '' : current)), 4000)
      return
    }
    setConfirmStopId('')
    setProblem('')
    void shareStopControl({ id, port, directory, origin }).then((next) => onDirectory(next, directory), (error) => {
      setProblem(readableError(error, 'Die Freigabe konnte nicht beendet werden.'))
    })
  }
  const [offer, setOffer] = useState<ShareRenewal | null>(null)
  const [looking, setLooking] = useState('')
  const renew = async (id: string, accepted?: ShareRenewal) => {
    if (!renewal || looking) return
    setLooking(id)
    setProblem('')
    try {
      const result = accepted ? await renewal.accept(accepted) : null
      // The question stays open: the same yes can be tried again.
      if (result === 'later') { setProblem('Der Link konnte nicht aktualisiert werden. Bitte später noch einmal versuchen.'); return }
      if (result === 'large') setProblem('Die Notiz ist für eine Freigabe zu groß und wurde nicht geteilt.')
      if (result === 'ok' || result === 'large' || result === 'stopped') { setOffer(null); return }
      const found = await renewal.look(id)
      setOffer(found)
      if (!found) setProblem('Dort liegt gerade nichts, was sich teilen lässt.')
      else if (result === 'changed') setProblem('Dort hat sich inzwischen etwas geändert. Bitte prüfe es noch einmal.')
    } catch {
      setOffer(null)
      setProblem('Die Notizen konnten nicht gelesen werden.')
    } finally {
      setLooking('')
    }
  }
  // The parent hands in a new `directory` and `onDirectory` on every render. Reading them through refs keeps the
  // editor names from being fetched again (one request per open share) on every re-render of the settings.
  const directoryRef = useRef(directory)
  directoryRef.current = directory
  const onDirectoryRef = useRef(onDirectory)
  onDirectoryRef.current = onDirectory
  const pendingKey = shares.filter((item) => item.mode === 'edit' && !item.stopped).map((item) => item.id).join(',')
  useEffect(() => {
    const pending = pendingKey ? pendingKey.split(',') : []
    if (!pending.length) return
    let cancelled = false
    void Promise.all(pending.map(async (id) => {
      const payload = await readShare({ id, port, origin }).catch(() => null)
      return { id, names: fetchedEditorNames(payload) }
    })).then((rows) => {
      if (cancelled) return
      let changed = false
      const base = directoryRef.current
      const next = {
        shares: base.shares.map((item) => {
          const row = rows.find((entry) => entry.id === item.id)
          if (!row?.names) return item // a failed read keeps the saved names
          const current = item.editors ?? []
          if (current.join('\n') === row.names.join('\n')) return item
          changed = true
          return { ...item, editors: row.names }
        }),
      }
      if (changed) onDirectoryRef.current(next, base)
    })
    return () => { cancelled = true }
  }, [pendingKey, origin, port])
  return (
    <>
      <div id="settings-share" className="setting-card">
        <div className="setting-card-title"><Share2 size={16} /><span>Öffentliche Freigabe</span></div>
        <div className="setting-row">
          <div className="setting-copy">
            <span>Kopie oder Live</span>
            <small>Eine Kopie bleibt so, wie sie hochgeladen wurde.</small>
            <small>Eine Live-Freigabe zeigt spätere Änderungen.</small>
            <small>Eine gemeinsame Freigabe kann gleichzeitig bearbeitet werden.</small>
            <small className="share-mode-hint">{shareModeHint(mode)}<PdfShareHint path={selectedPath} /></small>
            <small>Der private Vault-Sync bleibt verschlüsselt und ist kein öffentlicher Link.</small>
          </div>
          <div className="setting-control">
            <div className="segmented compact" role="group" aria-label="Freigabeart">
              <button type="button" className={mode === 'copy' ? 'active' : ''} onClick={() => onModeChange('copy')}>Kopie</button>
              <button type="button" className={mode === 'live' ? 'active' : ''} onClick={() => onModeChange('live')}>Live</button>
              <button type="button" className={mode === 'edit' ? 'active' : ''} onClick={() => onModeChange('edit')}>Gemeinsam</button>
            </div>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <span>Notiz oder Ordner</span>
            <small>Ein Ordner enthält jede Notiz darin, auch in verschachtelten Ordnern.</small>
          </div>
          <div className="setting-control">
            <select aria-label="Notiz oder Ordner" value={selectedPath} onChange={(event) => onSelectPath(event.target.value)}>
              <option value="">Auswählen</option>
              {targets.map((target) => (
                <option key={`${target.kind}:${target.path}`} value={target.path} data-i18n-ignore="">
                  {target.kind === 'folder' ? `${target.path}/` : target.path}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <span>Link erstellen</span>
            <small>Der Link zeigt Titel und geschriebenen Text im Browser.</small>
          </div>
          <div className="setting-control share-publish-control">
            <button type="button" className="primary-button" disabled={!selectedPath || publishing} onClick={onPublish}>Link erstellen</button>
            {lastLink && <input data-i18n-ignore readOnly value={lastLink} aria-label="Freigabe-Link" onFocus={(event) => event.currentTarget.select()} />}
            {lastLink && (
              <button type="button" className="secondary-button" data-share-copy="last" onClick={() => { void copy('last', lastLink) }}>
                {copiedId === 'last' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copiedId === 'last' ? 'Kopiert' : 'Kopieren'}
              </button>
            )}
          </div>
        </div>
        {notice && <p className="share-notice" role="status">{notice}</p>}
      </div>
      <div id="settings-share-recent" className="setting-card">
        <div className="setting-card-title"><Share2 size={16} /><span>Letzte Freigaben</span></div>
        {shares.length === 0 && <p className="share-empty">Keine Freigabe</p>}
        {problem && <p className="share-notice" role="alert">{problem}</p>}
        <ul className="share-recent-list">
          {shares.map((item) => (
            <li key={item.id} data-share-id={item.id}>
              <span>
                <b data-i18n-ignore>{item.title}</b>
                <small>{item.mode === 'live' ? 'Live' : item.mode === 'edit' ? 'Gemeinsam' : 'Kopie'} · {shareItemLabel(item)}{item.stopped ? ' · Beendet' : ''} · <span data-i18n-ignore>{shareAgeLabel(item.createdAt)}</span></small>
                {pausedOf(item) && <small data-share-paused={pausedOf(item)}>{sharePauseLabel(pausedOf(item)!)}</small>}
                {offer?.id === item.id && pausedOf(item) === 'other' && (
                  <span className="share-renewal" role="group" aria-label="Wieder aktualisieren" data-share-renewal={item.id}>
                    <small><span>Dort liegt jetzt</span>: <b data-i18n-ignore>{offer.path}</b>{item.kind === 'folder' && <> (<span data-i18n-ignore>{offer.notes}</span> <span>{offer.notes === 1 ? 'Notiz' : 'Notizen'}</span>)</>}{offer.title && <span data-share-renewal-title data-i18n-ignore> · {offer.title}</span>}</small>
                    {item.kind !== 'folder' && !offer.title && <small data-share-renewal-untitled>Diese Notiz hat keinen getippten Text.</small>}
                    <small>Soll der Link ab jetzt das zeigen? Wer ihn hat, kann es dann lesen.</small>
                    <span className="share-recent-actions">
                      <button type="button" className="primary-button" data-share-renew-yes={item.id} disabled={looking === item.id} onClick={() => { void renew(item.id, offer) }}>Ja, zeigen</button>
                      <button type="button" className="secondary-button" onClick={() => setOffer(null)}>Abbrechen</button>
                    </span>
                  </span>
                )}
                {item.mode === 'edit' && item.editors && item.editors.length > 0 && (
                  <small><span>Personen, die bearbeiten können</span>: <span data-i18n-ignore>{item.editors.join(', ')}</span></small>
                )}
                {!item.stopped && <small className="share-link" data-i18n-ignore>{item.link}</small>}
              </span>
              <span className="share-recent-actions">
                {renewal && item.mode === 'live' && pausedOf(item) === 'other' && offer?.id !== item.id && (
                  <button type="button" className="secondary-button" data-share-renew={item.id} disabled={looking === item.id} onClick={() => { void renew(item.id) }}>Wieder aktualisieren</button>
                )}
                {!item.stopped && (
                  <button
                    type="button"
                    className="secondary-button"
                    data-share-copy={item.id}
                    onClick={() => { void copy(item.id, item.link) }}
                  >
                    {copiedId === item.id ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copiedId === item.id ? 'Kopiert' : 'Link kopieren'}
                  </button>
                )}
                {!item.stopped && (
                  <button
                    type="button"
                    className={`secondary-button share-stop${confirmStopId === item.id ? ' is-confirming' : ''}`}
                    data-share-stop={item.id}
                    onClick={() => stop(item.id)}
                  >
                    {confirmStopId === item.id ? 'Wirklich beenden?' : 'Beenden'}
                  </button>
                )}
                {item.stopped && (
                  <button
                    type="button"
                    className="secondary-button"
                    data-share-remove={item.id}
                    aria-label="Aus der Liste entfernen"
                    title="Aus der Liste entfernen"
                    onClick={() => onDirectory(removeStoppedShare(directory, item.id), directory)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
