'use strict'

// Which file on disk stands for a shared note path, for uploads that happen by themselves (live links, shared folders,
// shares with a person, shared live notes). Only facts, no decision: src/lib/sync/shareSource.ts decides, and sends
// nothing unless the note is the exact file, the archive the share remembers, or one that is proven to be the note. The normal path
// lookup (fanote-mount.cjs resolve) takes `X.fanote` for `X.md` whatever note that is: right for opening a note the
// tree shows, wrong for an upload nobody looks at.

const { hiddenEntry, originalPath, windowsName } = require('./windowsNames.mjs')
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { showsEntries } = require('./entry-presence.cjs')
const layout = require('./fanote-layout.cjs')
const store = require('./fanote-store.cjs')
const folderLocations = require('./folder-locations.cjs')
const { hashText } = require('./diagnostics.cjs')

const ALIASES_FILE = 'fanote-aliases.json'
const JOURNAL_FILE = 'fanote-migration.json'
/** Conversions whose archive is not (or no longer) the note of the old path. */
const NOT_CONVERTED = new Set(['reverted', 'superseded', 'excluded', 'failed', 'planned'])

/** The last version read of either file: they are asked for with every look at a share, and long in a big vault. */
const lastRead = new Map()
const readInternal = async (root, name) => {
  const file = path.join(root, '.fanotes', name)
  try {
    const { ino, mtimeMs, ctimeMs, size } = await fsp.stat(file)
    const version = `${file}\n${ino}\n${mtimeMs}\n${ctimeMs}\n${size}`
    if (lastRead.get(name)?.version !== version) {
      const data = JSON.parse(await fsp.readFile(file, 'utf8'))
      lastRead.set(name, { version, data: data && data.v === 1 ? data : null })
    }
    return lastRead.get(name).data
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    // Damaged or not readable: nothing is known from it. Without it only the text on the server can prove a note.
    return { unreadable: true }
  }
}

// ── Folders that lie elsewhere ───────────────────────────────────────────────────────────────────────────────────────
/** Out of reach, which is not "gone". `gone`: the place answers, but as the empty folder a drive leaves behind. */
const outOfReach = (gone) => Object.assign(new Error('EUNAVAILABLE: the linked folder is out of reach'), { code: 'EUNAVAILABLE', ...(gone ? { gone: true } : {}) })
/** Not there. `unsure`: it can be on a drive that is away, because the place is not the folder it was, or is empty. */
const notThere = (unsure) => Object.assign(new Error('ENOENT: no such file in the linked folder'), { code: 'ENOENT', ...(unsure ? { unsure: true } : {}) })

/**
 * `locate` for a vault with linked folders: `links` is `{ folder: [places] }`, null when the list of them could not be read. As in the
 * tree, the places of one folder lie over each other, and the first that has a name decides what it is. The normal lookup
 * (resolveLocated) takes the linked folder itself for a file, says ENOENT for a folder in it when a file is asked for, and goes on
 * to the next place when one does not answer: then another note of the same name would stand for the shared one.
 * `samePlace(place)`: whether it is the folder the app listed before; undefined when it never did.
 * Answers `targets`, of a directory all that lie over each other.
 */
const locateLinked = ({ links, root, locate, samePlace }) => async (logical, expected) => {
  if (!links) throw outOfReach()
  const folder = folderLocations.longestPrefix(links, logical)
  if (!folder) return locate(logical, expected)
  const { roots: targets } = folderLocations.contentRoots(links, root, logical)
  const found = []
  let unsure = false
  for (const [index, place] of links[folder].entries()) {
    const target = targets[index]
    const [home, info, error] = await Promise.all([
      fsp.lstat(place).catch(() => null),
      fsp.lstat(target).catch(() => null),
      folderLocations.resolveLocated({ vault: root, logical, map: { [folder]: [place] }, asContent: true }).then(() => null, (reason) => reason),
    ])
    if (!home?.isDirectory()) throw outOfReach()
    const empty = async () => !showsEntries(await fsp.readdir(place).catch(() => []))
    if (error?.code === 'ENOENT') {
      const [same, bare] = [await samePlace?.(place), await empty()]
      if (same === false && bare) throw outOfReach(true)
      unsure ||= same === false || (same === undefined && bare)
      continue
    }
    if (error) throw error
    if (!(expected === 'file' ? info?.isFile() : info?.isDirectory())) {
      if (found.length) continue
      throw new Error('Die gewählte Datei ist keine reguläre Datei.')
    }
    if (expected === 'file') return { target }
    if (logical === folder && await samePlace?.(place) === false && await empty()) throw outOfReach(true)
    found.push(target)
  }
  if (found.length) return { target: found[0], targets: found }
  throw notThere(unsure)
}

