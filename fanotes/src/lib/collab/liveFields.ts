// Text boxes of a live link-share note as a CRDT (share-live.mjs `fields` / `fdead`): one map entry per box id
// holding the box as JSON (last writer wins per box), and a tombstone per deleted box so a stale copy of the
// file cannot bring it back. A box without text is not shared until something is typed into it.
import * as Y from 'yjs'

export type LiveFieldLike = { id: string; text: string } & Record<string, unknown>

export const FIELDS_LOCAL = 'live-fields-local'

const shareable = (field: LiveFieldLike) => typeof field.id === 'string' && /^[\w.:-]{1,96}$/u.test(field.id) && field.text.trim() !== ''

export class LiveFields<F extends LiveFieldLike> {
  private readonly fields: Y.Map<string>
  private readonly dead: Y.Map<boolean>
  /** Box id -> the JSON both this device and the document had last. */
  private known = new Map<string, string>()
  private readonly listener: (event: Y.YMapEvent<string>, transaction: Y.Transaction) => void

  constructor(
    private readonly doc: Y.Doc,
    private readonly onRemote: (fields: F[]) => void,
    private readonly revive: (value: Record<string, unknown>) => F | null = (value) => value as F,
  ) {
    this.fields = doc.getMap('fields') as Y.Map<string>
    this.dead = doc.getMap('fdead') as Y.Map<boolean>
    this.listener = (_event, transaction) => {
      if (transaction.origin === FIELDS_LOCAL) return
      const next = this.current()
      this.known = new Map(next.map((field) => [field.id, JSON.stringify(field)]))
      this.onRemote(next)
    }
    this.fields.observe(this.listener)
  }

  destroy() {
    this.fields.unobserve(this.listener)
  }

  /** The boxes in the document, by id. */
  current(): F[] {
    const list: F[] = []
    this.fields.forEach((json, id) => {
      if (this.dead.has(id)) return
      try {
        const value = JSON.parse(json) as Record<string, unknown>
        const field = this.revive({ ...value, id })
        if (field) list.push(field)
      } catch { /* a broken entry is skipped */ }
    })
    return list.sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  /**
   * First attach: this device's boxes join the document unless it holds a newer copy or the box was deleted;
   * returns what the page should show (the document's boxes, plus local boxes that have no text yet).
   */
  attach(local: readonly F[]): F[] {
    this.doc.transact(() => {
      for (const field of local) {
        if (!shareable(field) || this.dead.has(field.id)) continue
        const json = JSON.stringify(field)
        const existing = this.fields.get(field.id)
        if (existing === json) continue
        if (existing) {
          let theirs = 0
          try { theirs = Number((JSON.parse(existing) as { updatedAt?: unknown }).updatedAt) || 0 } catch { theirs = 0 }
          const mine = Number(field.updatedAt) || 0
          if (mine <= theirs) continue
        }
        this.fields.set(field.id, json)
      }
    }, FIELDS_LOCAL)
    const merged = this.current()
    this.known = new Map(merged.map((field) => [field.id, JSON.stringify(field)]))
    const ids = new Set(merged.map((field) => field.id))
    return [...merged, ...local.filter((field) => !ids.has(field.id) && field.text.trim() === '')]
  }

  /** The page's boxes changed: new and changed boxes go in, removed ones are deleted with a tombstone. */
  push(local: readonly F[]) {
    const now = new Map<string, string>()
    for (const field of local) {
      // A box that was shared and has been emptied is an explicit change (empty text), so the old text cannot come back.
      if (shareable(field) || (this.known.has(field.id) && typeof field.id === 'string' && /^[\w.:-]{1,96}$/u.test(field.id))) now.set(field.id, JSON.stringify(field))
    }
    const changes: Array<[string, string]> = []
    for (const [id, json] of now) if (this.known.get(id) !== json && !this.dead.has(id)) changes.push([id, json])
    const removed = [...this.known.keys()].filter((id) => !now.has(id) && !local.some((field) => field.id === id))
    if (!changes.length && !removed.length) return
    this.doc.transact(() => {
      for (const [id, json] of changes) this.fields.set(id, json)
      for (const id of removed) {
        this.fields.delete(id)
        this.dead.set(id, true)
      }
    }, FIELDS_LOCAL)
    for (const [id, json] of changes) this.known.set(id, json)
    for (const id of removed) this.known.delete(id)
  }
}
