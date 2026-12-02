// Deterministic raw DEFLATE (RFC 1951) encoder. zlib, Chromium's zlib (Node, Electron, browsers) and Android's
// zlib all produce valid but *different* bytes for the same input, so a .fanote written on one platform would
// differ from the same note written on another and sync would upload it again. This encoder is the format's own
// definition of "compressed": the Kotlin port (android/core/.../fanote/FanoteDeflate.kt) is a line-by-line copy and
// the golden vectors in fanotes/scripts/fixtures/fanote/ pin the exact output. Decoding uses any inflate.
//
// Algorithm (every choice is fixed; changing any of them changes the bytes and needs a new format version):
// - LZ77, greedy: hash of the next 3 bytes (multiplicative, 15 bits), chains through the last 32 KiB, at most
//   64 candidates, the first longest match wins, matches of 3..258 bytes, every position of a match is hashed.
// - A dynamic-Huffman block for every 16384 symbols (literals + matches), the last one final.
// - Code lengths from package-merge (limit 15 for literals/lengths and distances, 7 for the code-length code),
//   ties broken by symbol order, leaves before packages. An alphabet with fewer than two used symbols gets symbol
//   0 (or 1) added so every code is complete.
// - Code-length run-length coding as in zlib (16 for repeats of the previous length 3..6, 17 for 3..10 zeros,
//   18 for 11..138 zeros), HLIT/HDIST/HCLEN trimmed to the last used entry.

const WINDOW = 32768
const WINDOW_MASK = WINDOW - 1
const HASH_BITS = 15
const HASH_SIZE = 1 << HASH_BITS
const MIN_MATCH = 3
const MAX_MATCH = 258
const MAX_CHAIN = 64
const BLOCK_SYMBOLS = 16384
const HASH_MULTIPLIER = 0x9e3779b1 | 0

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

/** Length 3..258 -> index 0..28 of LENGTH_BASE. */
const LENGTH_CODE = (() => {
  const table = new Uint8Array(MAX_MATCH + 1)
  for (let code = 0; code < 28; code += 1) {
    for (let len = LENGTH_BASE[code]; len < LENGTH_BASE[code] + (1 << LENGTH_EXTRA[code]) && len < MAX_MATCH; len += 1) table[len] = code
  }
  table[MAX_MATCH] = 28
  return table
})()

/** Distance 1..32768 -> index 0..29 of DIST_BASE. */
const DIST_CODE = (() => {
  const table = new Uint8Array(WINDOW + 1)
  for (let code = 0; code < 30; code += 1) {
    for (let dist = DIST_BASE[code]; dist < DIST_BASE[code] + (1 << DIST_EXTRA[code]) && dist <= WINDOW; dist += 1) table[dist] = code
  }
  return table
})()

class BitWriter {
  private buffer: Uint8Array
  private length = 0
  private bits = 0
  private count = 0

  constructor(capacity: number) {
    this.buffer = new Uint8Array(Math.max(64, capacity))
  }

  /** Writes the low `n` bits of `value`, least significant first (n <= 16). */
  write(value: number, n: number) {
    this.bits |= (value & ((1 << n) - 1)) << this.count
    this.count += n
    while (this.count >= 8) {
      this.push(this.bits & 0xff)
      this.bits >>>= 8
      this.count -= 8
    }
  }

  finish(): Uint8Array {
    if (this.count > 0) this.push(this.bits & 0xff)
    this.bits = 0
    this.count = 0
    return this.buffer.slice(0, this.length)
  }

  private push(byte: number) {
    if (this.length === this.buffer.length) {
      const grown = new Uint8Array(this.buffer.length * 2)
      grown.set(this.buffer)
      this.buffer = grown
    }
    this.buffer[this.length] = byte
    this.length += 1
  }
}