// ── What is in a shared folder ───────────────────────────────────────────────────────────────────────────────────────
// A share remembers which notes were in its folder, because a path is not a folder: the sync empties and refills the same one, and
// the file system gives its number to the next. One entry per note, `<place>` for a loose file and `<place>.<note>` for an archive:
// short hashes of the path in the folder and of `created`, which stays for life. No names. At most HELD_NOTES of them, always those
// with the smallest place, so a folder of thousands costs no more than a small one, and more than half of them is more than half
// of the folder. Pictures count where there is no note, a folder in it that cannot be looked into (linked, offline) as one place.
const HELD_NOTES = 64
const NOTE_FILE = /\.(?:fanote|md|markdown|pdf|famd)$/iu
/**
 * Conflict copies of the app, the sync and the importer (src/lib/sync/conflictNames.ts). With a word of another language only
 * with device and time: "War (Conflict in Asia)" is a note of the user.
 */
const CONFLICT_COPY = / \((?:Konflikt [^/]*|(?:Conflict|Conflit|Conflitto) [^/]+ \d{4}-\d{2}-\d{2} \d{2}-\d{2}(?: \d{1,13})?)\)\.fanote$/iu
const PICTURE_FILE = /\.(?:png|jpe?g|webp|gif)$/iu
/** With the same hash the window takes the app's own renames and deletions along (`movedInFolder` in shareSource.ts). */
const placeOf = (relative) => hashText(relative.normalize('NFC'))
const nameOf = (relative) => relative.normalize('NFC').toLowerCase()

/** What is below a folder, place -> path in it: `places` of notes, `others` of pictures and folders. `names`: of every file. `closed`: the folders in it that could not be listed (`place`; `away`: linked, and its drive is away). */
const listFolder = async (targets, logical, locate) => {
  const places = new Map()
  const others = new Map()
  const all = new Set()
  const closed = []
  const walk = async (directories, prefix) => {
    // Of a name that is in several places of a linked folder the first counts.
    const byName = new Map()
    for (const directory of directories) for (const entry of await fsp.readdir(directory, { withFileTypes: true })) if (!hiddenEntry(entry.name) && !byName.has(entry.name)) byName.set(entry.name, entry)
    const entries = [...byName.values()]
    const names = new Set(entries.map((entry) => entry.name.toLowerCase()))
    for (const entry of entries) {
      const relative = `${prefix}${entry.name}`
      if (entry.isDirectory() && !/\.story$/iu.test(entry.name)) {
        others.set(placeOf(relative), relative)
        // Asked by its vault path: it can be linked to another place.
        try {
          const { target, targets: all = [target] } = await locate(`${logical}/${relative}`, 'directory')
          await walk(all, `${relative}/`)
        } catch (error) { closed.push({ place: placeOf(relative), away: error?.code === 'EUNAVAILABLE' }); places.set(placeOf(relative), relative) }
        continue
      }
      all.add(nameOf(relative))
      if (entry.isDirectory() || (entry.isFile() && NOTE_FILE.test(entry.name))) {
        // Handwriting beside its note is no note of its own.
        const stem = /^(.*)\.famd$/iu.exec(entry.name)?.[1].toLowerCase()
        if (stem === undefined || !['.fanote', '.md', '.markdown', '.pdf'].some((extension) => names.has(`${stem}${extension}`))) places.set(placeOf(relative), relative)
      } else if (entry.isFile() && PICTURE_FILE.test(entry.name)) others.set(placeOf(relative), relative)
    }
  }
  await walk(targets, '')
  return { places, others, all, closed }
}

