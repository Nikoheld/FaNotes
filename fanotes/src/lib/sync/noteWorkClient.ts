// Runs the sync's heavy note work (`noteWork.ts`) in a worker, so a big handwritten note is parsed, merged and packed
// without holding up typing and drawing. Small files run here: posting them would cost more than the work.
//
// The worker is only a faster place. Whenever it cannot answer (it does not start, it dies, it stops answering, it runs
// out of memory) the same function runs here on the same bytes, as before there was a worker. An error the work itself
// gives (a damaged note) comes back as that error.
import { fromWorkError, noteWork, type NoteWorkInput, type NoteWorkName, type NoteWorkResult, type WorkError } from './noteWork'
import { byteFields, type FromNoteWorker, type ToNoteWorker } from './noteWorkWire'

/** Below this the work takes a few milliseconds. */
const INLINE_BYTES = 32 * 1024
/** Larger archives hold PDFs and pictures, which judging does not read; a second copy of them is not worth the memory. */
const MAX_BYTES = 256 * 1024 * 1024
/** Copying this much takes the window 1 to 2 ms; between two parts it can draw and take input. */
const PART_BYTES = 4 * 1024 * 1024
/** Nothing is kept running for a vault where nothing changes. */
const IDLE_MS = 60_000
/** No sign of life for two of these in a row while work is waiting: the worker hangs. (One can be a computer that slept.) */
const SILENCE_MS = 90_000
const MAX_CRASHES = 3

/** The worker could not do it; the work is done here instead. */
export class NoteWorkerTrouble extends Error {}
/** The key of this work is no longer in use here (signed out, another account or vault): it is done nowhere. */
export class KeyWorkDropped extends Error {
  constructor() { super('Synchronisierung angehalten.') }
}

type Waiting = { more: () => void; done: (result: unknown) => void; failed: (error: Error) => void; withKey?: boolean }
let worker: Worker | null = null
let crashes = 0
let nextId = 1
const waiting = new Map<number, Waiting>()
let idleTimer: ReturnType<typeof setTimeout> | null = null
let silenceTimer: ReturnType<typeof setTimeout> | null = null
let silences = 0
/** Messages of the worker so far: a sign of life for `limitMs`. */
let heard = 0
/** The worker now running was given a key. */
let hasKey = false
/** This window cannot hand a key to a worker. */
let keysStay = false

const stop = () => {
  worker?.terminate()
  worker = null
  hasKey = false
  if (silenceTimer) clearTimeout(silenceTimer)
  silenceTimer = null
}

const crashed = (reason: string) => {
  if (!worker) return
  crashes += 1
  console.warn('FaNotes: the sync worker failed; the work is done in the window.', reason)
  stop()
  const lost = [...waiting.values()]
  waiting.clear()
  for (const entry of lost) entry.failed(new NoteWorkerTrouble(reason))
}

const listen = () => {
  silences = 0
  if (silenceTimer) clearTimeout(silenceTimer)
  const silent = () => {
    if (!waiting.size) { silenceTimer = null; return }
    silences += 1
    if (silences >= 2) crashed('no answer')
    else silenceTimer = setTimeout(silent, SILENCE_MS)
  }
  silenceTimer = setTimeout(silent, SILENCE_MS)
}

const ensureWorker = (): Worker | null => {
  if (worker) return worker
  if (crashes >= MAX_CRASHES || typeof Worker === 'undefined') return null
  try {
    worker = new Worker(new URL('./noteWorker.ts', import.meta.url), { type: 'module', name: 'fanotes-sync-notes' })
  } catch (error) {
    crashes = MAX_CRASHES
    console.warn('FaNotes: the sync worker does not start; the work is done in the window.', error)
    return null
  }
  const current = worker
  current.onmessage = ({ data }: MessageEvent<FromNoteWorker>) => {
    if (worker !== current) return
    heard += 1
    listen()
    const entry = waiting.get(data.id)
    if (data.type === 'more') { entry?.more(); return }
    waiting.delete(data.id)
    if (data.type === 'done') entry?.done(data.result)
    else entry?.failed(workError(data.error))
  }
  current.onerror = (event) => {
    event.preventDefault?.()
    if (worker === current) crashed(event.message || 'error')
  }
  current.onmessageerror = () => { if (worker === current) crashed('an answer could not be read') }
  return worker
}

/** Out of memory or stack there says nothing about the note: it is tried here. */
const workError = (error: WorkError) => (error.name === 'RangeError' || error.name === 'DataCloneError' ? new NoteWorkerTrouble(error.message) : fromWorkError(error))

