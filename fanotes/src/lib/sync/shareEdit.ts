// Desktop half of an editable share: folder, account or typed name, and the
// live document two people edit at once. Copy and live shares do not use this.
// The website paints the browser questions from public/share/share-link.js.
// This module is what FaNotes runs after fanotes://share/<id>.

import type { NoteTextField } from '../noteTextField'
import {
  shareApiUrl,
  type ShareInk,
  type ShareNoteExtras,
  type SharePayload,
  type SharePort,
  type ShareTextField,
} from './share'
import { mergeShareNotes } from './shareMerge.mjs'

export const SHARE_DESKTOP_PROMPTS = {
  folder: 'In welchem Ordner soll die geteilte Datei liegen?',
  identity: 'Konto anlegen oder nur einen Namen eintragen?',
  account: 'Konto anlegen',
  nameOnly: 'Nur einen Namen eintragen',
  canEdit: 'Personen, die bearbeiten können',
  editingNow: 'Gerade am Bearbeiten',
} as const

export const parseShareProtocol = (value: string) => {
  const match = /fanotes:\/\/share\/([a-f0-9]{32})/iu.exec(String(value || ''))
  return match ? match[1].toLowerCase() : ''
}

export type ShareEditorRecord = { name: string; account?: string }

export type PlacedShareFile = {
  relativePath: string
  sharePath: string
  title: string
  content: string
  ink?: ShareInk
  textFields?: ShareTextField[]
} & ShareNoteExtras

/** The extension a joiner's copy of a shared note gets: a PDF note stays a PDF, a picture becomes a note holding it. */
const placedExtension = (type: ShareNoteExtras['type']) => (type === 'pdf' ? '.pdf' : type === 'handwriting' ? '.famd' : '.md')

export type ShareOpenFolder = {
  step: 'folder'
  prompt: string
  share: SharePayload
  folders: string[]
}

export type ShareOpenIdentity = {
  step: 'identity'
  prompt: string
  share: SharePayload
  folder: string
  files: PlacedShareFile[]
}

export type ShareOpenState = ShareOpenFolder | ShareOpenIdentity

const normalizeFolder = (folder: string) => folder.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')

