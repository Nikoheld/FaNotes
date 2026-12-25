// The checksums and the inflate of the format core as the Electron main process uses them (build-fanote-core.mjs puts this
// file in the place of src/lib/fanote/{crc32,inflate,sha256}.ts). Node's zlib is several times faster than the JavaScript
// version, and the async variants keep big entries off the main thread: while it is blocked, X11 delivers no pen points to
// the window and a curve is saved as straight pieces.
// What is accepted and which error a damaged file gives stays the decision of the JavaScript reader: whatever zlib refuses,
// or unpacks to another size than declared, is read again by it.
import { createHash } from 'node:crypto'
import * as zlib from 'node:zlib'
import { crc32 as crc32Js } from '../src/lib/fanote/crc32'
import { inflateRaw as inflateRawJs } from '../src/lib/fanote/inflate'

/** Below this an answer from another thread costs more than the work. */
const INLINE_BELOW_BYTES = 64 * 1024
/** The largest piece a checksum works on before others get their turn (a millisecond or two). */
const PIECE_BYTES = 1 * 1024 * 1024

const breath = () => new Promise<void>((resolve) => { setImmediate(resolve) })
const nativeCrc: ((data: Uint8Array, value?: number) => number) | undefined = zlib.crc32

export const crc32 = (data: Uint8Array): number => (nativeCrc ? nativeCrc(data) : crc32Js(data))

export const crc32Async = async (data: Uint8Array): Promise<number> => {
  if (!nativeCrc || data.length <= PIECE_BYTES) return crc32(data)
  let value = 0
  for (let at = 0; at < data.length; at += PIECE_BYTES) {
    if (at) await breath()
    value = nativeCrc(data.subarray(at, at + PIECE_BYTES), value)
  }
  return value
}

// One chunk with a little room to spare: the output is never put together from pieces. It can never grow past the size the
// directory declared, a zip bomb stops there.
const inflateOptions = (expectedSize: number) => ({ chunkSize: expectedSize + 64, maxOutputLength: expectedSize })
const plain = (bytes: Uint8Array) => new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)

export const inflateRaw = (input: Uint8Array, expectedSize: number): Uint8Array => {
  if (expectedSize > 0) {
    try {
      const out = zlib.inflateRawSync(input, inflateOptions(expectedSize))
      if (out.length === expectedSize) return plain(out)
    } catch { /* the JavaScript reader decides */ }
  }
  return inflateRawJs(input, expectedSize)
}

export const inflateRawAsync = async (input: Uint8Array, expectedSize: number): Promise<Uint8Array> => {
  if (expectedSize < INLINE_BELOW_BYTES) return inflateRaw(input, expectedSize)
  const out = await new Promise<Uint8Array | null>((resolve) => {
    zlib.inflateRaw(input, inflateOptions(expectedSize), (error, result) => { resolve(error ? null : result) })
  })
  return out?.length === expectedSize ? plain(out) : inflateRawJs(input, expectedSize)
}

export const sha256Hex = async (data: Uint8Array): Promise<string> => {
  const hash = createHash('sha256')
  for (let at = 0; at < data.length; at += PIECE_BYTES) {
    if (at) await breath()
    hash.update(data.subarray(at, at + PIECE_BYTES))
  }
  return hash.digest('hex')
}
