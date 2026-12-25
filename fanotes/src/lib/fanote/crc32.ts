// CRC-32 (IEEE 802.3, the ZIP checksum). Table driven; no dependencies so the format core runs in the renderer,
// the web build, workers and plain Node alike.

const TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export const crc32 = (data: Uint8Array): number => {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i += 1) crc = TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** The same checksum for code that may wait; the Electron main process computes a big one in pieces. */
export const crc32Async = async (data: Uint8Array): Promise<number> => crc32(data)