type AskOptions = { limitMs?: number; withKey?: boolean }
const ask = async (target: Worker, name: NoteWorkName, input: unknown, { limitMs, withKey = false }: AskOptions = {}): Promise<unknown> => {
  const id = nextId++
  const { rest, fields } = byteFields.take(input)
  const send = <T>(message: ToNoteWorker, transfer: Transferable[], settle: (resolve: (value: T) => void, reject: (error: Error) => void) => Waiting) => new Promise<T>((resolve, reject) => {
    // Every part goes to the same worker: another one would not have the earlier parts.
    if (worker !== target) { reject(new NoteWorkerTrouble('the worker is gone')); return }
    waiting.set(id, { ...settle(resolve, reject), withKey })
    if (!silenceTimer) listen()
    try {
      if (withKey && message.type === 'run') hasKey = true
      target.postMessage(message, transfer)
    } catch (error) {
      waiting.delete(id)
      if (withKey && message.type === 'run') keysStay = true
      reject(new NoteWorkerTrouble(error instanceof Error ? error.message : String(error)))
    }
  })
  let timer: ReturnType<typeof setTimeout> | null = null
  if (limitMs) {
    // Two halves without a sign of life, not one whole: after the computer slept, one timer is late and the worker is fine.
    let known = heard
    let silent = 0
    const look = () => {
      silent = heard === known ? silent + 1 : 0
      known = heard
      if (silent < 2) { timer = setTimeout(look, limitMs / 2); return }
      const entry = waiting.get(id)
      // Whatever it still answers to this request finds nobody waiting.
      waiting.delete(id)
      // Other work may be what keeps it busy, and that has a limit of its own.
      if (!waiting.size) crashed('no answer')
      entry?.failed(new NoteWorkerTrouble('no answer'))
    }
    timer = setTimeout(look, limitMs / 2)
  }
  try {
    for (const [field, bytes] of fields.entries()) {
      for (let offset = 0; offset < bytes.byteLength; offset += PART_BYTES) {
        // `slice` copies just this part; posting the view itself would copy the whole buffer behind it. The caller's bytes stay whole:
        // when the worker dies, the work is done here on them.
        const part = bytes.slice(offset, offset + PART_BYTES)
        await send<void>({ id, type: 'part', field, size: bytes.byteLength, offset, bytes: part }, [part.buffer], (resolve, reject) => ({ more: resolve, done: () => reject(new NoteWorkerTrouble('out of step')), failed: reject }))
      }
    }
    return await send<unknown>({ id, type: 'run', name, input: rest }, [], (resolve, reject) => ({ more: () => undefined, done: resolve, failed: reject }))
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Bytes and characters of a request. */
const sizeOf = (input: unknown): number => {
  const { rest, fields } = byteFields.take(input)
  let size = fields.reduce((sum, bytes) => sum + bytes.byteLength, 0)
  for (const value of Object.values(rest as Record<string, unknown>)) if (typeof value === 'string') size += value.length
  return size
}

/** The checks send everything through the worker with this. */
const inlineBytes = () => (globalThis as { fanotesSyncInlineBytes?: number }).fanotesSyncInlineBytes ?? INLINE_BYTES

const inWindow = async <K extends NoteWorkName>(name: K, input: NoteWorkInput<K>) => (
  (noteWork[name] as (value: NoteWorkInput<K>) => unknown)(input) as NoteWorkResult<K>
)

/** Ends the worker after a while without work. */
const idleSoon = () => {
  if (waiting.size || !worker) return
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => { if (!waiting.size) stop() }, IDLE_MS)
}

export const runNoteWork = async <K extends NoteWorkName>(name: K, input: NoteWorkInput<K>): Promise<NoteWorkResult<K>> => {
  const size = sizeOf(input)
  const target = size < inlineBytes() || size > MAX_BYTES ? null : ensureWorker()
  if (!target) return inWindow(name, input)
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
  try {
    return await ask(target, name, input) as NoteWorkResult<K>
  } catch (error) {
    if (error instanceof NoteWorkerTrouble) return await inWindow(name, input)
    throw error
  } finally {
    idleSoon()
  }
}

/**
 * The same in the worker or not at all (`fileWork.ts`): throws `NoteWorkerTrouble` when the worker cannot do it, and the caller
 * decides how it is done here. `limitMs`: how long the worker may give no sign of life. `withKey`: the request holds a key.
 */
export const runInWorker = async <K extends NoteWorkName>(name: K, input: NoteWorkInput<K>, options: AskOptions): Promise<NoteWorkResult<K>> => {
  const target = (options.withKey && keysStay) || sizeOf(input) > MAX_BYTES ? null : ensureWorker()
  if (!target) throw new NoteWorkerTrouble('no worker')
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
  try {
    return await ask(target, name, input, options) as NoteWorkResult<K>
  } finally {
    idleSoon()
  }
}

/** Signed out, another account or another vault: the worker ends, and with it every key it was given. Work with a key is thrown away. */
export const dropKeyWork = () => {
  if (!hasKey && ![...waiting.values()].some((entry) => entry.withKey)) return
  stop()
  const lost = [...waiting.values()]
  waiting.clear()
  for (const entry of lost) entry.failed(entry.withKey ? new KeyWorkDropped() : new NoteWorkerTrouble('the worker was ended'))
}
