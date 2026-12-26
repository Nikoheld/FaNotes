// Semantic merge of the JSON data files under `.fanotes/` (colours, subject books, the school data, picture and
// ink records). Two devices that change the same metadata file used to leave a "(Konflikt …)" copy of it; these
// files are maps and lists, so a change on each side can almost always be kept without asking anybody.
//
// The same rules are implemented in Kotlin (android/core …/sync/MetaMerge.kt). Both are checked against the shared
// vectors in fanotes/scripts/fixtures/meta-merge-vectors.json, so desktop, web, the tablet app and Kanti+ produce
// the same bytes for the same three inputs.
//
// Rules, applied recursively from the top of the document:
//   - equal on both sides: kept;
//   - with a base (the version both devices last had in common): a side equal to the base takes the other side;
//   - objects: per key. A key only one side added is kept, a key one side deleted and the other left as it was is
//     deleted (so a delete never comes back), a key both changed is merged one level deeper;
//   - arrays of objects that all carry a unique string `id`: merged per id, in the local order, new remote ids after;
//   - arrays of strings, or of objects without ids (ink strokes): sets. An item one side removed (and the base had)
//     stays removed, an item one side added is added;
//   - anything else both changed differently (a colour, a number, a delete against an edit): the newer side wins.
//     "Newer" is the entry's own time (`updatedAt`, `modifiedAt`, `changedAt`, `savedAt`, `mtimeMs`) when both
//     sides of the enclosing object have one, else the file's modification time, then the device id.
//   - without a base (an older build last synced it, a fresh sign-in, the web app) keys and items only one side
//     has are kept (union); nothing is dropped. A delete made elsewhere can come back once in that case.
// Output keeps the local file's layout (indent and final newline) and JavaScript's key order.

export type MetaJson = null | boolean | number | string | MetaJson[] | { [key: string]: MetaJson }

/**
 * How sync settles a change of a `.fanotes/` file that met a change on another device:
 *   - `merge`: shared data (colours, subject books, school data, the handwriting model, imports, …). Semantic merge;
 *     without a base the union of both.
 *   - `three-way`: per-note records (ink pages, worksheet records). Semantic merge only with the base both devices
 *     had; without it the local file is kept as a conflict copy, as before (a union could bring back erased strokes).
 *   - `whole`: data each device derives again or that only says "the latest" (search text of PDFs, the school
 *     snapshot, the refresh lease and token, rendered page images). The newer file wins whole, no copy.
 *   - null: not a metadata file (notes, pictures, PDFs, side pages): the usual rules.
 */
export type MetaSyncPolicy = 'merge' | 'three-way' | 'whole'

const CONFLICT_COPY_NAME = / \((?:Konflikt|Conflict|Conflit|Conflitto) .+ \d{4}-\d{2}-\d{2} \d{2}-\d{2}(?: \d{1,13})?\)\.[^./]+$/u
const SCHOOL_LATEST = /^\.fanotes\/schulnetz\/(?:connections\/[^/]+\/)?(?:snapshot|lease|link)\.json$/u

