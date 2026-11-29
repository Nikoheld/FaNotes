import { useEffect, useRef } from 'react'
import type { LiveNote } from '../lib/collab/liveNotes'
import type { LiveFields } from '../lib/collab/liveFields'
import { parseNoteTextFields, type NoteTextField } from '../lib/noteTextField'

/**
 * Text boxes of an open note shared live through a link share (whose server keeps them in the live document):
 * this person's boxes go out as they change, the others' arrive and are saved like a local edit. Loaded on
 * demand with the live note; does nothing for notes that are not shared that way.
 */
export function useLiveTextFields(
  note: LiveNote | null,
  /** The note's stored boxes have been read: before that an empty list would look like everything was deleted. */
  ready: boolean,
  fields: readonly NoteTextField[],
  fieldsRef: { current: NoteTextField[] },
  apply: (next: NoteTextField[]) => void,
) {
  const liveRef = useRef<LiveFields<NoteTextField> | null>(null)
  const applyRef = useRef(apply)
  applyRef.current = apply
  const active = Boolean(note && note.inkLive && ready)

  useEffect(() => {
    if (!note || !note.inkLive || !ready) return undefined
    let cancelled = false
    let live: LiveFields<NoteTextField> | null = null
    void import('../lib/collab/liveFields').then(({ LiveFields }) => {
      if (cancelled) return
      const revive = (value: Record<string, unknown>) => parseNoteTextFields([value])[0] ?? null
      live = new LiveFields<NoteTextField>(note.channel.doc, (remote) => {
        const ids = new Set(remote.map((field) => field.id))
        // Boxes still being typed (no text yet) stay on the page.
        const next = parseNoteTextFields([...remote, ...fieldsRef.current.filter((field) => !ids.has(field.id) && field.text.trim() === '')])
        applyRef.current(next)
      }, revive)
      liveRef.current = live
      const merged = parseNoteTextFields(live.attach(fieldsRef.current))
      const same = merged.length === fieldsRef.current.length && merged.every((field, index) => JSON.stringify(field) === JSON.stringify(fieldsRef.current[index]))
      if (!same) applyRef.current(merged)
    })
    return () => {
      cancelled = true
      live?.destroy()
      if (liveRef.current === live) liveRef.current = null
    }
  }, [note, ready, fieldsRef])

  useEffect(() => {
    if (!active || !note?.canWrite) return
    liveRef.current?.push(fields)
  }, [active, fields, note])
}
