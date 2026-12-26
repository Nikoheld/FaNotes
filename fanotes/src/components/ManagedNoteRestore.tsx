import { useEffect, useState } from 'react'
import { getUiDateLocale, localizedCopy } from '../i18n'
import { lastGoodVersion, type ManagedNoteFormat, type ManagedVersion } from '../lib/managedNoteStore'

const COPY = {
  de: {
    restore: (count: number, when: string) => `Letzte gute Fassung wiederherstellen (${when}, Einträge: ${count})`,
    hint: 'Einträge, die danach dazukamen, fehlen darin. Die beschädigte Fassung bleibt im Verlauf der Notiz.',
    none: 'Es gibt keine ältere Fassung, die sich lesen lässt. Über „Als Notiz öffnen“ siehst du den Text der Datei.',
    failed: 'Die Fassung konnte nicht wiederhergestellt werden. Die Datei bleibt unverändert.',
  },
  en: {
    restore: (count: number, when: string) => `Restore last good version (${when}, entries: ${count})`,
    hint: 'Entries added after that are not in it. The damaged version stays in the note’s history.',
    none: 'There is no older version that can be read. “Open as note” shows the text of the file.',
    failed: 'The version could not be restored. The file was left unchanged.',
  },
} as const

type Props<T> = { format: ManagedNoteFormat<T>; count: (document: T) => number; onRestore: (document: T) => Promise<unknown> }

/** Shown when the task list or the calendar is damaged: brings back the newest saved version that reads, on a click. */
export function ManagedNoteRestore<T>({ format, count, onRestore }: Props<T>) {
  const copy = localizedCopy(COPY.de, COPY.en)
  const [version, setVersion] = useState<ManagedVersion<T> | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    void lastGoodVersion(format, (document) => count(document) > 0).catch(() => null).then((found) => { if (!cancelled) setVersion(found) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- looked up once per damage
  }, [])
  if (version === undefined) return null
  if (version === null) return <p>{copy.none}</p>
  const restore = async () => {
    setBusy(true)
    setFailed(false)
    try {
      // What is replaced is kept first; when that fails, nothing is replaced.
      await window.fanotes.keepNoteHistoryPoint?.(format.path)
      await onRestore(version.document)
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }
  const when = new Date(version.createdAt).toLocaleString(getUiDateLocale(), { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <p className="managed-note-restore">
      <button type="button" className="homework-secondary" disabled={busy} onClick={() => void restore()}>{copy.restore(count(version.document), when)}</button>
      {' '}<small>{failed ? copy.failed : copy.hint}</small>
    </p>
  )
}
