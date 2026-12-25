'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const zlib = require('node:zlib')
const { pngOfBitmap } = require('./bitmap-png.cjs')

/** The pixels (R, G, B, A) of a PNG with filter 2 in every row, and its size; every chunk's checksum is looked at. */
const decode = (png) => {
  const data = Buffer.from(png)
  assert.equal(data.subarray(1, 4).toString('latin1'), 'PNG')
  let width = 0
  let height = 0
  let packed = Buffer.alloc(0)
  for (let at = 8; at < data.length;) {
    const length = data.readUInt32BE(at)
    const type = data.toString('latin1', at + 4, at + 8)
    assert.equal(data.readUInt32BE(at + 8 + length), zlib.crc32(data.subarray(at + 4, at + 8 + length)), type)
    if (type === 'IHDR') { width = data.readUInt32BE(at + 8); height = data.readUInt32BE(at + 12); assert.deepEqual([...data.subarray(at + 16, at + 21)], [8, 6, 0, 0, 0]) }
    if (type === 'IDAT') packed = Buffer.concat([packed, data.subarray(at + 8, at + 8 + length)])
    at += 12 + length
  }
  const raw = zlib.inflateSync(packed)
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    assert.equal(raw[y * (width * 4 + 1)], 2)
    for (let x = 0; x < width * 4; x += 1) pixels[y * width * 4 + x] = raw[y * (width * 4 + 1) + 1 + x] + (y ? pixels[(y - 1) * width * 4 + x] : 0)
  }
  return { width, height, pixels }
}

test('the PNG holds exactly the pixels of the picture', () => {
  const [width, height] = [37, 23]
  const pixels = Uint8Array.from({ length: width * height * 4 }, (_, at) => (at % 4 === 3 ? 255 : (at * 89 + (at >> 5)) % 256))
  const decoded = decode(pngOfBitmap(pixels, width, height))
  assert.deepEqual([decoded.width, decoded.height], [width, height])
  for (let at = 0; at < pixels.length; at += 4) assert.deepEqual([...decoded.pixels.subarray(at, at + 4)], [pixels[at + 2], pixels[at + 1], pixels[at], 255])
})

test('see-through pixels get their full colour back', () => {
  const decoded = decode(pngOfBitmap(Uint8Array.from([64, 32, 128, 128, 0, 0, 0, 0]), 2, 1))
  assert.deepEqual([...decoded.pixels], [255, 64, 128, 128, 0, 0, 0, 0])
})

test('pixels that do not fit the size are refused', () => {
  assert.throws(() => pngOfBitmap(new Uint8Array(16), 3, 1))
  assert.throws(() => pngOfBitmap(new Uint8Array(0), 0, 0))
})