/** Package-merge code lengths, limited to `maxBits`. Returns one length per symbol (0 = unused). */
export const limitedCodeLengths = (freqs: ArrayLike<number>, maxBits: number): Uint8Array => {
  const size = freqs.length
  const lengths = new Uint8Array(size)
  const used: number[] = []
  for (let symbol = 0; symbol < size; symbol += 1) if (freqs[symbol] > 0) used.push(symbol)
  if (used.length < 2) {
    // A complete code needs two symbols. Deflate decoders accept one code of length 1 only for some
    // alphabets, so always pad: the used symbol (if any) plus the lowest other symbol.
    const first = used.length === 1 ? used[0] : 0
    const second = first === 0 ? 1 : 0
    lengths[first] = 1
    lengths[second] = 1
    return lengths
  }
  used.sort((a, b) => (freqs[a] - freqs[b]) || (a - b))
  const n = used.length
  const leafWeights = used.map((symbol) => freqs[symbol])
  // Each level is a list of items: weight and leaf index (>= 0) or -1 for a package of two items one level down.
  const levelWeights: number[][] = []
  const levelLeaves: number[][] = []
  levelWeights.push(leafWeights.slice())
  levelLeaves.push(leafWeights.map((_, index) => index))
  for (let level = 1; level < maxBits; level += 1) {
    const previousWeights = levelWeights[level - 1]
    const packageCount = previousWeights.length >> 1
    const weights: number[] = []
    const leaves: number[] = []
    let leaf = 0
    let pack = 0
    while (leaf < n || pack < packageCount) {
      const packWeight = pack < packageCount ? previousWeights[2 * pack] + previousWeights[2 * pack + 1] : Infinity
      if (leaf < n && leafWeights[leaf] <= packWeight) {
        weights.push(leafWeights[leaf])
        leaves.push(leaf)
        leaf += 1
      } else {
        weights.push(packWeight)
        leaves.push(-1)
        pack += 1
      }
    }
    levelWeights.push(weights)
    levelLeaves.push(leaves)
  }
  let take = 2 * n - 2
  for (let level = maxBits - 1; level >= 0 && take > 0; level -= 1) {
    const leaves = levelLeaves[level]
    let packages = 0
    for (let index = 0; index < take; index += 1) {
      const leaf = leaves[index]
      if (leaf >= 0) lengths[used[leaf]] += 1
      else packages += 1
    }
    take = 2 * packages
  }
  return lengths
}

/** Canonical Huffman codes (RFC 1951 3.2.2), returned bit-reversed for LSB-first writing. */
const reversedCodes = (lengths: Uint8Array): Uint16Array => {
  const maxBits = 15
  const blCount = new Uint16Array(maxBits + 1)
  for (let i = 0; i < lengths.length; i += 1) blCount[lengths[i]] += 1
  blCount[0] = 0
  const nextCode = new Uint16Array(maxBits + 2)
  let code = 0
  for (let bits = 1; bits <= maxBits; bits += 1) {
    code = (code + blCount[bits - 1]) << 1
    nextCode[bits] = code
  }
  const codes = new Uint16Array(lengths.length)
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const len = lengths[symbol]
    if (len === 0) continue
    let value = nextCode[len]
    nextCode[len] += 1
    let reversed = 0
    for (let bit = 0; bit < len; bit += 1) {
      reversed = (reversed << 1) | (value & 1)
      value >>>= 1
    }
    codes[symbol] = reversed
  }
  return codes
}

type Symbols = { lens: Uint16Array; vals: Uint16Array; count: number }