export const metaSyncPolicy = (path: string): MetaSyncPolicy | null => {
  if (!path.startsWith('.fanotes/') || CONFLICT_COPY_NAME.test(path)) return null
  const lower = path.toLowerCase()
  if (/^\.fanotes\/(?:history|trash|tree-cache)\//u.test(path) || path === '.fanotes/onboarding.json') return null
  if (/^\.fanotes\/(?:page-text|pdf-ocr)\/[^/]+\.json$/u.test(path) || SCHOOL_LATEST.test(path)) return 'whole'
  if (/^\.fanotes\/assets\/[^/]+\.png$/u.test(lower)) return 'whole'
  if (!lower.endsWith('.json')) return null
  if (/^\.fanotes\/(?:assets|worksheets)\//u.test(path)) return 'three-way'
  return 'merge'
}

/** A `.fanotes/` JSON file whose identity for sync is its data, not its layout. */
export const isMetaJsonPath = (path: string) => {
  const policy = metaSyncPolicy(path)
  return policy !== null && path.toLowerCase().endsWith('.json')
}

/** Who wins a change both sides made: newer modification time, then the larger device id. */
export type MetaMergeTie = { localMtimeMs: number; remoteMtimeMs: number; localDevice: string; remoteDevice: string }

const MAX_MERGE_BYTES = 4 * 1024 * 1024
const MAX_DEPTH = 64
const TIME_FIELDS = ['updatedAt', 'modifiedAt', 'changedAt', 'savedAt', 'mtimeMs'] as const
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u

const isObject = (value: unknown): value is { [key: string]: MetaJson } => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key)

/** Key-order independent text of a value: equality and set membership. */
export const canonicalMetaJson = (value: MetaJson | undefined): string => {
  if (value === undefined) return '\u0000'
  if (Array.isArray(value)) return `[${value.map(canonicalMetaJson).join(',')}]`
  if (isObject(value)) {
    const keys = Object.keys(value).sort(compareCodeUnits)
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalMetaJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** UTF-16 code unit order (String.compareTo in Kotlin). */
const compareCodeUnits = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)

const same = (left: MetaJson | undefined, right: MetaJson | undefined) => canonicalMetaJson(left) === canonicalMetaJson(right)

/** Milliseconds of an entry time field: a finite number, or an ISO time in UTC. */
const timeOf = (value: MetaJson | undefined): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && ISO_UTC.test(value)) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

const entryTime = (value: { [key: string]: MetaJson }): number | null => {
  for (const field of TIME_FIELDS) {
    if (!hasOwn(value, field)) continue
    const time = timeOf(value[field])
    if (time !== null) return time
  }
  return null
}

type Context = { hasBase: boolean; localWins: boolean; depth: number }

/** True when the local side wins a change both sides made. */
export const metaLocalWins = (tie: MetaMergeTie) => (
  tie.localMtimeMs !== tie.remoteMtimeMs ? tie.localMtimeMs > tie.remoteMtimeMs : tie.localDevice >= tie.remoteDevice
)

/** Inside an object whose two sides each carry their own time, that time decides; otherwise the enclosing decision. */
const contextFor = (local: { [key: string]: MetaJson }, remote: { [key: string]: MetaJson }, context: Context): Context => {
  const localTime = entryTime(local)
  const remoteTime = entryTime(remote)
  if (localTime === null || remoteTime === null || localTime === remoteTime) return context
  return { ...context, localWins: localTime > remoteTime }
}

const setObjectKey = (target: { [key: string]: MetaJson }, key: string, value: MetaJson) => {
  // `__proto__` from a parsed file is an ordinary key; plain assignment would change the prototype instead.
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

class Unmergeable extends Error {}

const mergeValue = (base: MetaJson | undefined, local: MetaJson | undefined, remote: MetaJson | undefined, context: Context): MetaJson | undefined => {
  if (context.depth > MAX_DEPTH) throw new Unmergeable()
  if (same(local, remote)) return local
  if (context.hasBase) {
    if (same(local, base)) return remote
    if (same(remote, base)) return local
  } else {
    // Without a base, a value only one side has was added there.
    if (local === undefined) return remote
    if (remote === undefined) return local
  }
  if (isObject(local) && isObject(remote)) {
    const inner = contextFor(local, remote, { ...context, depth: context.depth + 1 })
    const out: { [key: string]: MetaJson } = {}
    const keys = [...Object.keys(local), ...Object.keys(remote).filter((key) => !hasOwn(local, key))]
    for (const key of keys) {
      const merged = mergeValue(
        isObject(base) && hasOwn(base, key) ? base[key] : undefined,
        hasOwn(local, key) ? local[key] : undefined,
        hasOwn(remote, key) ? remote[key] : undefined,
        inner,
      )
      if (merged !== undefined) setObjectKey(out, key, merged)
    }
    return out
  }
  if (Array.isArray(local) && Array.isArray(remote)) {
    const merged = mergeArray(Array.isArray(base) ? base : undefined, local, remote, { ...context, depth: context.depth + 1 })
    if (merged) return merged
  }
  return context.localWins ? local : remote
}

/** A record whose values are all scalars (a subject book, a lesson): no nested lists or objects. */
const isFlatRecord = (value: MetaJson): value is { [key: string]: MetaJson } => (
  isObject(value) && Object.keys(value).every((key) => value[key] === null || typeof value[key] !== 'object')
)

/**
 * What identifies an item of a list across versions: its string `id`; for flat records without one, the values of
 * the text fields every item has (times left out), e.g. a subject book's subject and book. Null: no key (a set).
 */
const listKey = (lists: readonly (readonly MetaJson[])[]): ((item: MetaJson) => string) | null => {
  const all = lists.flat()
  if (!all.length) return null
  if (all.every((item) => isObject(item) && typeof item.id === 'string')) return (item) => (item as { id: string }).id
  if (!all.every(isFlatRecord)) return null
  let fields: string[] | null = null
  for (const item of all as { [key: string]: MetaJson }[]) {
    const own = Object.keys(item).filter((key) => typeof item[key] === 'string' && !(TIME_FIELDS as readonly string[]).includes(key))
    fields = fields === null ? own : fields.filter((field) => own.includes(field))
  }
  const keyFields = [...(fields ?? [])].sort(compareCodeUnits)
  if (!keyFields.length) return null
  return (item) => JSON.stringify(keyFields.map((field) => (item as { [key: string]: MetaJson })[field]))
}

const uniqueKeys = (items: readonly MetaJson[], keyOf: (item: MetaJson) => string) => {
  const keys = new Set<string>()
  for (const item of items) {
    const key = keyOf(item)
    if (keys.has(key)) return null
    keys.add(key)
  }
  return keys
}

const distinctSet = (items: readonly MetaJson[]) => {
  const keys = new Set<string>()
  for (const item of items) {
    if (typeof item !== 'string' && !isObject(item)) return null
    const key = canonicalMetaJson(item)
    if (keys.has(key)) return null
    keys.add(key)
  }
  return keys
}

/** Null when the arrays are neither id-keyed lists nor sets: the caller then takes one whole side. */
const mergeArray = (base: MetaJson[] | undefined, local: MetaJson[], remote: MetaJson[], context: Context): MetaJson[] | null => {
  const baseItems = context.hasBase ? base ?? [] : []
  const keyOf = listKey([baseItems, local, remote])
  const localKeys = keyOf && uniqueKeys(local, keyOf)
  const remoteKeys = keyOf && uniqueKeys(remote, keyOf)
  const baseKeys = keyOf && uniqueKeys(baseItems, keyOf)
  if (keyOf && localKeys && remoteKeys && baseKeys) {
    const find = (items: readonly MetaJson[], key: string) => items.find((item) => keyOf(item) === key)
    const order = [...localKeys, ...[...remoteKeys].filter((key) => !localKeys.has(key))]
    const out: MetaJson[] = []
    for (const key of order) {
      const merged = mergeValue(baseKeys.has(key) ? find(baseItems, key) : undefined, find(local, key), find(remote, key), context)
      if (merged !== undefined) out.push(merged)
    }
    return out
  }
  const localSet = distinctSet(local)
  const remoteSet = distinctSet(remote)
  const baseSet = distinctSet(baseItems)
  if (!localSet || !remoteSet || !baseSet) return null
  const out = local.filter((item) => {
    const key = canonicalMetaJson(item)
    return !(baseSet.has(key) && !remoteSet.has(key))
  })
  for (const item of remote) {
    const key = canonicalMetaJson(item)
    if (!localSet.has(key) && !baseSet.has(key)) out.push(item)
  }
  return out
}

const decoder = new TextDecoder('utf-8', { fatal: true })

const parseDocument = (bytes: Uint8Array): { value: MetaJson; text: string } | null => {
  if (bytes.byteLength > MAX_MERGE_BYTES) return null
  try {
    const text = decoder.decode(bytes)
    const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as MetaJson
    return { value, text }
  } catch {
    return null
  }
}

/** Indent and final newline of a file, so a merge keeps how its writer lays it out. */
export const metaJsonLayout = (text: string): { indent: string; newline: boolean } => {
  const match = /^\s*[[{][ \t]*\r?\n([ \t]+)\S/u.exec(text)
  return { indent: match ? match[1] : '', newline: /\n$/u.test(text) }
}

export const serializeMetaJson = (value: MetaJson, layout: { indent: string; newline: boolean }) => (
  `${JSON.stringify(value, null, layout.indent || undefined)}${layout.newline ? '\n' : ''}`
)

/**
 * The merge of `local` and `remote` (the base may be null), as the bytes to keep, or null when the files are not
 * both JSON objects or both JSON arrays (the caller then keeps a conflict copy, as before).
 */
export const mergeMetaJson = (base: Uint8Array | null, local: Uint8Array, remote: Uint8Array, tie: MetaMergeTie, path?: string): Uint8Array | null => {
  if (path === SCHOOL_SUBJECTS_PATH) return mergeSchoolSubjects(base, local, remote, tie)
  const localDocument = parseDocument(local)
  const remoteDocument = parseDocument(remote)
  if (!localDocument || !remoteDocument) return null
  const bothObjects = isObject(localDocument.value) && isObject(remoteDocument.value)
  const bothArrays = Array.isArray(localDocument.value) && Array.isArray(remoteDocument.value)
  if (!bothObjects && !bothArrays) return null
  const baseDocument = base ? parseDocument(base) : null
  const hasBase = Boolean(baseDocument) && (isObject(baseDocument!.value) === bothObjects) && (Array.isArray(baseDocument!.value) === bothArrays)
  try {
    const merged = mergeValue(hasBase ? baseDocument!.value : undefined, localDocument.value, remoteDocument.value, { hasBase, localWins: metaLocalWins(tie), depth: 0 })
    if (merged === undefined) return null
    return new TextEncoder().encode(serializeMetaJson(merged, metaJsonLayout(localDocument.text)))
  } catch (error) {
    if (error instanceof Unmergeable) return null
    throw error
  }
}

/** School subject ↔ note folder, shared with Kanti+ (fanotes/docs/KANTI_SUBJECTS.md). */
export const SCHOOL_SUBJECTS_PATH = '.fanotes/schulnetz/subjects.json'

/**
 * `subjects.json` merges per subject key and never fails, so it never becomes a conflict copy. An entry both sides
 * changed: the newer `updatedAt` wins (a tie: the usual device rule); the loser's fields the winner lacks stay. Other
 * top-level fields merge like any `.fanotes` file. A side that is not a JSON object loses to one that is.
 */
const mergeSchoolSubjects = (base: Uint8Array | null, local: Uint8Array, remote: Uint8Array, tie: MetaMergeTie): Uint8Array => {
  const localWins = metaLocalWins(tie)
  const localDocument = parseDocument(local)
  const remoteDocument = parseDocument(remote)
  const localValue = localDocument && isObject(localDocument.value) ? localDocument.value : null
  const remoteValue = remoteDocument && isObject(remoteDocument.value) ? remoteDocument.value : null
  if (!localValue && !remoteValue) return localWins ? local : remote
  if (!localValue) return remote
  if (!remoteValue) return local
  const baseDocument = base ? parseDocument(base) : null
  const baseValue = baseDocument && isObject(baseDocument.value) ? baseDocument.value : null
  const withoutSubjects = (value: { [key: string]: MetaJson }) => {
    const out: { [key: string]: MetaJson } = {}
    for (const key of Object.keys(value)) if (key !== 'subjects') setObjectKey(out, key, value[key])
    return out
  }
  let rest: MetaJson | undefined
  try {
    rest = mergeValue(baseValue ? withoutSubjects(baseValue) : undefined, withoutSubjects(localValue), withoutSubjects(remoteValue), { hasBase: Boolean(baseValue), localWins, depth: 0 })
  } catch (error) {
    if (!(error instanceof Unmergeable)) throw error
    rest = withoutSubjects(localWins ? localValue : remoteValue)
  }
  const ours = isObject(localValue.subjects) ? localValue.subjects : {}
  const theirs = isObject(remoteValue.subjects) ? remoteValue.subjects : {}
  const subjects: { [key: string]: MetaJson } = {}
  for (const key of [...Object.keys(ours), ...Object.keys(theirs).filter((name) => !hasOwn(ours, name))]) {
    const left = hasOwn(ours, key) ? ours[key] : undefined
    const right = hasOwn(theirs, key) ? theirs[key] : undefined
    let entry: MetaJson | undefined
    if (left === undefined || right === undefined || same(left, right)) entry = left ?? right
    else if (!isObject(left) || !isObject(right)) entry = isObject(left) ? left : isObject(right) ? right : (localWins ? left : right)
    else {
      const leftTime = timeOf(left.updatedAt)
      const rightTime = timeOf(right.updatedAt)
      const leftWins = leftTime !== null && rightTime !== null && leftTime !== rightTime ? leftTime > rightTime : leftTime !== null && rightTime === null ? true : leftTime === null && rightTime !== null ? false : localWins
      const [winner, loser] = leftWins ? [left, right] : [right, left]
      const combined: { [key: string]: MetaJson } = {}
      for (const field of Object.keys(winner)) setObjectKey(combined, field, winner[field])
      for (const field of Object.keys(loser)) if (!hasOwn(combined, field)) setObjectKey(combined, field, loser[field])
      entry = combined
    }
    if (entry !== undefined) setObjectKey(subjects, key, entry)
  }
  const restObject = isObject(rest) ? rest : {}
  const out: { [key: string]: MetaJson } = {}
  for (const key of [...Object.keys(localValue), ...Object.keys(remoteValue).filter((name) => !hasOwn(localValue, name))]) {
    if (key === 'subjects') setObjectKey(out, key, subjects)
    else if (hasOwn(restObject, key)) setObjectKey(out, key, restObject[key])
  }
  if (!hasOwn(out, 'subjects')) setObjectKey(out, 'subjects', subjects)
  return new TextEncoder().encode(serializeMetaJson(out, metaJsonLayout(localDocument!.text)))
}

/** Same data, whatever the layout or key order: identical canonical text. Null when the bytes are not JSON. */
export const canonicalMetaBytes = (bytes: Uint8Array): Uint8Array | null => {
  const document = parseDocument(bytes)
  return document ? new TextEncoder().encode(canonicalMetaJson(document.value)) : null
}
