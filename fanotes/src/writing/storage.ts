// Story projects in the vault: `Name.story/story.json` and
// `Name.story/scenes/<id>.json`. The host (Electron main, the browser vault)
// only allows reads and writes inside a `.story` folder.
import { keepsChanging, type StorageAdapter } from './editor/controller'
import { newStory, type NewStoryOptions } from './model/defaults'
import { mergeScenes, retireScene, stampEdits } from './model/merge'
import { mergeableManifest, mergeableScene } from './syncMerge'
import { binderSceneIds, sanitizeManifest, sanitizeScene } from './model/sanitize'
import { newId } from './model/ids'
import { STORY_EXTENSION, type BinderNode, type Comment, type Scene, type StoryManifest, type StoryProject } from './model/types'
import { L } from './ui/i18n'
import { bibleFileOf, biblePath, mergeBibleEntry, sanitizeBibleEntry, serializeBibleEntry, type BibleEntry } from './model/bible'
import { isProgressFile, progressPath, sanitizeProgress, type ProgressFile } from './model/progress'
import { noteTextFingerprint } from '../../electron/noteTextMark.mjs'
import { isStaleNoteError } from '../lib/tabSaveFlow'
import { sanitizeSnapshot, snapshotFileOf, snapshotPath, type Snapshot } from './model/snapshots'

export type StoryHost = {
  read: (path: string) => Promise<string | null>
  /** `expect`: the versions the file may hold (types.ts); a newer one refuses the write. Hosts without it write as they are told. */
  write: (path: string, content: string, guard?: { expect: string[] }) => Promise<void>
  list: (storyPath: string) => Promise<string[]>
  create: (parentFolder: string, name: string, files?: Record<string, string>) => Promise<string>
}

export const storyHost = (): StoryHost | null => {
  const api = typeof window !== 'undefined' ? window.fanotes : undefined
  if (!api?.storyRead || !api.storyWrite || !api.storyList || !api.storyCreate) return null
  return {
    read: (path) => api.storyRead!(path),
    write: (path, content, guard) => api.storyWrite!(path, content, guard),
    list: (storyPath) => api.storyList!(storyPath),
    create: (parent, name, files) => api.storyCreate!(parent, name, files),
  }
}

export const isStoryPath = (path: string) => path.toLocaleLowerCase('en-US').endsWith(STORY_EXTENSION)
export const storyTitleFromPath = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.story$/iu, '')
export const manifestPath = (storyPath: string) => `${storyPath}/story.json`
export const scenePath = (storyPath: string, sceneId: string) => `${storyPath}/scenes/${sceneId}.json`

export type LoadedProject = StoryProject & {
  /** Scenes the binder names whose file is not here (yet): kept out of the editor, never overwritten. */
  missing: string[]
  /** Scene files that no binder node named; they were added to a "found" folder. */
  recovered: string[]
  /** The manifest was repaired or extended and should be saved. */
  manifestChanged: boolean
  /** Every file in the story folder, relative to it (bible, snapshots, progress are loaded from this). */
  files: string[]
}

