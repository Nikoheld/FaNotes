// A shared note's file can hold text its live document never got: it was written while its writer was not in the session
// (a tablet, a closed note, an older app). When the note is opened together, that text is merged into the live document,
// line by line. Whole lines only: a handwriting anchor or an embedded block is taken as it is or not at all.
import * as Y from 'yjs'
import { holdsChanges, lineEdits, mergeFileText, shortHash } from '../sync/liveText'
import type { ShareTextEdit } from '../sync/shareMerge.mjs'
import { minimalReplacement } from '../textReplacement'

const editedBy = (source: Uint8Array, edits: ShareTextEdit[], client: number) => {
  const fork = new Y.Doc()
  Y.applyUpdate(fork, source)
  const known = fork.store.clients.has(client)
  fork.clientID = client
  const vector = Y.encodeStateVector(fork)
  fork.transact(() => {
    const text = fork.getText('text')
    for (let index = edits.length - 1; index >= 0; index -= 1) {
      const edit = edits[index]
      if (edit.to > edit.from) text.delete(edit.from, edit.to - edit.from)
      if (edit.insert) text.insert(edit.from, edit.insert)
    }
  })
  return { fork, known, update: Y.encodeStateAsUpdate(fork, vector) }
}

/**
 * The edits as an update that is the same on every device: its author is worked out from what is inserted and where. Two people
 * who take the same file into the same text at the same moment make one edit, not two. Null: this very edit was made before.
 */
const sameEverywhere = (source: Uint8Array, edits: ShareTextEdit[]) => {
  const probe = editedBy(source, edits, new Y.Doc().clientID)
  const me = probe.fork.clientID
  const id = (value: Y.ID | null) => (value ? `${value.client === me ? 'me' : value.client}:${value.clock}` : '-')
  const made = (probe.fork.store.clients.get(me) ?? []).map((struct) => (struct instanceof Y.Item
    ? [id(struct.origin), id(struct.rightOrigin), struct.length, struct.content.getContent().join('')] : [struct.length]))
  probe.fork.destroy()
  // Only lines taken out: that is the same edit whoever makes it.
  if (!made.length) return probe.update
  const again = editedBy(source, edits, shortHash(JSON.stringify(made)))
  again.fork.destroy()
  return again.known ? null : again.update
}

/** Lines the app wrote: a comment (handwriting anchor, worksheet, embedded data, also over several lines) or an embedded picture. */
const machineLines = (text: string, from: number, to: number) => {
  const start = text.lastIndexOf('\n', from - 1) + 1
  const next = text.indexOf('\n', to)
  const end = next < 0 ? text.length : next
  for (const match of text.matchAll(/<!--[\s\S]*?(?:-->|$)/gu)) if (match.index <= end && match.index + match[0].length >= start) return true
  return /!\[|-->/u.test(text.slice(start, end))
}

/**
 * The same for a file that was changed from exactly the text of `state` (the live document as this device left it): the one place
 * that differs is changed there, so typing in one line by both stays one line. Null when that place is a line the app wrote.
 */
export const spanUpdate = (state: Uint8Array, before: string, file: string): { update: Uint8Array | null } | null => {
  const span = minimalReplacement(before, file)
  if (machineLines(before, span.from, span.to) || machineLines(file, span.from, span.from + span.insert.length)) return null
  return { update: sameEverywhere(state, [span]) }
}

/**
 * What was typed here without a connection can reach the room a second time: somebody in the session took it in from this person's file.
 * Then this device's own copy is not needed. Looked at when the note is opened, and for a moment after it (`drop`), because both can
 * happen at once. `cached`: the live document as this device left it, `own` its text, `server`: what the room had without it.
 */
export const unsentText = (server: Uint8Array, cached: Uint8Array, own: string) => {
  const room = new Y.Doc()
  Y.applyUpdate(room, server)
  const there = Y.decodeStateVector(Y.encodeStateVector(room))
  const left = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(cached))
  /** The pieces of a text, told apart: known to both, only typed here before, and everything newer. */
  const pieces = (doc: Y.Doc) => {
    const out: { text: string; kind: 'both' | 'unsent' | 'new' }[] = []
    for (let item = doc.getText('text')._start; item; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentString)) continue
      const { client, clock } = item.id
      const { str } = item.content
      const inRoom = Math.max(0, Math.min(str.length, (there.get(client) ?? 0) - clock))
      const here = Math.max(0, Math.min(str.length, (left.get(client) ?? 0) - clock))
      const both = Math.min(inRoom, here)
      if (both) out.push({ text: str.slice(0, both), kind: 'both' })
      if (here > both) out.push({ text: str.slice(both, here), kind: 'unsent' })
      if (str.length > here) out.push({ text: str.slice(here), kind: 'new' })
    }
    return out
  }
  const base = pieces(room).filter(({ kind }) => kind === 'both').map(({ text }) => text).join('')
  room.destroy()
  return {
    /** Takes this device's copy out of the document when the rest of it holds every change made here. Returns whether it did. */
    drop: (doc: Y.Doc, origin: unknown) => {
      const now = pieces(doc)
      if (!now.some(({ kind }) => kind === 'unsent')) return false
      if (!holdsChanges(base, now.filter(({ kind }) => kind !== 'unsent').map(({ text }) => text).join(''), own)) return false
      doc.transact(() => {
        const text = doc.getText('text')
        let at = 0
        for (const piece of now) {
          if (piece.kind === 'unsent') text.delete(at, piece.text.length)
          else at += piece.text.length
        }
      }, origin)
      return true
    },
  }
}

const lineCounts = (text: string) => JSON.stringify(text.split('\n').filter((line) => line.trim()).sort())

/**
 * The update that brings the file's text into the live document; null when it holds it already. `server`: the state of the room
 * without what only this device has. The edit is made on that one where the result is the same, so another device that takes the
 * file in at this moment makes the very same edit.
 */
export const fileUpdate = (doc: Y.Doc, server: Uint8Array | null, base: string | null, file: string): Uint8Array | null => {
  const shared = doc.getText('text').toString()
  const merged = mergeFileText(base, shared, file)
  if (merged === shared) return null
  const state = Y.encodeStateAsUpdate(doc)
  if (server) {
    const room = new Y.Doc()
    Y.applyUpdate(room, server)
    const there = room.getText('text').toString()
    room.destroy()
    const edits = lineEdits(there, mergeFileText(base, there, file))
    const update = edits.length ? sameEverywhere(server, edits) : null
    if (update) {
      const tried = new Y.Doc()
      Y.applyUpdate(tried, state)
      Y.applyUpdate(tried, update)
      const same = lineCounts(tried.getText('text').toString()) === lineCounts(merged)
      tried.destroy()
      if (same) return update
    }
  }
  return sameEverywhere(state, lineEdits(shared, merged))
}
