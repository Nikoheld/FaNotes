import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, Lock, TriangleAlert } from 'lucide-react'

export type ExternalChangeBannerProps = {
  /** `deleted`: the note's file is gone. `conflict`: the file was edited outside while the tab holds unsaved text. */
  kind: 'deleted' | 'conflict' | 'archive' | 'resolving'
  title: string
  /** A PDF note cannot be written again from its text. */
  canRestore: boolean
  busy: boolean
  onRestore: () => void
  onSaveAs: (name: string) => void
  onKeepMine: () => void
  onLoadExternal: () => void
  onCloseTab: () => void
  /** A Markdown file outside the vault: its own words, and "take it into FaNotes" instead of "save under a new name". */
  external?: boolean
}

/**
 * Shown above a note whose file was deleted or edited outside FaNotes. The tab
 * keeps its text and saves nothing until one of these buttons settles it.
 */
export function ExternalChangeBanner({ kind, title, canRestore, busy, onRestore, onSaveAs, onKeepMine, onLoadExternal, onCloseTab, external = false }: ExternalChangeBannerProps) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState(title)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (naming) nameRef.current?.select()
  }, [naming])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim() || busy) return
    onSaveAs(name)
  }

  if (kind === 'resolving') {
    return (
      <section className="external-banner is-archive" role="status" aria-label="Sync-Konflikt wird gelöst">
        <LoaderCircle aria-hidden="true" size={16} className="spin" />
        <div className="external-banner__text">
          <strong>Sync-Konflikt wird gelöst …</strong>
          <span>Bis die gewählte Fassung geladen ist, kann diese Notiz nicht bearbeitet werden.</span>
        </div>
      </section>
    )
  }

  if (kind === 'archive') {
    return (
      <section className="external-banner is-archive" role="status" aria-label="Nur lesbar: Notiz liegt in einem .fanote-Archiv">
        <Lock aria-hidden="true" size={16} />
        <div className="external-banner__text">
          <strong>Nur lesbar im Browser</strong>
          <span>Diese Notiz liegt in einem .fanote-Archiv. Hier kannst du sie lesen, bearbeiten kannst du sie in der Desktop- oder Android-App.</span>
        </div>
        {canRestore && !naming && (
          <div className="external-banner__actions">
            <button type="button" className="secondary-button" disabled={busy} onClick={() => { setName(title); setNaming(true) }}>Text als Kopie speichern …</button>
          </div>
        )}
        {canRestore && naming && (
          <form className="external-banner__actions external-banner__form" onSubmit={submit}>
            <input
              ref={nameRef}
              value={name}
              maxLength={120}
              aria-label="Name der neuen Notiz"
              spellCheck={false}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setNaming(false) } }}
            />
            <button type="submit" className="primary-button" disabled={busy || !name.trim()}>Speichern</button>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => setNaming(false)}>Abbrechen</button>
          </form>
        )}
      </section>
    )
  }

  return (
    <section className={`external-banner is-${kind}`} role="alert" aria-label={kind === 'deleted' ? 'Datei wurde ausserhalb von FaNotes gelöscht' : 'Datei wurde ausserhalb von FaNotes geändert'}>
      <TriangleAlert aria-hidden="true" size={16} />
      <div className="external-banner__text">
        <strong>{kind === 'deleted' ? 'Datei wurde ausserhalb von FaNotes gelöscht' : 'Datei wurde ausserhalb von FaNotes geändert'}</strong>
        <span>
          {kind === 'deleted'
            ? (external
              ? 'Der Text bleibt in diesem Tab erhalten. Automatisches Speichern ist pausiert, bis du die Datei wiederherstellst oder den Text in FaNotes übernimmst.'
              : 'Der Text bleibt in diesem Tab erhalten. Automatisches Speichern ist pausiert, bis du die Notiz wiederherstellst oder unter einem neuen Namen speicherst.')
            : (external
              ? 'Du hast ungespeicherte Änderungen. Beide Fassungen bleiben erhalten, automatisches Speichern ist pausiert. Die Fassung, die du nicht behältst, wird im FaNotes-Datenordner gesichert, nicht neben der Datei.'
              : 'Du hast ungespeicherte Änderungen. Beide Fassungen bleiben erhalten, automatisches Speichern ist pausiert. Die Fassung, die du nicht behältst, wird als Konfliktkopie neben der Notiz gesichert.')}
        </span>
      </div>
      {kind === 'conflict' && (
        <div className="external-banner__actions">
          <button type="button" className="primary-button" disabled={busy} onClick={onKeepMine}>Meine Fassung behalten</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={onLoadExternal}>Externe Fassung laden</button>
        </div>
      )}
      {kind === 'deleted' && !naming && (
        <div className="external-banner__actions">
          {canRestore && <button type="button" className="primary-button" disabled={busy} onClick={onRestore}>Wiederherstellen</button>}
          {canRestore && <button type="button" className="secondary-button" disabled={busy} onClick={() => { setName(title); setNaming(true) }}>{external ? 'In FaNotes übernehmen …' : 'Speichern unter …'}</button>}
          {!canRestore && <button type="button" className="secondary-button" disabled={busy} onClick={onCloseTab}>Tab schließen</button>}
        </div>
      )}
      {kind === 'deleted' && naming && (
        <form className="external-banner__actions external-banner__form" onSubmit={submit}>
          <input
            ref={nameRef}
            value={name}
            maxLength={120}
            aria-label="Name der neuen Notiz"
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setNaming(false) } }}
          />
          <button type="submit" className="primary-button" disabled={busy || !name.trim()}>Speichern</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setNaming(false)}>Abbrechen</button>
        </form>
      )}
    </section>
  )
}
