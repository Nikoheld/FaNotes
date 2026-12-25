'use strict'

// A lossless PNG of a window picture, made in the archive worker. `NativeImage.toPNG()` compresses on the main thread:
// 40 to 100 ms for the picture of a note that is taken 1.2 s after every stroke, just when the next one begins, and under
// X11 that stroke then lost its points.

const zlib = require('node:zlib')

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  out.set(data, 8)
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** `pixels`: what `NativeImage.toBitmap()` gives on Linux and Windows, rows of B, G, R, A with colours multiplied by alpha. */
const pngOfBitmap = (pixels, width, height) => {
  if (!(width > 0) || !(height > 0) || pixels.length !== width * height * 4) throw new Error('the picture has another size than its pixels')
  const row = 1 + width * 4
  // Filter 2 (the difference to the row above): paper and even areas become zeros, which the fast level packs well.
  const raw = Buffer.alloc(row * height)
  const above = new Uint8Array(width * 4)
  const line = new Uint8Array(width * 4)
  for (let y = 0; y < height; y += 1) {
    const from = y * width * 4
    for (let at = 0; at < line.length; at += 4) {
      const alpha = pixels[from + at + 3]
      const blue = pixels[from + at]
      const green = pixels[from + at + 1]
      const red = pixels[from + at + 2]
      const whole = alpha === 255 || alpha === 0
      line[at] = whole ? red : Math.min(255, Math.round((red * 255) / alpha))
      line[at + 1] = whole ? green : Math.min(255, Math.round((green * 255) / alpha))
      line[at + 2] = whole ? blue : Math.min(255, Math.round((blue * 255) / alpha))
      line[at + 3] = alpha
    }
    const to = y * row
    raw[to] = 2
    for (let at = 0; at < line.length; at += 1) raw[to + 1 + at] = line[at] - above[at]
    above.set(line)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return new Uint8Array(Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]))
}

module.exports = { pngOfBitmap }
