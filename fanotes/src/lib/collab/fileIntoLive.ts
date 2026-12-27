// A shared note's file can hold text its live document never got: it was written while its writer was not in the session
// (a tablet, a closed note, an older app). When the note is opened together, that text is merged into the live document,
// line by line. Whole lines only: a handwriting anchor or an embedded block is taken as it is or not at all.
import * as Y from 'yjs'
import { lineEdits, mergeFileText, shortHash } from '../sync/liveText'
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
