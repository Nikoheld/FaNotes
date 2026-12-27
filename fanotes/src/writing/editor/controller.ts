// Holds the editor state, the undo history and what is saved. The UI calls
// `apply` with the result of a command; saving writes only scenes that changed
// since the last save, after stamping this writer's edits for the merge.
import { mergeManifests, retireScene, stampEdits, withRemovalTombstones } from '../model/merge'
import { mergeSceneVersions } from '../syncMerge'
import type { Scene, StoryManifest } from '../model/types'
import { clampPos, makeDoc, samePos, type Doc, type Selection } from './doc'
import type { EditorState } from './commands'
import { countRuns } from '../ui/text'
import { isStaleNoteError } from '../../lib/tabSaveFlow'
import { L } from '../ui/i18n'

export type EditKind = 'typing' | 'delete' | 'format' | 'structure' | 'paste' | 'other'

const sceneWords = (scene: Scene) => scene.paragraphs.reduce((sum, paragraph) => sum + (paragraph.deleted ? 0 : countRuns(paragraph.runs).words), 0)

type Snapshot = { manifest: StoryManifest; scenes: Map<string, Scene> }
type HistoryEntry = { before: Snapshot; after: Snapshot; selectionBefore: Selection; selectionAfter: Selection; kind: EditKind; at: number; typedSpace: boolean }

export type StorageAdapter = {
  writeManifest: (manifest: StoryManifest) => Promise<void>
  writeScene: (scene: Scene) => Promise<void>
  /**
   * What is on disk now. When it is not what this editor last wrote (sync wrote
   * another device's version meanwhile), the save merges it in instead of
   * writing over it.
   */
  readScene?: (id: string) => Promise<Scene | null>
  readManifest?: () => Promise<StoryManifest | null>
}

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
/** JSON with object keys sorted at every level, so key order (which device wrote it) does not matter. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => (value as Record<string, unknown>)[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}
/** Same content, whatever the key or paragraph order (a merge with itself sorts the paragraphs). */
const sameScene = (left: Scene, right: Scene) => canonical(mergeSceneVersions(left, left).scene) === canonical(mergeSceneVersions(right, right).scene)
const sameManifest = (left: StoryManifest, right: StoryManifest) => canonical(mergeManifests(left, left).manifest) === canonical(mergeManifests(right, right).manifest)

/** Every try met another version: the newer file stays, the text stays in the editor (and its crash journal). */
export const keepsChanging = () => new Error(L('Diese Datei der Geschichte wird gerade auch an einem anderen Ort geändert. Dein Text bleibt hier und ist noch nicht gespeichert.', 'This file of the story is being changed in another place right now. Your text stays here and is not saved yet.'))

const HISTORY_LIMIT = 500
const GROUP_MS = 1500

export class WritingController {
  state: EditorState
  private undoStack: HistoryEntry[] = []
  private redoStack: HistoryEntry[] = []
  private savedScenes: Map<string, Scene>
  private savedManifest: StoryManifest
  private listeners = new Set<() => void>()
  private saving: Promise<void> | null = null
  /** Scenes already written as tombstones after leaving the document (until they come back). */
  private retiredIds = new Set<string>()
  /** Words that came in from other devices (sync merges) since this controller was created; progress does not count them as written here. */
  foreignWords = 0
  /** Monotonic counter of document changes (for the view and autosave). */
  version = 0
  lastSaveError: string | null = null