const safeFileName = (value: string) => {
  const cleaned = value.replace(/[\\/:*?"<>|]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80)
  return cleaned || 'Freigabe'
}

const joinVault = (folder: string, path: string) => {
  const root = normalizeFolder(folder)
  const note = path.replace(/\\/gu, '/').replace(/^\/+/u, '')
  return root ? `${root}/${note}` : note
}

/** The first screen after FaNotes opens an editable share. */
/**
 * A joined note is bound to its share note only after it was written completely. A join that failed halfway and is
 * tried again skips the notes that are bound already (no "(2)" copies) and only creates the missing ones.
 */
export const joinedShareNotePath = (
  bindings: readonly { shareId: string; sharePath: string; vaultPath: string }[],
  shareId: string,
  sharePath: string,
): string | null => bindings.find((binding) => binding.shareId === shareId && binding.sharePath === sharePath)?.vaultPath ?? null

export const beginDesktopShareOpen = (share: SharePayload, folders: readonly string[]): ShareOpenFolder => {
  if (share.mode !== 'edit' || share.stopped) throw new Error('Diese Freigabe kann nicht bearbeitet werden.')
  const unique = [...new Set(folders.map((folder) => normalizeFolder(folder)))]
  return {
    step: 'folder',
    prompt: SHARE_DESKTOP_PROMPTS.folder,
    share,
    folders: unique,
  }
}

/** Place every shared note under the folder the person picked. */
export const chooseShareFolder = (state: ShareOpenFolder, folder: string): ShareOpenIdentity => {
  const picked = normalizeFolder(folder)
  if (!state.folders.includes(picked)) throw new Error('Dieser Ordner gehört nicht zum Vault.')
  const files = state.share.notes.map((note) => {
    const extension = placedExtension(note.type)
    const leaf = state.share.kind === 'folder'
      ? (note.type === 'image' ? note.path.replace(/\.[a-z0-9]{2,5}$/iu, '.md') : note.path)
      : `${safeFileName(note.title || state.share.title)}${extension}`
    return {
      relativePath: joinVault(picked, leaf),
      sharePath: note.path,
      title: note.title,
      content: note.content,
      ...(note.ink ? { ink: note.ink } : {}),
      ...(note.textFields?.length ? { textFields: note.textFields } : {}),
      ...(note.type ? { type: note.type } : {}),
      ...(note.file ? { file: note.file } : {}),
      ...(note.sheet ? { sheet: note.sheet } : {}),
    }
  })
  return {
    step: 'identity',
    prompt: SHARE_DESKTOP_PROMPTS.identity,
    share: state.share,
    folder: picked,
    files,
  }
}

/**
 * The editor names a fresh read of a share reports, or null when the read failed (offline, 404/410, an error page)
 * or the answer has no list: the saved names then stay as they are.
 */
export const fetchedEditorNames = (payload: { editors?: unknown } | null | undefined): string[] | null => (
  payload && Array.isArray(payload.editors) ? editorNames(payload.editors) : null
)

export const editorNames = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const names: string[] = []
  for (const entry of value) {
    const name = typeof entry === 'string'
      ? entry
      : entry && typeof entry === 'object' && typeof (entry as { name?: unknown }).name === 'string'
        ? (entry as { name: string }).name
        : ''
    const trimmed = name.replace(/[\u0000-\u001f\u007f]/gu, '').trim()
    if (!trimmed || names.includes(trimmed)) continue
    names.push(trimmed)
    if (names.length >= 80) break
  }
  return names
}

/** The server's present list: names, each with the share path of the note the person is in ('' = unknown, older client). */
export const presentPeople = (value: unknown): Array<{ name: string; path: string }> => {
  if (!Array.isArray(value)) return []
  const people: Array<{ name: string; path: string }> = []
  for (const entry of value) {
    const [name] = editorNames([entry])
    if (!name) continue
    const rawPath = entry && typeof entry === 'object' ? (entry as { path?: unknown }).path : undefined
    const path = typeof rawPath === 'string' ? rawPath.slice(0, 1024) : ''
    if (people.some((person) => person.name === name && person.path === path)) continue
    people.push({ name, path })
    if (people.length >= 80) break
  }
  return people
}

const postShare = (id: string, action: string, body: unknown, origin: string, token = ''): ShareHttpRequestLike => ({
  method: 'POST',
  url: `${shareApiUrl(id, origin)}/${action}`,
  headers: {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-FaNotes-Share': '1',
    // The editor token from a live join (publicShareLive): the server then knows this is that person.
    ...(token ? { 'X-FaNotes-Share-Token': token } : {}),
  },
  body: JSON.stringify(body),
})

type ShareHttpRequestLike = {
  method: 'PUT' | 'GET' | 'DELETE' | 'POST'
  url: string
  headers: Record<string, string>
  body: string
}

const readJson = (body: string) => {
  try {
    return JSON.parse(body) as Record<string, unknown>
  } catch {
    return null
  }
}

export type ShareIdentityChoice = { kind: 'account' | 'name'; name: string }

/**
 * Record the account or the typed name on the share.
 * `claim` runs only for an account, and the name it returns is the one the sharer sees.
 */
export async function confirmShareIdentity(input: {
  state: ShareOpenIdentity
  choice: ShareIdentityChoice
  port: SharePort
  origin: string
  claim?: (name: string) => Promise<string>
}): Promise<{ name: string; account?: string; editors: string[] }> {
  const typed = input.choice.name.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 80)
  if (!typed) throw new Error('Der Name fehlt.')
  const claimed = input.choice.kind === 'account' && input.claim ? (await input.claim(typed)).trim() : typed
  if (!claimed) throw new Error('Der Name fehlt.')
  const identity = input.choice.kind === 'account'
    ? { name: claimed, account: claimed }
    : { name: claimed }
  const response = await input.port.exchange(postShare(input.state.share.id, 'join', identity, input.origin))
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Die Freigabe konnte nicht bearbeitet werden (${response.status}).`)
  }
  const listed = editorNames(readJson(response.body)?.editors)
  if (!listed.includes(identity.name)) throw new Error('Der Name wurde nicht gespeichert.')
  return { ...identity, editors: listed }
}

type ShareNoteSnapshot = SharePayload['notes'][number]

export type ShareEditPatch = {
  content?: string
  ink?: ShareInk | null
  textFields?: ShareTextField[] | null
}

/** Layers the open editor already shows. A layer is absorbed only when it equals the remote copy. */
export type ShareEditApplied = {
  content?: string
  textFields?: readonly ShareTextField[]
  ink?: ShareInk | null
}

export type ShareEditClient = {
  id: string
  name: string
  documentText: () => string
  noteContent: (sharePath: string) => string
  /** The basis this client last saved or absorbed. `noteContent` reads the remote copy. */
  basisContent: (sharePath: string) => string
  noteInk: (sharePath: string) => ShareInk | undefined
  noteFields: (sharePath: string) => ShareTextField[]
  hasNote: (sharePath: string) => boolean
  /** People in the share right now; with a note path only those in that note (and older clients that send no path). */
  peopleEditing: (sharePath?: string) => string[]
  peopleWhoCanEdit: () => string[]
  prepareLocalEdit: (sharePath: string, patch: ShareEditPatch) => ShareNoteSnapshot
  editNote: (sharePath: string, patch: ShareEditPatch) => Promise<void>
  absorb: (sharePath: string, applied: ShareEditApplied) => void
  pull: () => Promise<void>
  /** Changes whenever the remote copy or the basis changes; equal values mean the notes are the same objects. */
  version: () => number
  leave: () => Promise<void>
  owns: (path: string) => boolean
  sharePathFor: (path: string) => string
}

const shareFieldKey = (field: { page?: number; x?: number; y?: number }) => [
  field.page ?? 1,
  Math.round((Number(field.x) || 0) * 1000),
  Math.round((Number(field.y) || 0) * 1000),
].join('-')

/** Remote markdown for a clean editor. A dirty buffer stays local so the save can merge it. */
export const remoteTextForEditor = (editorText: string, remoteText: string, dirty: boolean): string | null => {
  if (dirty) return null
  if (editorText === remoteText) return null
  return remoteText
}

export type ShareTickDecision = 'hold' | 'showRemote' | 'absorb'

/**
 * The only share-tick branch. Absorb only once the editor document is already
 * the remote text. A pending coalescer or a buffer that is still the basis
 * must not move the basis.
 */
export const shareTickDecision = (input: {
  editorDoc: string | null
  coalescerPending: boolean
  composing: boolean
  remoteText: string
  basisText: string
}): ShareTickDecision => {
  if (input.editorDoc === null || input.coalescerPending || input.composing) return 'hold'
  if (input.editorDoc !== input.basisText && input.editorDoc !== input.remoteText) return 'hold'
  if (input.editorDoc === input.basisText && input.editorDoc !== input.remoteText) return 'showRemote'
  if (input.editorDoc === input.remoteText && input.basisText !== input.remoteText) return 'absorb'
  return 'hold'
}

/** Fold remote text fields into the open note. Matching positions keep their local id. */
export const applyRemoteTextFields = (
  local: readonly NoteTextField[],
  remote: readonly ShareTextField[],
): NoteTextField[] => {
  const localByKey = new Map<string, NoteTextField>()
  for (const field of local) localByKey.set(shareFieldKey(field), field)
  return remote.slice(0, 200).map((field) => {
    const key = shareFieldKey(field)
    const existing = localByKey.get(key)
    return {
      id: existing?.id ?? `tf-remote-${key}`,
      page: field.page,
      x: field.x,
      y: field.y,
      width: field.width,
      fontSize: field.fontSize,
      text: field.text,
      ...(existing?.color ? { color: existing.color } : {}),
      ...(existing?.bold ? { bold: true } : {}),
      ...(existing?.updatedAt ? { updatedAt: existing.updatedAt } : {}),
      // The basis belongs to y: keep it only while the remote edit left the box where it was.
      ...(existing?.aspect !== undefined && existing.y === field.y ? { aspect: existing.aspect } : {}),
      // Shares carry no side pages. A box nobody moved (same key) stays on this device's side page.
      ...(existing?.side ? { side: true } : {}),
      // Nor the fit to a form field: it stays while the box is where it was, with its size and width.
      ...(existing?.form && existing.width === field.width && existing.fontSize === field.fontSize ? { form: existing.form } : {}),
    }
  })
}

const fieldSignature = (field: { page?: number; x?: number; y?: number; width?: number; fontSize?: number; text?: string }) => JSON.stringify([
  field.page ?? 1,
  Math.round((Number(field.x) || 0) * 1000),
  Math.round((Number(field.y) || 0) * 1000),
  Math.round((Number(field.width) || 0) * 1000),
  field.fontSize ?? 16,
  field.text ?? '',
])

const sameFieldList = (
  left: readonly { page?: number; x?: number; y?: number; width?: number; fontSize?: number; text?: string }[],
  right: readonly { page?: number; x?: number; y?: number; width?: number; fontSize?: number; text?: string }[],
) => {
  const applied = left.map(fieldSignature).sort()
  const remoteFields = right.map(fieldSignature).sort()
  return applied.length === remoteFields.length && applied.every((item, index) => item === remoteFields[index])
}

const strokeSignature = (stroke: { color?: string; width?: number; baseWidth?: number; opacity?: number; points?: { x?: number; y?: number }[] }) => JSON.stringify([
  stroke?.color ?? '',
  stroke?.width ?? stroke?.baseWidth ?? 0,
  stroke?.opacity ?? 1,
  (stroke?.points ?? []).map((point) => [point?.x, point?.y]),
])

const sameInk = (applied: ShareInk | null | undefined, remoteInk: ShareInk | undefined) => {
  const left = (applied?.strokes ?? []).map(strokeSignature).sort()
  const right = (remoteInk?.strokes ?? []).map(strokeSignature).sort()
  return left.length === right.length && left.every((item, index) => item === right[index])
}

/**
 * Drawing JSON for the open page, with the other person's strokes added.
 * Local strokes stay. The note is not reloaded.
 */
export const drawingJsonWithRemoteInk = (drawingJson: string | null | undefined, remoteInk: ShareInk | null | undefined): string => {
  let base: Record<string, unknown> = { schemaVersion: 1, strokes: [] }
  if (drawingJson) {
    try {
      const parsed = JSON.parse(drawingJson) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, unknown>
    } catch {
      base = { schemaVersion: 1, strokes: [] }
    }
  }
  const current = Array.isArray(base.strokes) ? base.strokes : []
  const seen = new Set(current.map((stroke) => strokeSignature(stroke as { color?: string; width?: number; opacity?: number; points?: { x?: number; y?: number }[] })))
  const added = []
  for (const stroke of remoteInk?.strokes ?? []) {
    const key = strokeSignature(stroke)
    if (seen.has(key)) continue
    seen.add(key)
    added.push({
      color: stroke.color,
      width: stroke.width,
      opacity: stroke.opacity,
      points: stroke.points.map((point) => ({ x: point.x, y: point.y })),
    })
  }
  if (!added.length) return drawingJson && drawingJson.trim() ? drawingJson : JSON.stringify(base)
  return JSON.stringify({
    ...base,
    width: base.width ?? remoteInk?.width ?? 900,
    height: base.height ?? remoteInk?.height ?? 1273,
    strokes: [...current, ...added],
  })
}

type ShareJsonStroke = {
  color?: string
  width?: number
  baseWidth?: number
  opacity?: number
  points?: { x?: number; y?: number }[]
}

const strokesInDrawingJson = (drawingJson: string | null | undefined): ShareJsonStroke[] => {
  if (!drawingJson) return []
  try {
    const parsed = JSON.parse(drawingJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
    const strokes = (parsed as { strokes?: unknown }).strokes
    if (!Array.isArray(strokes)) return []
    return strokes.filter((stroke): stroke is ShareJsonStroke => Boolean(stroke) && typeof stroke === 'object')
  } catch {
    return []
  }
}

/**
 * Strokes for a drawing that is already open. Strokes new in `nextJson` are
 * appended. Strokes already on the page stay, including ones the next payload
 * does not repeat.
 */
export const strokesAfterRemoteJson = <T extends ShareJsonStroke>(
  currentStrokes: readonly T[],
  previousJson: string | null | undefined,
  nextJson: string | null | undefined,
): Array<T | ShareJsonStroke> => {
  const previous = new Set(strokesInDrawingJson(previousJson).map((stroke) => strokeSignature(stroke)))
  const present = new Set(currentStrokes.map((stroke) => strokeSignature(stroke)))
  const added: ShareJsonStroke[] = []
  for (const stroke of strokesInDrawingJson(nextJson)) {
    const key = strokeSignature(stroke)
    if (previous.has(key) || present.has(key)) continue
    present.add(key)
    added.push({
      color: stroke.color,
      width: stroke.width,
      baseWidth: stroke.baseWidth ?? stroke.width,
      opacity: stroke.opacity,
      points: (stroke.points ?? []).map((point) => ({ x: point.x, y: point.y })),
    })
  }
  return [...currentStrokes, ...added]
}

const cloneNotes = (notes: readonly ShareNoteSnapshot[]): ShareNoteSnapshot[] => notes.map((note) => ({
  path: note.path,
  title: note.title,
  content: note.content,
  ...(note.ink ? { ink: note.ink } : {}),
  ...(note.textFields?.length ? { textFields: note.textFields } : {}),
  ...(note.textColumn ? { textColumn: note.textColumn } : {}),
}))

/** Open the saved share as one person. Later edits land in `documentText` without reloading the share. */
export async function openShareEditor(input: {
  share: SharePayload
  name: string
  port: SharePort
  origin: string
  clientId?: string
  vaultPaths?: Readonly<Record<string, string>>
  /** Editor token of a live join. With it the text goes through the live document and this client sends handwriting and text boxes only. */
  token?: string
}): Promise<ShareEditClient> {
  if (input.share.mode !== 'edit' || input.share.stopped) throw new Error('Diese Freigabe kann nicht bearbeitet werden.')
  const name = input.name.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 80)
  if (!name) throw new Error('Der Name fehlt.')
  const clientId = input.clientId || `c${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`
  const token = input.token ?? ''
  const joined = await input.port.exchange(postShare(input.share.id, 'join', { name }, input.origin, token))
  if (joined.status < 200 || joined.status >= 300) throw new Error(`Die Freigabe konnte nicht bearbeitet werden (${joined.status}).`)
  let basis = cloneNotes(input.share.notes)
  let remote = cloneNotes(input.share.notes)
  let basisRevision = Number.isInteger(input.share.revision) ? input.share.revision as number : 1
  let remoteRevision = basisRevision
  let version = 0
  let editors = editorNames(readJson(joined.body)?.editors)
  let present: Array<{ name: string; path: string }> = []
  let left = false
  let editChain: Promise<unknown> = Promise.resolve()
  const vaultPaths = input.vaultPaths ?? {}

  const adoptRemote = (body: Record<string, unknown> | null, unchangedRevisionKeepsNotes = false) => {
    if (!body) return
    // A poll that finds the revision it already holds would clone every note (all strokes) for nothing.
    const sameNotes = unchangedRevisionKeepsNotes && Number.isInteger(body.revision) && body.revision === remoteRevision
    if (Array.isArray(body.notes) && !sameNotes) {
      remote = cloneNotes(body.notes as ShareNoteSnapshot[])
      version += 1
    }
    if (Number.isInteger(body.revision)) remoteRevision = body.revision as number
    if (body.editors) editors = editorNames(body.editors)
    if (Array.isArray(body.present)) present = presentPeople(body.present)
  }

  const syncBasisRevision = () => {
    if (JSON.stringify(basis) === JSON.stringify(remote)) basisRevision = remoteRevision
  }

  const shown = (sharePath: string) => (
    remote.find((note) => note.path === sharePath) ?? basis.find((note) => note.path === sharePath)
  )

  const applyPatch = (notes: readonly ShareNoteSnapshot[], sharePath: string, patch: ShareEditPatch) => {
    if (!notes.some((note) => note.path === sharePath)) throw new Error('Diese Notiz ist nicht in der Freigabe.')
    return notes.map((note) => {
      if (note.path !== sharePath) return note
      const next: ShareNoteSnapshot = {
        ...note,
        ...(patch.content !== undefined ? { content: patch.content } : {}),
      }
      if (patch.ink !== undefined) {
        if (patch.ink) next.ink = patch.ink
        else delete next.ink
      }
      if (patch.textFields !== undefined) {
        if (patch.textFields?.length) next.textFields = patch.textFields
        else delete next.textFields
      }
      return next
    })
  }

  const mergedNote = (sharePath: string, patch: ShareEditPatch) => {
    const baseSnapshot = cloneNotes(basis)
    const local = applyPatch(baseSnapshot, sharePath, patch)
    const merged = mergeShareNotes(baseSnapshot, remote, local)
    const note = merged.find((item) => item.path === sharePath)
    if (!note) throw new Error('Diese Notiz ist nicht in der Freigabe.')
    return { baseSnapshot, local, merged, note }
  }

  const commitEdit = async (sharePath: string, patch: ShareEditPatch) => {
    if (left) return
    const { baseSnapshot, local, merged } = mergedNote(sharePath, patch)
    const response = await input.port.exchange(postShare(input.share.id, 'edit', {
      clientId,
      name,
      baseRevision: basisRevision,
      baseNotes: baseSnapshot,
      notes: merged,
      path: sharePath,
      ...(token ? { liveText: true } : {}),
    }, input.origin, token))
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Die Änderung wurde nicht übernommen (${response.status}).`)
    }
    adoptRemote(readJson(response.body))
    basis = local
    version += 1
    syncBasisRevision()
  }

  const prepareLocalEdit = (sharePath: string, patch: ShareEditPatch) => mergedNote(sharePath, patch).note

  const editNote = (sharePath: string, patch: ShareEditPatch) => {
    const run = editChain.then(() => commitEdit(sharePath, patch))
    editChain = run.then(() => undefined, () => undefined)
    return run
  }

  const absorb = (sharePath: string, applied: ShareEditApplied) => {
    const remoteNote = remote.find((note) => note.path === sharePath)
    if (!remoteNote) return
    const existing = basis.find((note) => note.path === sharePath)
    const next: ShareNoteSnapshot = existing ? { ...existing } : {
      path: remoteNote.path,
      title: remoteNote.title,
      content: remoteNote.content,
    }
    let moved = false
    if (typeof applied.content === 'string' && applied.content === remoteNote.content) {
      next.title = remoteNote.title
      next.content = remoteNote.content
      moved = true
    }
    if (applied.textFields && sameFieldList(applied.textFields, remoteNote.textFields ?? [])) {
      if (remoteNote.textFields?.length) next.textFields = remoteNote.textFields
      else delete next.textFields
      moved = true
    }
    if (applied.ink !== undefined && sameInk(applied.ink, remoteNote.ink)) {
      if (remoteNote.ink) next.ink = remoteNote.ink
      else delete next.ink
      moved = true
    }
    if (!moved) return
    basis = basis.some((note) => note.path === sharePath)
      ? basis.map((note) => note.path === sharePath ? next : note)
      : [...basis, next]
    version += 1
    syncBasisRevision()
  }

  const pull = async () => {
    if (left) return
    const response = await input.port.exchange({
      method: 'GET',
      // `since`: a server that knows it leaves the notes out when the revision has not moved (older ones ignore it).
      url: `${shareApiUrl(input.share.id, input.origin)}/session?since=${remoteRevision}`,
      headers: { Accept: 'application/json', 'X-FaNotes-Share': '1' },
      body: '',
    })
    if (response.status < 200 || response.status >= 300) return
    const body = readJson(response.body)
    const seen = Number(body?.revision)
    if (!body || !Number.isInteger(seen) || seen < remoteRevision) return
    adoptRemote(body, true)
  }

  // A session opened for one note says which one, so the others in the share only list it there.
  const openedPaths = [...new Set(Object.values(vaultPaths).filter(Boolean))]
  const presencePath = openedPaths.length === 1 ? { path: openedPaths[0] } : {}
  await input.port.exchange(postShare(input.share.id, 'presence', { clientId, name, present: true, ...presencePath }, input.origin, token))
  await pull()

  return {
    id: clientId,
    name,
    documentText: () => remote.map((note) => note.content).join('\n'),
    noteContent: (sharePath: string) => shown(sharePath)?.content ?? '',
    basisContent: (sharePath: string) => basis.find((note) => note.path === sharePath)?.content ?? '',
    noteInk: (sharePath: string) => shown(sharePath)?.ink,
    noteFields: (sharePath: string) => (shown(sharePath)?.textFields ?? []).map((field) => ({ ...field })),
    hasNote: (sharePath: string) => basis.some((note) => note.path === sharePath) || remote.some((note) => note.path === sharePath),
    peopleEditing: (sharePath?: string) => {
      const names: string[] = []
      for (const person of present) {
        if (left && person.name === name) continue
        if (sharePath && person.path && person.path !== sharePath) continue
        if (!names.includes(person.name)) names.push(person.name)
      }
      return names
    },
    peopleWhoCanEdit: () => editors.slice(),
    prepareLocalEdit,
    editNote,
    absorb,
    version: () => version,
    pull,
    leave: async () => {
      // Edits queued behind an in-flight POST still reach the share before the session closes.
      await editChain
      left = true
      present = present.filter((person) => person.name !== name)
      await input.port.exchange(postShare(input.share.id, 'presence', { clientId, name, present: false }, input.origin, token))
    },
    sharePathFor: (path: string) => {
      if (basis.some((note) => note.path === path) || remote.some((note) => note.path === path)) return path
      return vaultPaths[path] || ''
    },
    owns: (path: string) => basis.some((note) => note.path === path) || remote.some((note) => note.path === path) || Boolean(vaultPaths[path]),
  }
}
