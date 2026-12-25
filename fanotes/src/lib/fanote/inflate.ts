// Bounded raw INFLATE (RFC 1951) for reading .fanote entries in every runtime without async streams. The output
// can never grow past `expectedSize`: a zip bomb stops at the size its directory declared, and a stream that
// ends early or would write more is refused.
import { FanoteError } from './errors'

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

type Huffman = { counts: Uint16Array; symbols: Uint16Array }

const corrupt = (detail: string) => new FanoteError('corrupt', `Damaged compressed data: ${detail}`)

const buildHuffman = (lengths: Uint8Array, offset: number, count: number): Huffman => {
  const counts = new Uint16Array(16)
  for (let i = 0; i < count; i += 1) counts[lengths[offset + i]] += 1
  counts[0] = 0
  let left = 1
  for (let len = 1; len < 16; len += 1) {
    left = (left << 1) - counts[len]
    if (left < 0) throw corrupt('over-subscribed code')
  }
  const offs = new Uint16Array(16)
  for (let len = 1; len < 15; len += 1) offs[len + 1] = offs[len] + counts[len]
  const symbols = new Uint16Array(count)
  for (let symbol = 0; symbol < count; symbol += 1) {
    const len = lengths[offset + symbol]
    if (len !== 0) {
      symbols[offs[len]] = symbol
      offs[len] += 1
    }
  }
  return { counts, symbols }
}

const FIXED = (() => {
  const lengths = new Uint8Array(288 + 30)
  for (let i = 0; i < 144; i += 1) lengths[i] = 8
  for (let i = 144; i < 256; i += 1) lengths[i] = 9
  for (let i = 256; i < 280; i += 1) lengths[i] = 7
  for (let i = 280; i < 288; i += 1) lengths[i] = 8
  for (let i = 288; i < 318; i += 1) lengths[i] = 5
  return { lit: buildHuffman(lengths, 0, 288), dist: buildHuffman(lengths, 288, 30) }
})()

export const inflateRaw = (input: Uint8Array, expectedSize: number): Uint8Array => {
  const out = new Uint8Array(expectedSize)
  let outPos = 0
  let inPos = 0
  let bitBuf = 0
  let bitCount = 0

  const need = (n: number) => {
    while (bitCount < n) {
      if (inPos >= input.length) throw corrupt('unexpected end')
      bitBuf |= input[inPos] << bitCount
      inPos += 1
      bitCount += 8
    }
  }
  const bits = (n: number) => {
    if (n === 0) return 0
    need(n)
    const value = bitBuf & ((1 << n) - 1)
    bitBuf >>>= n
    bitCount -= n
    return value
  }
  const decode = (h: Huffman) => {
    let code = 0
    let first = 0
    let index = 0
    for (let len = 1; len < 16; len += 1) {
      code |= bits(1)
      const count = h.counts[len]
      if (code - count < first) return h.symbols[index + (code - first)]
      index += count
      first += count
      first <<= 1
      code <<= 1
    }
    throw corrupt('invalid code')
  }
  const put = (byte: number) => {
    if (outPos >= expectedSize) throw new FanoteError('size-mismatch', 'Entry inflates past its declared size')
    out[outPos] = byte
    outPos += 1
  }

  let final = 0
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 0) {
      bitBuf = 0
      bitCount = 0
      if (inPos + 4 > input.length) throw corrupt('unexpected end')
      const len = input[inPos] | (input[inPos + 1] << 8)
      const nlen = input[inPos + 2] | (input[inPos + 3] << 8)
      inPos += 4
      if ((len ^ 0xffff) !== nlen) throw corrupt('stored length check')
      if (inPos + len > input.length) throw corrupt('unexpected end')
      if (outPos + len > expectedSize) throw new FanoteError('size-mismatch', 'Entry inflates past its declared size')
      out.set(input.subarray(inPos, inPos + len), outPos)
      inPos += len
      outPos += len
      continue
    }
    let lit: Huffman
    let dist: Huffman
    if (type === 1) {
      lit = FIXED.lit
      dist = FIXED.dist
    } else if (type === 2) {
      const hlit = bits(5) + 257
      const hdist = bits(5) + 1
      const hclen = bits(4) + 4
      if (hlit > 286 || hdist > 30) throw corrupt('bad table sizes')
      const clLengths = new Uint8Array(19)
      for (let i = 0; i < hclen; i += 1) clLengths[CODE_LENGTH_ORDER[i]] = bits(3)
      const cl = buildHuffman(clLengths, 0, 19)
      const lengths = new Uint8Array(hlit + hdist)
      for (let i = 0; i < hlit + hdist;) {
        const symbol = decode(cl)
        if (symbol < 16) {
          lengths[i] = symbol
          i += 1
          continue
        }
        let value = 0
        let repeat = 0
        if (symbol === 16) {
          if (i === 0) throw corrupt('repeat without length')
          value = lengths[i - 1]
          repeat = 3 + bits(2)
        } else if (symbol === 17) repeat = 3 + bits(3)
        else repeat = 11 + bits(7)
        if (i + repeat > hlit + hdist) throw corrupt('too many lengths')
        lengths.fill(value, i, i + repeat)
        i += repeat
      }
      if (lengths[256] === 0) throw corrupt('no end-of-block code')
      lit = buildHuffman(lengths, 0, hlit)
      dist = buildHuffman(lengths, hlit, hdist)
    } else {
      throw corrupt('reserved block type')
    }
    for (;;) {
      const symbol = decode(lit)
      if (symbol < 256) {
        put(symbol)
        continue
      }
      if (symbol === 256) break
      const lc = symbol - 257
      if (lc >= 29) throw corrupt('bad length code')
      const len = LENGTH_BASE[lc] + bits(LENGTH_EXTRA[lc])
      const dc = decode(dist)
      if (dc >= 30) throw corrupt('bad distance code')
      const distance = DIST_BASE[dc] + bits(DIST_EXTRA[dc])
      if (distance > outPos) throw corrupt('distance too far back')
      if (outPos + len > expectedSize) throw new FanoteError('size-mismatch', 'Entry inflates past its declared size')
      for (let k = 0; k < len; k += 1) {
        out[outPos] = out[outPos - distance]
        outPos += 1
      }
    }
  } while (!final)
  if (outPos !== expectedSize) throw new FanoteError('size-mismatch', `Entry inflated to ${outPos} bytes, ${expectedSize} declared`)
  return out
}

/** `inflateRaw` for code that may wait; the Electron main process does the work on another thread. */
export const inflateRawAsync = async (input: Uint8Array, expectedSize: number): Promise<Uint8Array> => inflateRaw(input, expectedSize)
