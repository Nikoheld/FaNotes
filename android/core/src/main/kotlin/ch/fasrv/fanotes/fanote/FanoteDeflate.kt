package ch.fasrv.fanotes.fanote

/*
 * Deterministic raw DEFLATE, a line-by-line port of fanotes/src/lib/fanote/deflate.ts. java.util.zip.Deflater
 * (zlib, and Chromium's zlib on Android) produces different bytes than the desktop for the same input, so the
 * format defines its own encoder; the golden vectors in fanotes/scripts/fixtures/fanote/ pin the output. Every
 * constant and tie-break below is part of the format: change one and the bytes change.
 */

private const val WINDOW = 32768
private const val WINDOW_MASK = WINDOW - 1
private const val HASH_BITS = 15
private const val HASH_SIZE = 1 shl HASH_BITS
private const val MIN_MATCH = 3
private const val MAX_MATCH = 258
private const val MAX_CHAIN = 64
private const val BLOCK_SYMBOLS = 16384
private const val HASH_MULTIPLIER = -0x61c8864f // 0x9e3779b1 as a signed Int

private val LENGTH_BASE = intArrayOf(3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258)
private val LENGTH_EXTRA = intArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0)
private val DIST_BASE = intArrayOf(1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577)
private val DIST_EXTRA = intArrayOf(0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13)
private val CODE_LENGTH_ORDER = intArrayOf(16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15)

private val LENGTH_CODE = IntArray(MAX_MATCH + 1).also { table ->
    for (code in 0 until 28) {
        var len = LENGTH_BASE[code]
        while (len < LENGTH_BASE[code] + (1 shl LENGTH_EXTRA[code]) && len < MAX_MATCH) {
            table[len] = code
            len += 1
        }
    }
    table[MAX_MATCH] = 28
}

private val DIST_CODE = IntArray(WINDOW + 1).also { table ->
    for (code in 0 until 30) {
        var dist = DIST_BASE[code]
        while (dist < DIST_BASE[code] + (1 shl DIST_EXTRA[code]) && dist <= WINDOW) {
            table[dist] = code
            dist += 1
        }
    }
}

private class BitWriter(capacity: Int) {
    private var buffer = ByteArray(maxOf(64, capacity))
    private var length = 0
    private var bits = 0
    private var count = 0

    fun write(value: Int, n: Int) {
        bits = bits or ((value and ((1 shl n) - 1)) shl count)
        count += n
        while (count >= 8) {
            push(bits and 0xff)
            bits = bits ushr 8
            count -= 8
        }
    }

    fun finish(): ByteArray {
        if (count > 0) push(bits and 0xff)
        bits = 0
        count = 0
        return buffer.copyOf(length)
    }

    private fun push(byte: Int) {
        if (length == buffer.size) buffer = buffer.copyOf(buffer.size * 2)
        buffer[length] = byte.toByte()
        length += 1
    }
}

/** Package-merge code lengths limited to [maxBits]; ties: lower frequency, then lower symbol; leaves before packages. */
fun limitedCodeLengths(freqs: IntArray, maxBits: Int): IntArray {
    val size = freqs.size
    val lengths = IntArray(size)
    val used = (0 until size).filter { freqs[it] > 0 }
    if (used.size < 2) {
        val first = if (used.size == 1) used[0] else 0
        val second = if (first == 0) 1 else 0
        lengths[first] = 1
        lengths[second] = 1
        return lengths
    }
    val sorted = used.sortedWith(compareBy<Int>({ freqs[it] }, { it }))
    val n = sorted.size
    val leafWeights = LongArray(n) { freqs[sorted[it]].toLong() }
    val levelWeights = ArrayList<LongArray>()
    val levelLeaves = ArrayList<IntArray>()
    levelWeights.add(leafWeights.copyOf())
    levelLeaves.add(IntArray(n) { it })
    for (level in 1 until maxBits) {
        val previous = levelWeights[level - 1]
        val packageCount = previous.size shr 1
        val weights = LongArray(n + packageCount)
        val leaves = IntArray(n + packageCount)
        var leaf = 0
        var pack = 0
        var out = 0
        while (leaf < n || pack < packageCount) {
            val packWeight = if (pack < packageCount) previous[2 * pack] + previous[2 * pack + 1] else Long.MAX_VALUE
            if (leaf < n && leafWeights[leaf] <= packWeight) {
                weights[out] = leafWeights[leaf]
                leaves[out] = leaf
                leaf += 1
            } else {
                weights[out] = packWeight
                leaves[out] = -1
                pack += 1
            }
            out += 1
        }
        levelWeights.add(weights)
        levelLeaves.add(leaves)
    }
    var take = 2 * n - 2
    var level = maxBits - 1
    while (level >= 0 && take > 0) {
        val leaves = levelLeaves[level]
        var packages = 0
        for (index in 0 until take) {
            val leaf = leaves[index]
            if (leaf >= 0) lengths[sorted[leaf]] += 1 else packages += 1
        }
        take = 2 * packages
        level -= 1
    }
    return lengths
}

