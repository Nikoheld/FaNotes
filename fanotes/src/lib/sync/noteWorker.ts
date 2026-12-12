// Worker side of `noteWorkClient.ts`: parsing, merging and packing notes for the sync, off the window's thread. One 120,000
// point note took the window 0.5 s to judge and several seconds to merge, in the middle of a stroke or a word.
// It only computes: files, keys, the server and the sync state stay with the engine.
import { noteWork, toWorkError, type NoteWorkName } from './noteWork'
import { byteFields, type FromNoteWorker, type ToNoteWorker } from './noteWorkWire'

/** Byte arrays of requests that are still arriving in parts. */
const arriving = new Map<number, Uint8Array[]>()

const post = (message: FromNoteWorker, transfer: Transferable[] = []) => self.postMessage(message, { transfer })

self.onmessage = async ({ data }: MessageEvent<ToNoteWorker>) => {
  const { id } = data
  try {
    if (data.type === 'part') {
      const fields = arriving.get(id) ?? []
      arriving.set(id, fields)
      fields[data.field] ??= new Uint8Array(data.size)
      fields[data.field].set(data.bytes, data.offset)
      post({ id, type: 'more' })
      return
    }
    const fields = arriving.get(id) ?? []
    arriving.delete(id)
    const input = byteFields.put(data.input, fields)
    const result = await (noteWork[data.name as NoteWorkName] as (value: unknown) => unknown)(input)
    const buffers = new Set(byteFields.take(result).fields.map((bytes) => bytes.buffer as ArrayBuffer))
    post({ id, type: 'done', result }, [...buffers])
  } catch (error) {
    arriving.delete(id)
    post({ id, type: 'error', error: toWorkError(error) })
  }
}