/** How many files of a shared folder are read at once: a network drive answers each only after a while, and a few at a time do not flood it. */
const READS_AT_ONCE = 8
const inParallel = async (items, work) => {
  const left = [...items]
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, left.length) }, async () => { while (left.length) await work(left.shift()) }))
}

/** The values that are in the list more than once. */
const repeated = (values) => {
  const seen = new Set()
  return new Set(values.filter((value) => value && (seen.has(value) || !seen.add(value))))
}

/**
 * `held`: what the folder holds now, to be remembered. A note that cannot be read keeps the entry it
 * had, or is remembered by its place. While a folder in it cannot be looked into, what was remembered stays (`held` absent).
 * `kept`: how many of the remembered `known` are still there: `archives` by their identity, or converted (back) by this
 * device, `files` by their place alone. The rest is searched for only when that is too little. What cannot be read proves nothing:
 * `unreadable` counts the remembered archives (and folders) that are at their place and cannot be looked into, `unsure` those remembered
 * by their place alone because that was so then: which note it is was never known.
 * `own`: then, the archives that are certainly remembered ones, whatever else is in the folder (`path`: the app reads it there): each at the
 * place it was remembered at, because one date alone can be another note's.
 * `back`: archives the app wrote back after their file was gone, and conflict copies, that the share does not remember as such (the paths
 * the app reads them under). They have the `created` of a shared note and often its text, in whatever folder is there now: no proof.
 * `stale`: then, the app still has another note open for one of the archives.
 * `away`: a folder in it cannot be looked into now (its drive is away) and could when the share remembered the folder: its notes are
 * not gone, but what the app would read now has them no more. A folder nobody may open (`lost+found`) is none of these.
 *
 * Notes converted, copied or unpacked in one go share their `created`. One that is known to be on another note too says nothing about an
 * archive at another place than it was remembered at, or than this device's conversion put it.
 */