  constructor(doc: Doc, private writer: string, selection?: Selection) {
    // Without a remembered position the caret starts in the text, not in a chapter title.
    const firstText = doc.flow.find((block) => block.ref.kind === 'para')
    const start = clampPos(doc, selection?.head ?? { block: firstText?.key ?? '', offset: 0 })
    this.state = { doc, selection: selection ?? { anchor: start, head: start }, storedMarks: null }
    this.savedScenes = new Map(doc.scenes)
    this.savedManifest = doc.manifest
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit() {
    for (const listener of [...this.listeners]) listener()
  }

  /** Applies a command result. A changed document becomes an undo step. */
  apply(next: EditorState | null, kind: EditKind = 'other', typed?: string, coalesce = false) {
    if (!next) return false
    const previous = this.state
    const docChanged = next.doc !== previous.doc
    this.state = next
    if (docChanged) {
      this.version += 1
      const now = Date.now()
      const last = this.undoStack[this.undoStack.length - 1]
      const typedSpace = Boolean(typed && /\s/u.test(typed))
      // `coalesce`: the caller says this change continues the previous one (a field typed into), which must be what the document shows now.
      const continues = (coalesce && last !== undefined && last.after.manifest === previous.doc.manifest && last.after.scenes === previous.doc.scenes) || kind === 'typing' && last?.kind === 'typing' && now - last.at < GROUP_MS && samePos(last.selectionAfter.head, previous.selection.head) && !(!typedSpace && last.typedSpace)
      if (continues) {
        last.after = { manifest: next.doc.manifest, scenes: next.doc.scenes }
        last.selectionAfter = next.selection
        last.at = now
        last.typedSpace = typedSpace
      } else {
        this.undoStack.push({
          before: { manifest: previous.doc.manifest, scenes: previous.doc.scenes },
          after: { manifest: next.doc.manifest, scenes: next.doc.scenes },
          selectionBefore: previous.selection,
          selectionAfter: next.selection,
          kind,
          at: now,
          typedSpace,
        })
        if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift()
      }
      this.redoStack = []
    }
    this.emit()
    return true
  }

  /** Moves the selection only (no undo step). */
  select(selection: Selection, keepStoredMarks = false) {
    this.state = { ...this.state, selection, storedMarks: keepStoredMarks ? this.state.storedMarks : null }
    this.emit()
  }

  canUndo() { return this.undoStack.length > 0 }
  canRedo() { return this.redoStack.length > 0 }

  undo() {
    const entry = this.undoStack.pop()
    if (!entry) return false
    this.redoStack.push(entry)
    this.restore(entry.before, entry.selectionBefore)
    return true
  }

  redo() {
    const entry = this.redoStack.pop()
    if (!entry) return false
    this.undoStack.push(entry)
    this.restore(entry.after, entry.selectionAfter)
    return true
  }

  private restore(snapshot: Snapshot, selection: Selection) {
    const doc = makeDoc(snapshot.manifest, snapshot.scenes, this.state.doc)
    this.state = { doc, selection: { anchor: clampPos(doc, selection.anchor), head: clampPos(doc, selection.head) }, storedMarks: null }
    this.version += 1
    this.emit()
  }

  /**
   * Replaces the document from outside (a sync merge, a binder edit made in a
   * panel) without losing the undo history of the editor.
   */
  replaceDoc(doc: Doc, recordUndo = true, coalesce = false) {
    this.apply({ ...this.state, doc, selection: { anchor: clampPos(doc, this.state.selection.anchor), head: clampPos(doc, this.state.selection.head) } }, recordUndo ? 'structure' : 'other', undefined, coalesce)
  }

  dirtyScenes() {
    return [...this.state.doc.scenes.values()].filter((scene) => this.savedScenes.get(scene.id) !== scene)
  }

  /** Saved scenes that left the document (an undone scene split) and still have text on disk. */
  private retiredScenes() {
    return [...this.savedScenes.values()].filter((scene) => !this.state.doc.scenes.has(scene.id) && !this.retiredIds.has(scene.id) && scene.paragraphs.some((paragraph) => !paragraph.deleted))
  }

  isDirty() {
    return this.state.doc.manifest !== this.savedManifest || this.dirtyScenes().length > 0 || this.retiredScenes().length > 0
  }

  /**
   * Dirty scenes and manifest as JSON, for the crash journal. `bases` holds the last saved
   * version of each dirty scene: recovery stamps the journal's edits against it, so they
   * count as newer than the file they were made from but not than anything written since.
   */
  journal(): { manifest: StoryManifest | null; scenes: Scene[]; bases: Scene[]; retired: string[] } | null {
    if (!this.isDirty()) return null
    const scenes = this.dirtyScenes()
    return {
      manifest: this.state.doc.manifest !== this.savedManifest ? this.state.doc.manifest : null,
      scenes,
      bases: scenes.flatMap((scene) => { const base = this.savedScenes.get(scene.id); return base ? [base] : [] }),
      // Scenes that left the document (deleted, undone split) and are not yet tombstoned on disk: without this a
      // crash before the autosave would bring their file back as a stray scene.
      retired: this.retiredScenes().map((scene) => scene.id),
    }
  }

  /** The files a save would write now, complete and stamped like a save stamps them (for a close that cannot save). */
  unsavedFiles(): { scenes: Scene[]; manifest: StoryManifest | null } {
    return {
      scenes: this.dirtyScenes().map((scene) => stampEdits(scene, this.savedScenes.get(scene.id) ?? null, this.writer)),
      manifest: this.state.doc.manifest !== this.savedManifest
        ? withRemovalTombstones(this.savedManifest, { ...this.state.doc.manifest, updatedAt: new Date().toISOString() })
        : null,
    }
  }

  /** Writes what changed. Concurrent calls wait for the running save and then save again. */
  async save(storage: StorageAdapter): Promise<boolean> {
    while (this.saving) await this.saving
    if (!this.isDirty()) return true
    let ok = true
    this.saving = (async () => {
      const doc = this.state.doc
      for (const id of [...this.retiredIds]) if (doc.scenes.has(id)) this.retiredIds.delete(id)
      const stamped = new Map<string, Scene>()
      for (const scene of this.dirtyScenes()) stamped.set(scene.id, stampEdits(scene, this.savedScenes.get(scene.id) ?? null, this.writer))
      let manifest = doc.manifest !== this.savedManifest ? { ...doc.manifest, updatedAt: new Date().toISOString() } : null
      try {
        // Another device's version on disk (written by sync since our last save) is merged, never overwritten.
        let merged = false
        // Our own stamped versions, before anything from disk is merged in: the base the
        // editor's later typing is stamped against if it has to be merged with them.
        const own = new Map(stamped)
        for (const [id, scene] of stamped) {
          const disk = storage.readScene ? await storage.readScene(id) : null
          const saved = this.savedScenes.get(id)
          if (disk && saved && !sameScene(disk, saved)) {
            stamped.set(id, mergeSceneVersions(scene, disk).scene)
            merged = true
          }
        }
        // Deleted binder nodes leave a tombstone, so another device's copy of an unchanged node does not bring them back.
        if (manifest) manifest = withRemovalTombstones(this.savedManifest, manifest)
        if (manifest && storage.readManifest) {
          const disk = await storage.readManifest()
          if (disk && disk.id === manifest.id && !sameManifest(disk, this.savedManifest)) {
            manifest = { ...mergeManifests(manifest, disk).manifest, updatedAt: manifest.updatedAt }
            manifest = withRemovalTombstones(this.savedManifest, manifest)
            merged = true
          }
        }
        // A scene that left the document (undone split) is written with tombstones only, so its file is
        // not adopted again as a stray scene (and its text is not there twice). The editor's scenes do not change.
        const retired = new Map<string, Scene>()
        for (const saved of this.retiredScenes()) {
          let next = retireScene(saved, this.writer)
          const disk = storage.readScene ? await storage.readScene(saved.id) : null
          if (disk && !sameScene(disk, saved)) next = mergeSceneVersions(next, disk).scene
          retired.set(saved.id, next)
        }
        // A version that comes between the look above and the write is refused by the vault: it is merged in, then written.
        const writeSeen = async <T>(value: T, write: (value: T) => Promise<void>, look: (value: T) => Promise<T>): Promise<T> => {
          for (let attempt = 0; ; attempt += 1) {
            try {
              await write(value)
              return value
            } catch (error) {
              if (!isStaleNoteError(error)) throw error
              if (attempt >= 3) throw keepsChanging()
              value = await look(value)
              merged = true
            }
          }
        }
        const lookAtScene = async (scene: Scene) => {
          const disk = await storage.readScene?.(scene.id)
          return disk ? mergeSceneVersions(scene, disk).scene : scene
        }
        for (const scenes of [stamped, retired]) for (const [id, scene] of [...scenes]) scenes.set(id, await writeSeen(scene, storage.writeScene, lookAtScene))
        if (manifest) manifest = await writeSeen(manifest, storage.writeManifest, async (mine) => {
          const disk = await storage.readManifest?.()
          return disk && disk.id === mine.id ? withRemovalTombstones(this.savedManifest, { ...mergeManifests(mine, disk).manifest, updatedAt: mine.updatedAt }) : mine
        })
        for (const scene of retired.values()) { this.savedScenes.set(scene.id, scene); this.retiredIds.add(scene.id) }
        for (const scene of stamped.values()) this.savedScenes.set(scene.id, scene)
        if (manifest) this.savedManifest = manifest
        this.lastSaveError = null
        // Keep the stamped versions in the editor so the next save compares against them.
        if (this.state.doc === doc) {
          const scenes = new Map(doc.scenes)
          for (const scene of stamped.values()) {
            scenes.set(scene.id, scene)
            const before = own.get(scene.id)
            if (before && before !== scene) this.foreignWords += sceneWords(scene) - sceneWords(before)
          }
          const nextDoc = makeDoc(manifest ?? doc.manifest, scenes, doc)
          this.state = { ...this.state, doc: nextDoc, selection: merged ? { anchor: clampPos(nextDoc, this.state.selection.anchor), head: clampPos(nextDoc, this.state.selection.head) } : this.state.selection }
          // Stamped and saved are the same objects now.
          for (const scene of stamped.values()) this.savedScenes.set(scene.id, nextDoc.scenes.get(scene.id)!)
          this.savedManifest = nextDoc.manifest
          this.rebaseHistory(doc, nextDoc)
          if (merged) {
            // As in `absorb`: undoing past a merge would delete the other device's text.
            this.undoStack = []
            this.redoStack = []
            this.version += 1
          }
        } else if (merged) {
          // The writer went on typing during the save: what was merged in still has to reach the editor.
          this.mergeIn([...stamped.values()], manifest, false, own)
          this.undoStack = []
          this.redoStack = []
        }
      } catch (error) {
        ok = false
        this.lastSaveError = error instanceof Error ? error.message : String(error)
      }
    })()
    try {
      await this.saving
    } finally {
      this.saving = null
      this.emit()
    }
    return ok
  }

  isSaving() { return this.saving !== null }

  /**
   * Versions sync wrote to disk (another device's edits, already merged with
   * ours on disk) are merged into the open document. A scene or manifest with no
   * unsaved edits counts as saved afterwards; one with unsaved edits stays dirty
   * and its next save writes the merge.
   */
  absorb(scenes: Scene[], manifest: StoryManifest | null) {
    const wasDirty = this.isDirty()
    const changed = this.mergeIn(scenes, manifest, true)
    // The document can turn clean without changing (it already equals what is on disk): listeners
    // (the Android busy report) must hear that too.
    if (!changed && wasDirty && !this.isDirty()) this.emit()
    if (changed) {
      // Undo would put back a document without the other device's text, and the next save would
      // record that as deleting it. The history ends here.
      this.undoStack = []
      this.redoStack = []
      this.emit()
    }
    return changed
  }

  /**
   * `bases`: per scene, the version the editor's current text was made from (default: the
   * last saved one). Unsaved edits are stamped against it first, so the merge sees them as
   * newer, and paragraphs only the other version has are not taken for deletions.
   */
  private mergeIn(scenes: Scene[], manifest: StoryManifest | null, markSaved = false, bases?: Map<string, Scene>) {
    const doc = this.state.doc
    const nextScenes = new Map(doc.scenes)
    let changed = false
    for (const disk of scenes) {
      const current = doc.scenes.get(disk.id)
      const saved = this.savedScenes.get(disk.id)
      const clean = current !== undefined && current === saved
      const base = bases?.get(disk.id) ?? saved ?? null
      const ours = current && !clean ? stampEdits(current, base, this.writer) : current
      const next = ours ? mergeSceneVersions(ours, disk).scene : disk
      const nextIsCurrent = current !== undefined && sameJson(next, current)
      if (!nextIsCurrent) {
        nextScenes.set(disk.id, next)
        changed = true
        this.foreignWords += sceneWords(next) - (current ? sceneWords(current) : 0)
      }
      if (markSaved) {
        // What is on disk is now the saved base. The scene counts as saved only when it is
        // exactly that; otherwise (unsaved typing, or our text missing on disk because sync
        // wrote over a save that finished during its download) it stays dirty and is saved
        // again, stamped against the disk version so the other device's paragraphs are not
        // taken for our edits.
        const shown = nextIsCurrent ? current! : next
        const target = sameScene(shown, disk) ? shown : disk
        if (this.savedScenes.get(disk.id) !== target) {
          this.savedScenes.set(disk.id, target)
          if (target !== shown) changed = true
        }
      }
    }
    let nextManifest = doc.manifest
    if (manifest && manifest.id === doc.manifest.id) {
      const clean = doc.manifest === this.savedManifest
      // Unsaved manifest edits are the newest: they get today's stamp before the merge.
      const ours = clean ? doc.manifest : { ...doc.manifest, updatedAt: new Date().toISOString() }
      const merged = mergeManifests(ours, manifest).manifest
      const mergedIsCurrent = sameJson(merged, doc.manifest)
      if (!mergedIsCurrent) {
        nextManifest = merged
        changed = true
      }
      if (markSaved) {
        const shown = mergedIsCurrent ? doc.manifest : merged
        const target = sameManifest(shown, manifest) ? shown : manifest
        if (this.savedManifest !== target) {
          this.savedManifest = target
          if (target !== shown) changed = true
        }
      }
    }
    if (!changed) return false
    const nextDoc = makeDoc(nextManifest, nextScenes, this.state.doc)
    this.state = { ...this.state, doc: nextDoc, selection: { anchor: clampPos(nextDoc, this.state.selection.anchor), head: clampPos(nextDoc, this.state.selection.head) } }
    this.version += 1
    return true
  }

  /** History entries that pointed at the unstamped doc now point at the stamped one. */
  private rebaseHistory(from: Doc, to: Doc) {
    for (const entry of [...this.undoStack, ...this.redoStack]) {
      if (entry.after.scenes === from.scenes) entry.after = { manifest: to.manifest, scenes: to.scenes }
      if (entry.before.scenes === from.scenes) entry.before = { manifest: to.manifest, scenes: to.scenes }
    }
  }
}
