import { History, LoaderCircle, RotateCcw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { uiFormat } from '../i18n'
import { friendlyFileError } from '../lib/fileErrors'
import type { CloseGuard } from '../lib/useCloseGuard'
import type { UnsavedRecovery } from '../lib/useUnsavedRecovery'
import type { UnsavedReason, UnsavedSummary } from '../types'
import { DialogFrame } from './DialogFrame'

const reasonText = (reason: UnsavedReason) => {
  switch (reason) {
    case 'vault-missing': return 'Der Vault-Ordner ist nicht erreichbar. Er wurde verschoben oder gelöscht, oder das Laufwerk ist getrennt.'
    case 'read-only': return 'Die Datei ist schreibgeschützt.'
    case 'disk-full': return 'Der Datenträger ist voll.'
    case 'offline': return 'Das Laufwerk antwortet nicht.'
    case 'missing': return 'Die Datei wurde ausserhalb von FaNotes gelöscht oder verschoben.'
    case 'changed': return 'Die Datei wurde inzwischen geändert.'
    case 'replaced': return 'Unter diesem Namen liegt jetzt eine andere Notiz.'
    case 'gone': return 'Diese Notiz gibt es nicht mehr.'
    case 'unclear': return 'Die Datei wurde ausserhalb von FaNotes ersetzt. Ob es noch dieselbe Notiz ist, lässt sich nicht sicher sagen.'
    case 'unread': return 'Die gespeicherte Handschrift dieser Notiz konnte nicht gelesen werden.'
    case 'beside': return 'Die Striche liegen neben der Seite, und diese Seite kann nicht grösser werden.'
    case 'slow': return 'Das Speichern ist noch nicht fertig.'
    default: return 'Die Datei konnte nicht geschrieben werden.'
  }
}

const MAX_LISTED = 6

function NoteList({ notes }: { notes: UnsavedSummary['notes'] }) {
  const reasons = new Set(notes.map((note) => note.reason))
  return (
    <ul className="unsaved-notes">
      {notes.slice(0, MAX_LISTED).map((note) => (
        <li key={note.path}>
          {note.title && <b data-i18n-ignore="">{note.title}</b>}
          {/* One reason for all of them is said once, below the list. */}
          {(reasons.size > 1 || note.reason === 'other') && <span>{note.reason === 'other' && note.message ? note.message : reasonText(note.reason)}</span>}
        </li>
      ))}
      {notes.length > MAX_LISTED && <li><span>{uiFormat('… und {p1} weitere', '… and {p1} more', { p1: notes.length - MAX_LISTED })}</span></li>}
    </ul>
  )
}

/**
 * Closing failed because something could not be saved (useCloseGuard). "Try again" has the focus; leaving without saving
 * never does. `popout`: only this window closes, FaNotes stays open.
 */
export function UnsavedAtCloseDialog({ guard, popout = false }: { guard: CloseGuard; popout?: boolean }) {
  const summary = guard.summary
  if (!summary) return null
  const { notes } = summary
  const sameReason = notes.length > 0 && notes.every((note) => note.reason === notes[0].reason) && notes[0].reason !== 'other'
  const working = guard.busy !== null
  return (
    <DialogFrame
      icon={<TriangleAlert size={18} />}
      eyebrow={popout ? 'Schliessen' : 'FaNotes beenden'}
      title="Nicht alles konnte gespeichert werden"
      titleId="fanotes-unsaved-title"
      size="lg"
      className="unsaved-dialog"
      // Above everything that can be open while FaNotes is closed: writing mode, settings, menus.
      backdropStyle={{ zIndex: 5000 }}
      locked={working}
      onClose={guard.cancel}
      closeLabel="Abbrechen"
      footer={<>
        <button type="button" className="danger-button unsaved-dialog__quit" disabled={working} onClick={guard.quitAnyway}>{popout ? 'Ohne Speichern schliessen' : 'Ohne Speichern beenden'}</button>
        <button type="button" className="secondary-button" disabled={working} onClick={guard.cancel}>Abbrechen</button>
        {summary.exportable && <button type="button" className="secondary-button" disabled={working} onClick={guard.saveCopy}>Kopie speichern …</button>}
        <button type="button" className="primary-button" data-autofocus="" disabled={working} onClick={guard.retry}>
          {guard.busy === 'retry' ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />} Erneut versuchen
        </button>
      </>}
    >
      {notes.length > 0 && <>
        <p className="dialog-frame__lede">{notes.length === 1 ? 'Diese Notiz hat ungespeicherte Änderungen:' : 'Diese Notizen haben ungespeicherte Änderungen:'}</p>
        <NoteList notes={notes} />
        {sameReason && <p className="dialog-frame__lede">{reasonText(notes[0].reason)}</p>}
        {notes[0].reason === 'vault-missing' && summary.vaultPath && <code className="unsaved-vault" data-i18n-ignore="">{summary.vaultPath}</code>}
      </>}
      {summary.settings && <p className="dialog-frame__lede">Die letzten Änderungen an den Einstellungen konnten nicht gespeichert werden.</p>}
      {notes.length > 0 && (summary.stored
        ? <p className="unsaved-safe">Die Änderungen sind auf diesem Gerät gesichert. Wenn du jetzt nicht speicherst, bietet FaNotes sie beim nächsten Start an.</p>
        : <p className="dialog-frame__error" role="alert">Die Änderungen liessen sich auch nicht auf diesem Gerät sichern. Wenn du jetzt nicht speicherst, gehen sie verloren.</p>)}
      {guard.attempts > 1 && !working && <p className="dialog-frame__error" role="alert">Auch der neue Versuch ist fehlgeschlagen.</p>}
      {guard.copyError && <p className="dialog-frame__error" role="alert">{friendlyFileError(guard.copyError, 'Die Kopie konnte nicht gespeichert werden.')}</p>}
    </DialogFrame>
  )
}

/** The next start offers what the last close could not save (useUnsavedRecovery). */
export function UnsavedRecoveryDialog({ recovery }: { recovery: UnsavedRecovery }) {
  const [confirming, setConfirming] = useState(false)
  const offer = recovery.offer
  if (!offer) return null
  const working = recovery.busy !== null
  return (
    <DialogFrame
      icon={<History size={18} />}
      eyebrow="Wiederherstellung"
      title="Ungespeicherte Änderungen gefunden"
      titleId="fanotes-unsaved-recovery-title"
      size="lg"
      className="unsaved-dialog"
      locked={working}
      onClose={recovery.later}
      closeLabel="Später"
      footer={confirming ? <>
        <button type="button" className="secondary-button" data-autofocus="" disabled={working} onClick={() => setConfirming(false)}>Abbrechen</button>
        <button type="button" className="danger-button" disabled={working} onClick={recovery.discard}>Endgültig verwerfen</button>
      </> : <>
        <button type="button" className="danger-button unsaved-dialog__quit" disabled={working} onClick={() => setConfirming(true)}>Verwerfen</button>
        <button type="button" className="secondary-button" disabled={working} onClick={recovery.later}>Später</button>
        <button type="button" className={offer.restorable ? 'secondary-button' : 'primary-button'} disabled={working} onClick={recovery.saveCopy}>Kopie speichern …</button>
        {offer.restorable && <button type="button" className="primary-button" data-autofocus="" disabled={working} onClick={recovery.restore}>
          {recovery.busy === 'restore' && <LoaderCircle className="spin" size={14} aria-hidden="true" />} Wiederherstellen
        </button>}
      </>}
    >
      {confirming
        ? <p className="dialog-frame__lede">Die gesicherten Änderungen werden gelöscht. Das lässt sich nicht rückgängig machen.</p>
        : <>
          <p className="dialog-frame__lede">FaNotes konnte diese Änderungen beim Beenden nicht speichern und hat sie auf diesem Gerät gesichert:</p>
          <ul className="unsaved-notes">
            {offer.notes.slice(0, MAX_LISTED).map((note) => <li key={note.path}><b data-i18n-ignore="">{note.title}</b><span data-i18n-ignore="">{note.when}</span></li>)}
            {offer.notes.length > MAX_LISTED && <li><span>{uiFormat('… und {p1} weitere', '… and {p1} more', { p1: offer.notes.length - MAX_LISTED })}</span></li>}
          </ul>
          {offer.restorable
            ? <p className="unsaved-safe">Wurde eine Notiz seither geändert, legt FaNotes die gesicherte Fassung als Kopie daneben. Es wird nichts überschrieben.</p>
            : <>
              <p className="dialog-frame__lede">Sie gehören zu einem anderen Vault. Öffne ihn, um sie wiederherzustellen, oder speichere eine Kopie.</p>
              {offer.vaultPath && <code className="unsaved-vault" data-i18n-ignore="">{offer.vaultPath}</code>}
            </>}
          {recovery.error && <p className="dialog-frame__error" role="alert">{recovery.error}</p>}
        </>}
    </DialogFrame>
  )
}