/** `onManifest` runs as soon as story.json is read, before the scenes (the editor starts loading the story's hyphenation patterns there). */
export const loadProject = async (host: StoryHost, path: string, labels: { recovered: string }, onManifest?: (manifest: StoryManifest) => void): Promise<LoadedProject> => {
  const raw = await host.read(manifestPath(path))
  if (raw === null) throw new Error(L('Diese Geschichte ist (noch) nicht vollständig auf diesem Gerät: story.json fehlt.', 'This story is not (yet) complete on this device: story.json is missing.'))
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(L('story.json ist beschädigt. Die Szenen sind unverändert.', 'story.json is damaged. The scenes are unchanged.'))
  }
  let manifest = sanitizeManifest(parsed)
  if (!manifest) throw new Error(L('story.json ist keine FaNotes-Geschichte.', 'story.json is not a FaNotes story.'))
  onManifest?.(manifest)
  const files = await host.list(path)
  const sceneFiles = files.filter((file) => /^scenes\/[0-9a-z]{6,40}\.json$/u.test(file))
  const scenes = new Map<string, Scene>()
  for (const file of sceneFiles) {
    const id = file.slice(7, -5)
    const text = await host.read(`${path}/${file}`)
    if (text === null) continue
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      continue
    }
    const scene = sanitizeScene(value, id)
    if (scene) scenes.set(scene.id, scene)
  }
  const named = new Set(binderSceneIds(manifest.binder))
  // A scene file no binder node names and that holds no text (an undone split leaves one, as tombstones) is not adopted.
  for (const [id, scene] of scenes) {
    if (named.has(id)) continue
    const empty = scene.paragraphs.every((paragraph) => paragraph.deleted || !paragraph.runs.some((run) => run.text || run.m?.fn)) && !Object.keys(scene.footnotes ?? {}).length && !Object.values(scene.comments ?? {}).some((note) => !note.deleted)
    if (empty) scenes.delete(id)
  }
  const missing = [...named].filter((id) => !scenes.has(id))
  const recovered = [...scenes.keys()].filter((id) => !named.has(id))
  let manifestChanged = false
  if (recovered.length) {
    const removedMarks = manifest.removed
    const folder: BinderNode = {
      id: newId(),
      kind: 'folder',
      title: labels.recovered,
      children: recovered.map((id, index) => ({ id, kind: 'scene', title: removedMarks?.[id]?.title || `${labels.recovered} ${index + 1}` })),
    }
    manifest = { ...manifest, binder: [...manifest.binder, folder] }
    manifestChanged = true
  }
  return { path, manifest, scenes, missing, recovered, manifestChanged, files }
}

const readJson = async (host: StoryHost, path: string): Promise<unknown> => {
  const text = await host.read(path)
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Reads many files, a few at a time. */
const readAll = async <T>(paths: string[], read: (path: string) => Promise<T | null>, concurrency = 8) => {
  const out: T[] = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, async () => {
    while (next < paths.length) {
      const value = await read(paths[next++])
      if (value !== null) out.push(value)
    }
  }))
  return out
}

/** Characters, places and events by id (a damaged file is skipped, not overwritten). */
export const loadBible = async (host: StoryHost, path: string, files: string[]) => {
  const entries = await readAll(files.filter((file) => bibleFileOf(file)), async (file) => {
    const entry = sanitizeBibleEntry(await readJson(host, `${path}/${file}`))
    return entry && entry.id === bibleFileOf(file)!.id ? entry : null
  })
  return new Map(entries.map((entry) => [entry.id, entry]))
}

const asRead = (text: string | null) => ({ expect: text === null ? [] : [noteTextFingerprint(text)] })

/**
 * Writes a bible entry. `known` is what this window read or wrote last: when another program changed the file since, both are
 * put together (mergeBibleEntry). Resolves to the entry as it is written.
 */
export const writeBibleEntry = async (host: StoryHost, path: string, entry: BibleEntry, known: BibleEntry | null): Promise<BibleEntry> => {
  const file = biblePath(path, entry.kind, entry.id)
  for (let attempt = 0; ; attempt += 1) {
    const text = await host.read(file)
    let disk: BibleEntry | null = null
    try { disk = text === null ? null : sanitizeBibleEntry(JSON.parse(text)) } catch { /* damaged: written anew, as before */ }
    const next = disk && known && JSON.stringify(disk) !== JSON.stringify(known) ? mergeBibleEntry(known, entry, disk) : entry
    try {
      await host.write(file, serializeBibleEntry(next), asRead(text))
      return next
    } catch (error) {
      if (!isStaleNoteError(error)) throw error
      if (attempt >= 3) throw keepsChanging()
    }
  }
}

/** Snapshot stamps of a scene, newest first (the files are read when opened). */
export const snapshotStamps = (files: string[], sceneId: string) => files.flatMap((file) => {
  const found = snapshotFileOf(file)
  return found && found.sceneId === sceneId ? [found.stamp] : []
}).sort().reverse()

