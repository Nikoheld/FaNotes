import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

/** Another program has the file open and does not share it: what CIFS makes of a sharing violation. */
export const OPEN_ELSEWHERE = new Set(['EBUSY', 'ETXTBSY', 'EACCES', 'EPERM', 'EAGAIN'])

const ZIPPED = /\.(?:docx|docm|xlsx|xlsm|pptx|pptm|odt|ods|odp|epub|zip)$/iu
const TEXT = /\.(?:md|markdown|famd|json|txt)$/iu
const TAIL = 66 * 1024
const ZERO = Buffer.alloc(64 * 1024)
/** Zeros at the end: room that was reserved for bytes that have not come yet. */
const ZERO_TAIL = 4096
const HOUR_MS = 60 * 60_000
/** With growing pauses up to an hour this is most of a day; after that only a change of the file asks again. */
const MAX_TRIES = 20

const zerosAtEnd = (bytes) => {
  let end = bytes.length
  while (end >= ZERO.length && bytes.subarray(end - ZERO.length, end).equals(ZERO)) end -= ZERO.length
  while (end > 0 && bytes[end - 1] === 0) end -= 1
  return bytes.length - end
}
const hasZeroBlock = (bytes) => {
  for (let at = 0; at + ZERO.length <= bytes.length; at += ZERO.length) if (bytes.subarray(at, at + ZERO.length).equals(ZERO)) return true
  return false
}

/** The end record of a ZIP file, and the directory it names, are there and fit the size. */
const zipIsWhole = (bytes) => {
  const tail = bytes.subarray(-TAIL)
  const end = tail.lastIndexOf('PK\x05\x06', undefined, 'latin1')
  if (end < 0 || end + 22 > tail.length) return false
  const endAt = bytes.length - tail.length + end
  const size = tail.readUInt32LE(end + 12)
  const start = tail.readUInt32LE(end + 16)
  if (size === 0xffffffff || start === 0xffffffff) return true
  return start + size <= endAt && (size === 0 || bytes.subarray(start, start + 4).toString('latin1') === 'PK\x01\x02')
}

/**
 * What the bytes say about a file whose size and times rest. Windows gives a new file its final size first and fills
 * it afterwards, and over SMB both can look frozen while the content still arrives.
 * 'incomplete': the format says that the end is missing. 'wait': it looks like it, but such files exist. null: whole.
 */
export const completeness = (relative, bytes) => {
  if (!bytes.length) return /\.(?:pdf|fanote)$/iu.test(relative) ? 'incomplete' : 'wait'
  const head = bytes.subarray(0, 1024)
  if (/\.pdf$/iu.test(relative)) {
    if (head.includes('%PDF-')) {
      // A web-optimised PDF has an end mark near its start too, but says how long it is.
      const length = head.includes('/Linearized') ? /\/L\s+(\d+)/u.exec(head.toString('latin1')) : null
      if ((length && Number(length[1]) > bytes.length) || !bytes.subarray(-2048).includes('%%EOF')) return 'incomplete'
    } else if (head.every((value) => value === 0)) return 'incomplete'
  }
  if (/\.fanote$/iu.test(relative) && !zipIsWhole(bytes)) return 'incomplete'
  if (zerosAtEnd(bytes) >= Math.min(ZERO_TAIL, bytes.length) || hasZeroBlock(bytes)) return 'wait'
  if (ZIPPED.test(relative) && head.subarray(0, 2).toString('latin1') === 'PK' && !zipIsWhole(bytes)) return 'wait'
  return null
}

const sameStat = (left, right) => left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs

/**
 * Remembers which files are not ready, so each one is read again only after a growing pause. Nothing here changes a
 * file. `longWaitMs`: how long the bytes of a file that only looks unfinished have to stay the same.
 */
export const createReadiness = ({ folder, io, settleMs, longWaitMs = 10 * 60_000, now = () => performance.now() }) => {
  const holds = new Map()
  const vetted = new Map()
  const pause = (tries) => Math.min(HOUR_MS, Math.max(settleMs, 1) * 2 ** tries)

  const hold = (relative, stat, kind, sha = null) => {
    const last = holds.get(relative)
    const again = last && last.kind === kind && last.sha === sha
    const tries = again ? last.tries + 1 : 1
    holds.set(relative, { ...stat, kind, sha, tries, since: again ? last.since : now(), next: kind === 'incomplete' && tries >= MAX_TRIES ? Infinity : now() + pause(tries), ok: false })
  }
  /** True when these bytes may leave. */
  const check = (relative, stat, bytes, sha = null) => {
    const verdict = completeness(relative, bytes)
    const last = holds.get(relative)
    if (!verdict) { holds.delete(relative); return true }
    const digest = sha ?? crypto.createHash('sha256').update(bytes).digest('hex')
    if (verdict === 'incomplete') { hold(relative, stat, 'incomplete', digest); return false }
    const since = last?.sha === digest ? last.since : now()
    const ok = now() - since >= longWaitMs
    holds.set(relative, { ...stat, kind: 'incomplete', sha: digest, tries: 0, since, next: since + longWaitMs, ok })
    return ok
  }

  return {
    check,
    open: (relative, stat) => hold(relative, stat, 'open'),
    /** After a look: what changed or is gone starts over. */
    looked(entryOf) {
      for (const list of [holds, vetted]) for (const [relative, known] of list) { const entry = entryOf(relative); if (!entry || !sameStat(entry, known)) list.delete(relative) }
    },
    /** Not to be read now. */
    held: () => [...holds].filter(([, known]) => !known.ok && now() < known.next).map(([relative]) => relative),
    kindOf: (relative) => { const known = holds.get(relative); return known && !known.ok ? known.kind : null },
    kinds: () => [...holds.values()].filter((known) => !known.ok).map((known) => known.kind),
    /** The user asks: what was given up is looked at again. */
    retry() { for (const known of holds.values()) if (known.tries) Object.assign(known, { tries: 0, next: 0 }) },

    /**
     * The stricter rule before the importer may take an original away: the whole file read twice, at least `settleMs`
     * apart, with the same bytes, and nobody else has it open. Resolves to true when that is so.
     */
    async vet(entry) {
      const { path: relative } = entry
      const known = vetted.get(relative)
      const stat = { size: entry.size, mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs }
      if (known && sameStat(known, stat)) { if (known.ready) return true; if (now() < known.next) return false } else vetted.delete(relative)
      const held = holds.get(relative)
      if (held && !held.ok && now() < held.next) return false
      let bytes
      try {
        bytes = await io.transfer(entry.size, async () => {
          // For writing, without writing: fails while another program has the file open for itself.
          const handle = await fsp.open(path.join(folder, ...relative.split('/')), 'r+')
          try { return await handle.readFile() } finally { await handle.close() }
        })
      } catch (error) {
        if (!OPEN_ELSEWHERE.has(error?.code) && error?.code !== 'ENOENT') throw error
        if (error.code !== 'ENOENT') hold(relative, stat, 'open')
        return false
      }
      const sha = crypto.createHash('sha256').update(bytes).digest('hex')
      if (bytes.length !== entry.size || !check(relative, stat, bytes, sha)) { vetted.delete(relative); return false }
      if (TEXT.test(relative) && bytes.includes(Buffer.alloc(16))) { hold(relative, stat, 'incomplete', sha); return false }
      const last = vetted.get(relative)
      vetted.set(relative, { ...stat, sha, ready: last?.sha === sha, next: now() + settleMs })
      return vetted.get(relative).ready
    },
    isVetted: (entry) => { const known = vetted.get(entry.path); return Boolean(known?.ready && sameStat(known, entry)) },
  }
}