const lookIntoFolder = async ({ targets, logical, known, locate, journal, openIdentity, roots }) => {
  const { places, others, all, closed } = await listFolder(targets, logical, locate)
  const whole = !closed.length
  const remembered = new Map(known.map((entry) => entry.split('.')))
  const archives = new Map()
  const readArchive = async (relative) => {
    const found = await locate(`${logical}/${relative}`, 'file').catch(() => null)
    const summary = found ? await store.peekFanote(found.target) : { error: 'unreadable' }
    const created = summary.error ? null : summary.created
    const back = created ? summary.writtenBack : undefined
    return { created, back, target: found?.target, summary, made: created ? hashText(created) : '', note: created ? hashText(back ? `${created}\n${back}` : created) : '' }
  }
  /** Several at once; they are noted in the order asked for, so that two looks at the same folder say the same. */
  const lookAll = async (relatives) => {
    const fresh = [...new Set(relatives)].filter((relative) => layout.isFanotePath(relative) && !archives.has(relative))
    const read = new Map()
    await inParallel(fresh, async (relative) => { read.set(relative, await readArchive(relative)) })
    for (const relative of fresh) archives.set(relative, read.get(relative))
  }
  const lookAt = async (relative) => {
    if (!archives.has(relative)) archives.set(relative, await readArchive(relative))
    return archives.get(relative)
  }
  const entryOf = async (place, relative) => {
    if (!layout.isFanotePath(relative)) return place
    const { note, summary } = await lookAt(relative)
    const entry = note || (summary.error ? remembered.get(place) : '')
    return entry ? `${place}.${entry}` : place
  }
  const pictures = new Map([...others].filter(([, relative]) => all.has(nameOf(relative))))
  const chosen = places.size ? places : pictures
  const held = []
  const first = [...chosen.keys()].sort().slice(0, HELD_NOTES)
  await lookAll([...first.map((place) => chosen.get(place)), ...[...remembered.keys()].flatMap((place) => places.get(place) ?? [])])
  for (const place of first) held.push(await entryOf(place, chosen.get(place)))
  const kept = { archives: 0, files: 0, unreadable: 0, unsure: 0 }
  let own = []
  let stale = false
  if (known.length) {
    const missing = []
    for (const [place, note] of remembered) {
      const relative = places.get(place) ?? others.get(place)
      const isFolder = others.has(place) && !all.has(nameOf(relative))
      if (relative === undefined) missing.push([place, note])
      else if (!note && isFolder) {
        kept.unsure += 1
        if (places.has(place)) kept.unreadable += 1
      } else if (!note && layout.isFanotePath(relative)) {
        kept.unsure += 1
        if ((await lookAt(relative)).summary.error) kept.unreadable += 1
      } else if (!note) kept.files += 1
      else if (!layout.isFanotePath(relative)) missing.push([place, note])
      else {
        const there = await lookAt(relative)
        if (there.note === note) kept.archives += 1
        // It is there and cannot be read: another folder can have one at the same place.
        else if (there.summary.error) kept.unreadable += 1
        else missing.push([place, note])
      }
    }
    if ((missing.length || kept.unsure) && (kept.archives + kept.files) * 2 <= known.length) {
      await lookAll(places.values())
      stale = [...archives.values()].some(({ created, target: file }) => { const open = created && openIdentity?.(file); return Boolean(open) && open !== created })
      const items = await journal().then((data) => (Array.isArray(data?.items) ? data.items : []).filter((item) => typeof item?.mainPath === 'string' && typeof item.target === 'string' && item.created && !item.companion))
      // Which `created` says for certain which note it is.
      const here = [...archives.values()].map(({ made }) => made)
      const madeAt = new Map()
      for (const { created, mainPath } of items) madeAt.set(created, (madeAt.get(created) ?? new Set()).add(mainPath))
      const mine = new Set(remembered.values())
      const createds = new Set([...archives.values()].flatMap(({ created, note, made }) => (mine.has(note) || mine.has(made) ? [created] : [])))
      const elsewhere = []
      for (const { file, created } of store.knownWithCreated(createds, targets, roots)) if ((await store.peekFanote(file)).created === created) elsewhere.push(hashText(created))
      const shared = new Set([...repeated(here), ...elsewhere, ...[...madeAt].flatMap(([created, paths]) => (paths.size > 1 ? [hashText(created)] : []))])
      const common = new Set([...repeated([...remembered.values()]), ...shared, ...[...archives.values()].flatMap(({ made, note }) => (shared.has(made) ? [note] : []))])
      const sure = new Set([...archives].flatMap(([relative, { note }]) => (note && !common.has(note) && !CONFLICT_COPY.test(relative) ? [note] : [])))
      // This device's own conversions, there and back: the journal says which file became which archive, and where.
      const became = new Map()
      const back = new Set()
      const inFolder = (file) => (file.startsWith(`${logical}/`) ? file.slice(logical.length + 1) : null)
      for (const item of items) {
        const [file, archive, note] = [inFolder(item.mainPath), inFolder(item.target), hashText(item.created)]
        if (file === null || archive === null) continue
        if (item.state === 'removed') became.set(placeOf(file), [placeOf(archive), note])
        else if (item.state === 'reverted' && places.has(placeOf(file))) { back.add(`${placeOf(archive)}.${note}`); if (!common.has(note)) back.add(note) }
      }
      const isAt = (place, note) => places.has(place) && archives.get(places.get(place))?.note === note
      const isThere = ([place, note]) => {
        if (note) return sure.has(note) || back.has(note) || back.has(`${place}.${note}`)
        const [archive, made] = became.get(place) ?? []
        return Boolean(made) && (sure.has(made) || isAt(archive, made))
      }
      // A single date at another place, and nothing else of the folder: it can be another note's, so the page has to decide.
      const byDate = ([place, note]) => (note ? !back.has(note) && !back.has(`${place}.${note}`) : !isAt(...became.get(place) ?? []))
      const found = missing.filter(isThere)
      if (kept.archives + kept.files || found.length > 1 || !found.every(byDate)) kept.archives += found.length
      own = [...archives].flatMap(([relative, { note, made, created, summary, target: file }]) => {
        // (One the app wrote back at its place is still that note. It only says nothing about the others.)
        const readPath = [note, made].includes(remembered.get(placeOf(relative))) && sure.has(note) && !summary.readOnly ? layout.logicalPathFor(relative, summary.kind, summary.legacyExtension) : null
        // As for a single note: a loose file of the name, or an older note that is still open, would be read in its place.
        const open = readPath ? openIdentity?.(file) : null
        return readPath && !all.has(nameOf(readPath)) && !all.has(nameOf(`${relative.slice(0, -layout.FANOTE_EXTENSION.length)}.famd`)) && (!open || open === created) ? [{ path: `${logical}/${readPath}`, archive: `${logical}/${relative}` }] : []
      })
    }
  }
  const notes = new Set(remembered.values())
  const back = known.length ? [...archives].flatMap(([relative, { note, back: mark, summary }]) => ((mark && !notes.has(note)) || (CONFLICT_COPY.test(relative) && !remembered.has(placeOf(relative))) ? [`${logical}/${layout.logicalPathFor(relative, summary.kind, summary.legacyExtension)}`] : [])) : []
  return { ...(whole || !known.length ? { held: held.join(' ') } : {}), kept, ...(own.length ? { own } : {}), ...(back.length ? { back } : {}), ...(stale ? { stale } : {}), ...(closed.some(({ place, away }) => away && !remembered.has(place)) ? { away: true } : {}) }
}