export const readSnapshot = async (host: StoryHost, path: string, sceneId: string, stamp: string): Promise<Snapshot | null> => {
  const snapshot = sanitizeSnapshot(await readJson(host, snapshotPath(path, sceneId, stamp)))
  return snapshot && snapshot.sceneId === sceneId ? snapshot : null
}

export const writeSnapshot = (host: StoryHost, path: string, snapshot: Snapshot) => host.write(snapshotPath(path, snapshot.sceneId, snapshot.stamp), `${JSON.stringify(snapshot)}\n`)

/** Every device's progress file. */
export const loadProgress = (host: StoryHost, path: string, files: string[]) => readAll(files.filter(isProgressFile), async (file) => sanitizeProgress(await readJson(host, `${path}/${file}`)))

export const writeProgress = (host: StoryHost, path: string, progress: ProgressFile) => host.write(progressPath(path, progress.writer), `${JSON.stringify(progress)}\n`)

const readOrNull = async <T>(host: StoryHost, file: string, accept: (value: unknown) => T | null): Promise<T | null> => {
  try {
    const text = await host.read(file)
    return text === null ? null : accept(JSON.parse(text))
  } catch {
    return null
  }
}

const manifestText = (manifest: StoryManifest) => `${JSON.stringify(manifest, null, 1)}\n`
const sceneText = (scene: Scene) => `${JSON.stringify(scene)}\n`

export const storageAdapter = (host: StoryHost, path: string): StorageAdapter => {
  // What each file held when it was last looked at. A file that could not be read counts as "not there": when it is there after
  // all, the write is refused instead of replacing what nobody saw.
  const seen = new Map<string, string | null>()
  const read = async <T>(file: string, accept: (value: unknown) => T | null) => {
    seen.set(file, null)
    return readOrNull({ ...host, read: async (name) => { const text = await host.read(name); seen.set(file, text); return text } }, file, accept)
  }
  const write = async (file: string, text: string) => {
    const before = seen.get(file)
    await host.write(file, text, before === undefined ? undefined : asRead(before))
    seen.set(file, text)
  }
  return {
    writeManifest: (manifest: StoryManifest) => write(manifestPath(path), manifestText(manifest)),
    writeScene: (scene: Scene) => write(scenePath(path, scene.id), sceneText(scene)),
    readScene: (id: string) => read(scenePath(path, id), (value) => mergeableScene(value, id)),
    readManifest: () => read(manifestPath(path), mergeableManifest),
  }
}

/**
 * A new story with all its files. The computer's app writes them with the story itself, as one note file; the browser vault and
 * the tablet only make the folder. So a file that is not there yet is written after it.
 */
const createWhole = async (host: StoryHost, parentFolder: string, title: string, story: { manifest: StoryManifest; scenes: Scene[] }) => {
  const safe = title.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 120) || 'Geschichte'
  const files = { ...Object.fromEntries(story.scenes.map((scene) => [scenePath('', scene.id).slice(1), sceneText(scene)])), 'story.json': manifestText(story.manifest) }
  const path = await host.create(parentFolder, `${safe}${STORY_EXTENSION}`, files)
  const there = new Set(await host.list(path))
  // story.json last: a story that has it is complete.
  for (const [file, content] of Object.entries(files)) if (!there.has(file)) await host.write(`${path}/${file}`, content)
  return path
}

/** Creates `Title.story` in a folder with its first chapter and scene. */
export const createProject = async (host: StoryHost, parentFolder: string, options: Omit<NewStoryOptions, 'deviceId'> & { deviceId: string }) => {
  return createWhole(host, parentFolder, options.title, newStory(options))
}

/** Writes an imported story (DOCX, Markdown, text) as `Title.story` in a folder. */
export const saveImportedProject = async (host: StoryHost, parentFolder: string, story: { manifest: StoryManifest; scenes: Scene[] }) => {
  return createWhole(host, parentFolder, story.manifest.title, story)
}

// ── Crash journal ──────────────────────────────────────────────────────────

const journalKey = (path: string) => `fanotes.writing.journal.v1:${path}`