const writeBlock = (out: BitWriter, symbols: Symbols, final: boolean) => {
  const litFreq = new Uint32Array(286)
  const distFreq = new Uint32Array(30)
  for (let i = 0; i < symbols.count; i += 1) {
    const len = symbols.lens[i]
    if (len === 0) litFreq[symbols.vals[i]] += 1
    else {
      litFreq[257 + LENGTH_CODE[len]] += 1
      distFreq[DIST_CODE[symbols.vals[i]]] += 1
    }
  }
  litFreq[256] += 1
  const litLengths = limitedCodeLengths(litFreq, 15)
  const distLengths = limitedCodeLengths(distFreq, 15)
  let hlit = 286
  while (hlit > 257 && litLengths[hlit - 1] === 0) hlit -= 1
  let hdist = 30
  while (hdist > 1 && distLengths[hdist - 1] === 0) hdist -= 1

  const all = new Uint8Array(hlit + hdist)
  all.set(litLengths.subarray(0, hlit), 0)
  all.set(distLengths.subarray(0, hdist), hlit)
  const rleSymbols: number[] = []
  const rleExtra: number[] = []
  const emit = (symbol: number, extra: number) => {
    rleSymbols.push(symbol)
    rleExtra.push(extra)
  }
  for (let i = 0; i < all.length;) {
    const value = all[i]
    let run = 1
    while (i + run < all.length && all[i + run] === value) run += 1
    i += run
    if (value === 0) {
      while (run >= 11) {
        const step = Math.min(run, 138)
        emit(18, step - 11)
        run -= step
      }
      if (run >= 3) {
        emit(17, run - 3)
        run = 0
      }
      while (run > 0) {
        emit(0, 0)
        run -= 1
      }
    } else {
      emit(value, 0)
      run -= 1
      while (run >= 3) {
        const step = Math.min(run, 6)
        emit(16, step - 3)
        run -= step
      }
      while (run > 0) {
        emit(value, 0)
        run -= 1
      }
    }
  }
  const clFreq = new Uint32Array(19)
  for (const symbol of rleSymbols) clFreq[symbol] += 1
  const clLengths = limitedCodeLengths(clFreq, 7)
  let hclen = 19
  while (hclen > 4 && clLengths[CODE_LENGTH_ORDER[hclen - 1]] === 0) hclen -= 1

  const litCodes = reversedCodes(litLengths)
  const distCodes = reversedCodes(distLengths)
  const clCodes = reversedCodes(clLengths)

  out.write(final ? 1 : 0, 1)
  out.write(2, 2)
  out.write(hlit - 257, 5)
  out.write(hdist - 1, 5)
  out.write(hclen - 4, 4)
  for (let i = 0; i < hclen; i += 1) out.write(clLengths[CODE_LENGTH_ORDER[i]], 3)
  for (let i = 0; i < rleSymbols.length; i += 1) {
    const symbol = rleSymbols[i]
    out.write(clCodes[symbol], clLengths[symbol])
    if (symbol === 16) out.write(rleExtra[i], 2)
    else if (symbol === 17) out.write(rleExtra[i], 3)
    else if (symbol === 18) out.write(rleExtra[i], 7)
  }
  for (let i = 0; i < symbols.count; i += 1) {
    const len = symbols.lens[i]
    const val = symbols.vals[i]
    if (len === 0) {
      out.write(litCodes[val], litLengths[val])
    } else {
      const lc = LENGTH_CODE[len]
      out.write(litCodes[257 + lc], litLengths[257 + lc])
      if (LENGTH_EXTRA[lc] > 0) out.write(len - LENGTH_BASE[lc], LENGTH_EXTRA[lc])
      const dc = DIST_CODE[val]
      out.write(distCodes[dc], distLengths[dc])
      if (DIST_EXTRA[dc] > 0) out.write(val - DIST_BASE[dc], DIST_EXTRA[dc])
    }
  }
  out.write(litCodes[256], litLengths[256])
}

const hashAt = (data: Uint8Array, pos: number) => (
  Math.imul((data[pos] << 16) | (data[pos + 1] << 8) | data[pos + 2], HASH_MULTIPLIER) >>> (32 - HASH_BITS)
)

/** Deterministic raw DEFLATE of `data` (no zlib or gzip wrapper). */
export const deflateRaw = (data: Uint8Array): Uint8Array => {
  const n = data.length
  const out = new BitWriter((n >> 1) + 1024)
  const head = new Int32Array(HASH_SIZE).fill(-1)
  const prev = new Int32Array(WINDOW).fill(-1)
  const symbols: Symbols = { lens: new Uint16Array(BLOCK_SYMBOLS), vals: new Uint16Array(BLOCK_SYMBOLS), count: 0 }
  const insert = (pos: number) => {
    const h = hashAt(data, pos)
    prev[pos & WINDOW_MASK] = head[h]
    head[h] = pos
  }
  const push = (len: number, val: number) => {
    if (symbols.count === BLOCK_SYMBOLS) {
      writeBlock(out, symbols, false)
      symbols.count = 0
    }
    symbols.lens[symbols.count] = len
    symbols.vals[symbols.count] = val
    symbols.count += 1
  }
  let pos = 0
  while (pos < n) {
    if (pos + MIN_MATCH <= n) {
      const maxLen = Math.min(MAX_MATCH, n - pos)
      let best = 0
      let bestDist = 0
      let candidate = head[hashAt(data, pos)]
      let chain = MAX_CHAIN
      while (candidate >= 0 && chain > 0) {
        chain -= 1
        const dist = pos - candidate
        if (dist > WINDOW) break
        if (data[candidate + best] === data[pos + best]) {
          let len = 0
          while (len < maxLen && data[candidate + len] === data[pos + len]) len += 1
          if (len > best) {
            best = len
            bestDist = dist
            if (len >= maxLen) break
          }
        }
        const next = prev[candidate & WINDOW_MASK]
        if (next >= candidate) break
        candidate = next
      }
      insert(pos)
      if (best >= MIN_MATCH) {
        push(best, bestDist)
        for (let k = 1; k < best; k += 1) if (pos + k + MIN_MATCH <= n) insert(pos + k)
        pos += best
        continue
      }
    }
    push(0, data[pos])
    pos += 1
  }
  writeBlock(out, symbols, true)
  return out.finish()
}