// ── Right before the app itself renames or deletes something in a shared folder ───────────────────────────────────────
// Only the files that change are looked at, and of one that was read already only whether it is still the very same, at the place the app
// would find it at now: of thirty notes that are deleted in one go each costs a few calls of the file system, however large the folder is.
const lastLooks = new Map()
const LAST_LOOKS = 500
const versionOf = async (target) => {
  const { dev, ino, mtimeNs, ctimeNs, size } = await fsp.lstat(target, { bigint: true })
  return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`
}
/**
 * What these files of the folder are right now, as entries of `held`; what is not there or cannot be read is left out. An archive the app
 * wrote back also with its `created` alone, as `<place>~<note>`: the note the share may remember from before that.
 */
const lookAtFiles = async ({ logical, files, locate, root, folders }) => {
  const there = []
  await inParallel(new Set(files.filter((file) => typeof file === 'string' && file.startsWith(`${logical}/`)).slice(0, HELD_NOTES)), async (file) => {
    const key = [root, ...folders, file].join('\n')
    const last = lastLooks.get(key)
    try {
      const [{ target }, now] = await Promise.all([locate(file, /\.story$/iu.test(file) ? 'directory' : 'file'), last ? versionOf(last.target).catch(() => '') : ''])
      if (last && last.target === target && last.version === now) { there.push(...last.entries); return }
      lastLooks.delete(key)
      const version = await versionOf(target)
      const place = placeOf(file.slice(logical.length + 1))
      const entries = [place]
      if (layout.isFanotePath(file)) {
        const { error, created, writtenBack } = await store.peekFanote(target)
        if (error || !created) return
        entries[0] = `${place}.${hashText(writtenBack ? `${created}\n${writtenBack}` : created)}`
        if (writtenBack) entries.push(`${place}~${hashText(created)}`)
      }
      // Replaced while it was read: nothing is known.
      if (await versionOf(target) !== version) return
      lastLooks.set(key, { target, version, entries })
      if (lastLooks.size > LAST_LOOKS) lastLooks.delete(lastLooks.keys().next().value)
      there.push(...entries)
    } catch { /* not there, or out of reach */ }
  })
  return there.join(' ')
}

// ── A loose file while the list of old names changes ─────────────────────────────────────────────────────────────────
// `past` says that a file of this name became an archive somewhere, so the file here may be a new note. It is not when it was here
// before the list said so: this process remembers the file it saw, through the app's own saves.
const seenFiles = new Map()
const SEEN_FILES = 500
const fileMark = async (target) => {
  const { dev, ino, birthtimeNs, mtimeNs, size } = await fsp.lstat(target, { bigint: true })
  return ino && birthtimeNs ? `${dev}:${ino}:${birthtimeNs}` : `${dev}:${ino}:${size}:${mtimeNs}`
}
/** Which file it is: of its mark, and through the app's saves of the first one (`savingSeenFile`). */
const savedIds = new Map()
const idOfMark = (mark) => savedIds.get(mark) ?? crypto.createHash('sha256').update(mark).digest('hex').slice(0, 16)
/** The `past` values this very file was seen with. Of files that are only searched through (another than `wanted`) nothing is remembered. */
const seenWith = async (root, logical, target, past, wanted) => {
  const key = `${root}\n${logical}`
  const mark = await fileMark(target)
  const seen = seenFiles.get(key)
  const pasts = seen?.mark === mark ? [...new Set([...seen.pasts, past])].slice(-8) : [past]
  const id = idOfMark(mark)
  if (wanted && id !== wanted) return { pasts, seen: id }
  seenFiles.delete(key)
  seenFiles.set(key, { target, mark, pasts })
  if (seenFiles.size > SEEN_FILES) seenFiles.delete(seenFiles.keys().next().value)
  return { pasts, seen: id }
}
/** The app saves the note at `logical` with `write`, which may replace the file: it stays the one that was seen. */
const savingSeenFile = async (root, logical, write) => {
  const key = `${root}\n${logical}`
  const seen = seenFiles.get(key)
  const same = seen && await fileMark(seen.target).catch(() => null) === seen.mark
  const result = await write()
  if (same && seenFiles.get(key) === seen) {
    await fileMark(seen.target).then((mark) => {
      if (mark === seen.mark) return
      savedIds.set(mark, idOfMark(seen.mark))
      if (savedIds.size > SEEN_FILES) savedIds.delete(savedIds.keys().next().value)
      seen.mark = mark
    }, () => undefined)
  }
  return result
}

/**
 * Since when the archive lies where it is, as the file system tells: a rename changes the `ctime` of what is renamed, and so does
 * every save. Also of the folders it lies in, up to the vault's own: one of them can have been
 * renamed with the note in it, and a note that lay beside it can have been deleted. Undefined where the vault is linked to another place.
 */
const restsSince = async (root, links, archive, target) => {
  if (!links || folderLocations.longestPrefix(links, archive)) return undefined
  const segments = path.relative(root, target).split(path.sep)
  if (!segments[0] || segments[0] === '..' || path.isAbsolute(segments[0])) return undefined
  const infos = await Promise.all([fsp.stat(root), ...segments.map((_, index) => fsp.lstat(path.join(root, ...segments.slice(0, index + 1))))])
  return Math.max(...infos.map((info) => info.ctimeMs))
}

/**
 * `locate(relativePath, 'file' | 'directory')` finds a vault path on disk (`{ target }`) and throws ENOENT when it is not
 * there. `archive`: the archive the share remembers; then only that one is looked at. `openIdentity(target)`: `created` of the note
 * the app has open for that archive (FanoteVault.openIdentity), as it reads the note from there. `held`: what the share remembers
 * of its folder. `files`: files of the folder `logical` that the app is about to change; then only `there` is answered (lookAtFiles).
 *
 * Returns `{ vaultId, source, ... }`:
 *   'file' | 'folder'  exactly this path;
 *                      (`proven`: the remembered archive was converted back to it);
 *   'archive'          `archive`, `created` (the manifest's: it stays with a note for life and tells two notes of one name
 *                      apart), `readPath` (the path the app reads this note under), `proven` (this device's conversion
 *                      says that a file of the old path became this very archive; an alias never does), then also `restsSince`;
 *   'none'             `reason`: 'missing' or 'unreadable' (`gone`: nothing is there, but perhaps only because a drive is away).
 * `links`: the folders of this vault that lie elsewhere on the computer (folder-locations.cjs), `samePlace`: see locateLinked.
 * `stale`: the archive was just replaced and the app still has the previous note open: a read now would give that one's text.
 * `held`, `kept`, `own`: what is in the folder, and how much of what was (lookIntoFolder).
 * `past`: this path belonged to a file that a conversion turned into an archive (which conversion: a short code). A file that is
 * there now, unlike one that never was converted, need not be the one it was yesterday. `pasts`: the values of `past` ('' for none)
 * this very file was seen with.
 * `seen`: which file it is, for a dialog that stays open (`pickShare` in shareSource.ts): the same through the app's own saves, a rename and
 * this device's conversion of it. Asked with `wanted`, one to be found again. `content`: the hash of what is in the archive.
 * `rival`: the `created` of another archive that goes by this very name. `hidden`: loose files of the same name lie over the
 * archive, a loose file has the share's path beside the remembered archive, or an archive's handwriting would be read for a
 * loose note: a read would mix two notes, or take the wrong one.
 */
const lookUpShareSource = async ({ logical, archive: remembered, held = '', files, wanted, root, links = {}, samePlace, vaultId, locate: locateInVault, openIdentity }) => {
  const place = locateLinked({ links, root, locate: locateInVault, samePlace })
  let unsure = false
  const locate = (relativePath, expected) => place(relativePath, expected).catch((error) => { unsure ||= Boolean(error?.unsure); throw error })
  const folders = Object.values(links ?? {}).flat()
  const answer = (value) => ({ vaultId, ...value })
  const none = (reason, gone) => answer({ source: 'none', ...(reason === 'missing' && unsure ? { reason: 'unreadable', gone: true } : { reason, ...(gone ? { gone } : {}) }) })
  if (files) return answer({ source: 'folder', readPath: logical, there: await lookAtFiles({ logical, files, locate, root, folders }) })
  const present = async (relativePath) => {
    try {
      await locate(relativePath, 'file')
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }
  /** null: no such file. */
  const openArchive = async (relativePath) => {
    let found
    try {
      found = await locate(relativePath, 'file')
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
    const summary = await store.peekFanote(found.target)
    if (summary.error === 'ENOENT') return null
    // `created` is the note's identity: an archive without one is no note a share can be sure of.
    if (summary.error || summary.readOnly || !summary.kind || !summary.created) return { unreadable: true }
    return { archive: relativePath, target: found.target, kind: summary.kind, legacyExtension: summary.legacyExtension, created: summary.created, content: summary.contentHash }
  }
  const pastOf = async () => {
    const aliases = (await readInternal(root, ALIASES_FILE))?.aliases
    const alias = aliases && Object.prototype.hasOwnProperty.call(aliases, originalPath(logical)) ? aliases[originalPath(logical)] : null
    const items = (await readInternal(root, JOURNAL_FILE))?.items
    const converted = Array.isArray(items) ? items.filter((item) => item?.mainPath === logical && item.state === 'removed').map((item) => [item.target, item.created]) : []
    return alias || converted.length ? { past: crypto.createHash('sha256').update(JSON.stringify([alias, converted])).digest('hex').slice(0, 16) } : {}
  }
  const archived = async (found, extra) => {
    const open = openIdentity?.(found.target)
    const readPath = layout.logicalPathFor(found.archive, found.kind, found.legacyExtension)
    const stem = found.archive.slice(0, -layout.FANOTE_EXTENSION.length)
    const hidden = await present(readPath) || (found.kind !== 'story' && await present(`${stem}.famd`))
    return answer({ source: 'archive', archive: found.archive, created: found.created, ...(found.content ? { content: found.content } : {}), readPath, ...(hidden ? { hidden } : {}), ...(open && open !== found.created ? { stale: true } : {}), ...extra })
  }

  try {
    if (remembered) {
      if (!layout.isFanotePath(remembered)) return none('missing')
      const found = await openArchive(remembered)
      if (!found) {
        // "Convert back" made it the old file again: the journal says so, the name alone would not.
        const { items = [] } = await readInternal(root, JOURNAL_FILE) ?? {}
        const reverted = Array.isArray(items) && items.some((item) => item?.mainPath === logical && item.target === remembered && item.state === 'reverted')
        return reverted && await present(logical) ? answer({ source: 'file', readPath: logical, proven: true, ...await pastOf() }) : none('missing')
      }
      if (found.unreadable) return none('unreadable')
      // An old file has the share's path again beside the remembered archive: which of the two is meant is not certain.
      const old = remembered !== logical && await present(logical)
      return await archived(found, { proven: true, ...(old ? { hidden: true } : {}) })
    }
    const candidate = layout.archiveCandidates(logical)[0]
    const fitting = candidate ? await openArchive(candidate.archive) : null
    const sameKind = Boolean(fitting && !fitting.unreadable && layout.candidateMatches(candidate, fitting.kind, fitting.legacyExtension))
    let exact = null
    try {
      exact = await locate(logical, 'file')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        const folder = await locate(logical, 'directory').catch(() => null)
        if (folder) {
          const known = held.split(' ').filter(Boolean).slice(0, HELD_NOTES)
          return answer({ source: 'folder', readPath: logical, ...await lookIntoFolder({ targets: folder.targets ?? [folder.target], logical, known, locate, openIdentity, roots: [root, ...folders], journal: () => readInternal(root, JOURNAL_FILE) }) })
        }
        throw error
      }
    }
    if (exact) {
      const foreignInk = fitting && !fitting.unreadable && !sameKind && fitting.kind !== 'story'
        && !/\.famd$/iu.test(logical) && !await present(`${candidate.archive.slice(0, -layout.FANOTE_EXTENSION.length)}.famd`)
      const past = await pastOf()
      return answer({ source: 'file', readPath: logical, ...past, ...await seenWith(root, logical, exact.target, past.past ?? '', wanted), ...(sameKind ? { rival: fitting.created } : {}), ...(foreignInk ? { hidden: true } : {}) })
    }
    if (!candidate) return none('missing')
    const matching = (found) => Boolean(found && !found.unreadable && layout.candidateMatches(candidate, found.kind, found.legacyExtension))
    const rivalOf = (found) => (sameKind && fitting.archive !== found.archive ? { rival: fitting.created } : {})

    // This device's own conversions: `created` in the journal is the archive's identity. Two notes may have had the old name: then
    // it proves nothing. Neither does an entry for an archive that was there before (`adopted`) when its `created` differs.
    const journal = await readInternal(root, JOURNAL_FILE)
    const items = Array.isArray(journal?.items) ? journal.items.filter((item) => item && item.mainPath === logical && !NOT_CONVERTED.has(item.state) && !item.companion) : []
    const targets = [...new Set(items.map((item) => item.target))]
    const claims = new Set(items.filter((item) => !item.adopted).map((item) => `${item.target}\n${item.created}`))
    if (targets.length === 1 && claims.size <= 1) {
      const found = await openArchive(targets[0])
      // Not one that was stopped before the old file went: that file may have been edited since and hold the newer text.
      const own = matching(found) ? items.filter((item) => (item.state ?? 'removed') === 'removed' && item.created === found.created) : []
      if (own.length) {
        // Two conversions of files of this name: nobody knows of which one the archive is.
        const mark = own.length === 1 && typeof own[0].mark === 'string' ? own[0].mark : ''
        const since = await restsSince(root, links, found.archive, found.target)
        return await archived(found, { proven: true, ...(mark ? { seen: idOfMark(mark) } : {}), ...(since !== undefined ? { restsSince: since } : {}), ...await pastOf(), ...rivalOf(found) })
      }
    }
    // An alias (this device's, or one that arrived from another) only says which archive to look at. After "convert, rename, new
    // note with the old name" that is another note, whatever its number, so it is never proof: the text on the server is.
    const aliases = await readInternal(root, ALIASES_FILE)
    const alias = aliases?.aliases && Object.prototype.hasOwnProperty.call(aliases.aliases, originalPath(logical)) ? aliases.aliases[originalPath(logical)] : undefined
    if (alias !== undefined && alias !== originalPath(candidate.archive)) {
      // It names an archive beside the old file. One that is gone or something else is no licence to take X.fanote.
      const beside = typeof alias === 'string' && layout.isFanotePath(alias) && layout.splitPath(alias).dir === layout.splitPath(originalPath(candidate.archive)).dir
      // The list holds original names; the folder is known by its name on this disk.
      const name = beside ? alias.slice(alias.lastIndexOf('/') + 1) : ''
      const found = beside ? await openArchive(candidate.archive.slice(0, candidate.archive.lastIndexOf('/') + 1) + (process.platform === 'win32' ? windowsName(name) : name)) : null
      if (!found) return none('missing')
      if (found.unreadable) return none('unreadable')
      return matching(found) ? await archived(found, { proven: false, ...await pastOf(), ...rivalOf(found) }) : none('missing')
    }
    if (fitting?.unreadable) return none('unreadable')
    return sameKind ? await archived(fitting, { proven: false, ...await pastOf() }) : none('missing')
  } catch (error) {
    // A linked folder that is not reachable, a permission, a link: not "gone", only not readable now.
    return none(error?.code === 'ENOENT' ? 'missing' : 'unreadable', error?.gone)
  }
}

module.exports = { CONFLICT_COPY, HELD_NOTES, fileMark, lookUpShareSource, placeOf, savingSeenFile }