export const writeJournal = (path: string, entry: { manifest: StoryManifest | null; scenes: Scene[]; bases?: Scene[]; retired?: string[] } | null) => {
  try {
    if (!entry) localStorage.removeItem(journalKey(path))
    else localStorage.setItem(journalKey(path), JSON.stringify({ at: Date.now(), ...entry }))
  } catch {
    // Storage full or blocked: the autosave still runs.
  }
}

const stable = (value: unknown): string => JSON.stringify(value, (_key, inner) => (inner && typeof inner === 'object' && !Array.isArray(inner)
  ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : inner))

/** Footnotes and comments are not part of the paragraph comparison of `mergeScenes`. */
export const sidecarsDiffer = (merged: Scene, disk: Scene) => (
  stable(merged.footnotes ?? {}) !== stable(disk.footnotes ?? {}) || stable(merged.comments ?? {}) !== stable(disk.comments ?? {})
)

/**
 * Unsaved edits from a session that ended before its last save. They are
 * merged into the files paragraph by paragraph (nothing is overwritten).
 */
export const recoverJournal = (path: string, project: LoadedProject, writer = 'journal'): { scenes: Map<string, Scene>; manifest: StoryManifest; recovered: number; retired?: number } => {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(journalKey(path))
  } catch {
    raw = null
  }
  if (!raw) return { scenes: project.scenes, manifest: project.manifest, recovered: 0 }
  let parsed: { manifest?: unknown; scenes?: unknown[]; bases?: unknown[]; retired?: unknown[] }
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { scenes: project.scenes, manifest: project.manifest, recovered: 0 }
  }
  const scenes = new Map(project.scenes)
  let recovered = 0
  let retiredCount = 0
  // The saved versions the journal's edits were made from.
  const bases = new Map<string, Scene>()
  for (const value of Array.isArray(parsed.bases) ? parsed.bases : []) {
    const base = mergeableScene(value)
    if (base) bases.set(base.id, base)
  }
  for (const value of parsed.scenes ?? []) {
    let scene = sanitizeScene(value)
    if (!scene) continue
    // The journal holds unstamped text. Stamped against the version it grew from, its edits count as newer
    // than that version (so they win over it, and an unsaved deletion stays deleted) but stay concurrent
    // with anything written to the file since (both texts are kept).
    const base = bases.get(scene.id)
    if (base) scene = stampEdits(scene, base, writer)
    const disk = scenes.get(scene.id)
    // A live comment on both sides: the journal copy only wins when the writer changed it since the base;
    // otherwise it is stale and the disk copy (maybe resolved or reopened elsewhere) stays.
    const journalComment = (mine: Comment, theirs: Comment) => {
      const was = base?.comments?.[mine.id]
      return was && JSON.stringify(was) !== JSON.stringify(mine) ? mine : theirs
    }
    const merged = disk ? mergeScenes(scene, disk, journalComment) : null
    if (!merged || merged.changedFromRight || (disk && sidecarsDiffer(merged.scene, disk))) {
      scenes.set(scene.id, merged?.scene ?? scene)
      recovered += 1
    }
  }
  const journalManifest = parsed.manifest ? sanitizeManifest(parsed.manifest) : null
  const manifest = journalManifest && journalManifest.updatedAt >= project.manifest.updatedAt ? journalManifest : project.manifest
  // Scenes the writer removed before the crash: tombstone their text, but only when the adopted manifest really
  // drops them and the journal holds no edit of them (text that is still referenced is never touched).
  if (manifest === journalManifest && journalManifest) {
    const named = new Set(binderSceneIds(journalManifest.binder))
    const edited = new Set((parsed.scenes ?? []).map((value) => (value && typeof value === 'object' ? (value as { id?: unknown }).id : null)))
    for (const id of Array.isArray(parsed.retired) ? parsed.retired : []) {
      if (typeof id !== 'string' || named.has(id) || edited.has(id)) continue
      const disk = scenes.get(id)
      if (!disk || !disk.paragraphs.some((paragraph) => !paragraph.deleted)) continue
      scenes.set(id, retireScene(disk, writer))
      retiredCount += 1
    }
  }
  return { scenes, manifest, recovered, retired: retiredCount }
}