private fun reversedCodes(lengths: IntArray): IntArray {
    val maxBits = 15
    val blCount = IntArray(maxBits + 1)
    for (len in lengths) blCount[len] += 1
    blCount[0] = 0
    val nextCode = IntArray(maxBits + 2)
    var code = 0
    for (bits in 1..maxBits) {
        code = (code + blCount[bits - 1]) shl 1
        nextCode[bits] = code
    }
    val codes = IntArray(lengths.size)
    for (symbol in lengths.indices) {
        val len = lengths[symbol]
        if (len == 0) continue
        var value = nextCode[len]
        nextCode[len] += 1
        var reversed = 0
        for (bit in 0 until len) {
            reversed = (reversed shl 1) or (value and 1)
            value = value ushr 1
        }
        codes[symbol] = reversed
    }
    return codes
}

private class Symbols {
    val lens = IntArray(BLOCK_SYMBOLS)
    val vals = IntArray(BLOCK_SYMBOLS)
    var count = 0
}

private fun writeBlock(out: BitWriter, symbols: Symbols, final: Boolean) {
    val litFreq = IntArray(286)
    val distFreq = IntArray(30)
    for (i in 0 until symbols.count) {
        val len = symbols.lens[i]
        if (len == 0) {
            litFreq[symbols.vals[i]] += 1
        } else {
            litFreq[257 + LENGTH_CODE[len]] += 1
            distFreq[DIST_CODE[symbols.vals[i]]] += 1
        }
    }
    litFreq[256] += 1
    val litLengths = limitedCodeLengths(litFreq, 15)
    val distLengths = limitedCodeLengths(distFreq, 15)
    var hlit = 286
    while (hlit > 257 && litLengths[hlit - 1] == 0) hlit -= 1
    var hdist = 30
    while (hdist > 1 && distLengths[hdist - 1] == 0) hdist -= 1

    val all = IntArray(hlit + hdist)
    for (i in 0 until hlit) all[i] = litLengths[i]
    for (i in 0 until hdist) all[hlit + i] = distLengths[i]
    val rleSymbols = ArrayList<Int>()
    val rleExtra = ArrayList<Int>()
    fun emit(symbol: Int, extra: Int) {
        rleSymbols.add(symbol)
        rleExtra.add(extra)
    }
    var i = 0
    while (i < all.size) {
        val value = all[i]
        var run = 1
        while (i + run < all.size && all[i + run] == value) run += 1
        i += run
        if (value == 0) {
            while (run >= 11) {
                val step = minOf(run, 138)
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
                val step = minOf(run, 6)
                emit(16, step - 3)
                run -= step
            }
            while (run > 0) {
                emit(value, 0)
                run -= 1
            }
        }
    }
    val clFreq = IntArray(19)
    for (symbol in rleSymbols) clFreq[symbol] += 1
    val clLengths = limitedCodeLengths(clFreq, 7)
    var hclen = 19
    while (hclen > 4 && clLengths[CODE_LENGTH_ORDER[hclen - 1]] == 0) hclen -= 1

    val litCodes = reversedCodes(litLengths)
    val distCodes = reversedCodes(distLengths)
    val clCodes = reversedCodes(clLengths)

    out.write(if (final) 1 else 0, 1)
    out.write(2, 2)
    out.write(hlit - 257, 5)
    out.write(hdist - 1, 5)
    out.write(hclen - 4, 4)
    for (k in 0 until hclen) out.write(clLengths[CODE_LENGTH_ORDER[k]], 3)
    for (k in rleSymbols.indices) {
        val symbol = rleSymbols[k]
        out.write(clCodes[symbol], clLengths[symbol])
        when (symbol) {
            16 -> out.write(rleExtra[k], 2)
            17 -> out.write(rleExtra[k], 3)
            18 -> out.write(rleExtra[k], 7)
        }
    }
    for (k in 0 until symbols.count) {
        val len = symbols.lens[k]
        val v = symbols.vals[k]
        if (len == 0) {
            out.write(litCodes[v], litLengths[v])
        } else {
            val lc = LENGTH_CODE[len]
            out.write(litCodes[257 + lc], litLengths[257 + lc])
            if (LENGTH_EXTRA[lc] > 0) out.write(len - LENGTH_BASE[lc], LENGTH_EXTRA[lc])
            val dc = DIST_CODE[v]
            out.write(distCodes[dc], distLengths[dc])
            if (DIST_EXTRA[dc] > 0) out.write(v - DIST_BASE[dc], DIST_EXTRA[dc])
        }
    }
    out.write(litCodes[256], litLengths[256])
}

