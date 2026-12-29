// A power cut can leave a file with its size and zero bytes in place of its content: all of it, or from some place to the end.
// Android decides the same way (famd/ZeroedFile.kt); the shared cases are scripts/fixtures/zeroed-file-cases.json.

/** So many zero bytes at the end of a text are no text. A few can be left by an old program and stay valid. */
const ZERO_REST = 16
/** Kinds that are text to the last byte. A PDF or a picture may well end with zeros. */
const TEXT = /\.(?:md|markdown|famd|json)$/iu

/** Nothing but zeros, whatever the file is: there is nothing in it to keep. Any other file costs a look at its first byte. */
export const isOnlyZeros = (bytes: Uint8Array) => bytes.byteLength > 0 && bytes.every((byte) => byte === 0)

/** `isZeroedFile` of a text that was read already (the task list, the calendar): a list from it would be written over the good one. */
export const isZeroedText = (text: string) => /^\0+$|\0{16}$/u.test(text)

/** The content is gone, all of it or its rest: like a file that was cut off, it is never sent and never put over a good one. */
export const isZeroedFile = (path: string, bytes: Uint8Array) => isOnlyZeros(bytes)
  || (TEXT.test(path) && bytes.byteLength > ZERO_REST && bytes.subarray(-ZERO_REST).every((byte) => byte === 0))