private fun hashAt(data: ByteArray, pos: Int): Int {
    val key = ((data[pos].toInt() and 0xff) shl 16) or ((data[pos + 1].toInt() and 0xff) shl 8) or (data[pos + 2].toInt() and 0xff)
    return (key * HASH_MULTIPLIER) ushr (32 - HASH_BITS)
}

/** Deterministic raw DEFLATE of [data]; byte-identical to `deflateRaw` in deflate.ts. */
fun deflateRaw(data: ByteArray): ByteArray {
    val n = data.size
    val out = BitWriter((n shr 1) + 1024)
    val head = IntArray(HASH_SIZE) { -1 }
    val prev = IntArray(WINDOW) { -1 }
    val symbols = Symbols()
    fun insert(pos: Int) {
        val h = hashAt(data, pos)
        prev[pos and WINDOW_MASK] = head[h]
        head[h] = pos
    }
    fun push(len: Int, value: Int) {
        if (symbols.count == BLOCK_SYMBOLS) {
            writeBlock(out, symbols, false)
            symbols.count = 0
        }
        symbols.lens[symbols.count] = len
        symbols.vals[symbols.count] = value
        symbols.count += 1
    }
    var pos = 0
    while (pos < n) {
        if (pos + MIN_MATCH <= n) {
            val maxLen = minOf(MAX_MATCH, n - pos)
            var best = 0
            var bestDist = 0
            var candidate = head[hashAt(data, pos)]
            var chain = MAX_CHAIN
            while (candidate >= 0 && chain > 0) {
                chain -= 1
                val dist = pos - candidate
                if (dist > WINDOW) break
                if (data[candidate + best] == data[pos + best]) {
                    var len = 0
                    while (len < maxLen && data[candidate + len] == data[pos + len]) len += 1
                    if (len > best) {
                        best = len
                        bestDist = dist
                        if (len >= maxLen) break
                    }
                }
                val next = prev[candidate and WINDOW_MASK]
                if (next >= candidate) break
                candidate = next
            }
            insert(pos)
            if (best >= MIN_MATCH) {
                push(best, bestDist)
                for (k in 1 until best) if (pos + k + MIN_MATCH <= n) insert(pos + k)
                pos += best
                continue
            }
        }
        push(0, data[pos].toInt() and 0xff)
        pos += 1
    }
    writeBlock(out, symbols, true)
    return out.finish()
}
