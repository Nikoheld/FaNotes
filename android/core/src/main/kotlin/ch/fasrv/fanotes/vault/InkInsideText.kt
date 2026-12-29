package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.applyLineEnding
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.famd.detectLineEnding
import ch.fasrv.fanotes.famd.lastIndexOf
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.famd.toLf

/*
 * An old `X.md` can hold its drawing in the text file itself (a famd block at the end). While an `X.famd` lies beside it,
 * only that one is shown, and its ink can be another: the block may be the only place of the older drawing. So whoever
 * writes the text leaves the block in the file, byte for byte, whatever it is (strokes, statistics, damaged, newer).
 */

private val BLOCK_TOKEN = "fanotes-famd".encodeToByteArray()
private val UTF8_BOM = "\uFEFF".encodeToByteArray()

private fun isBlank(char: Char) = char.isWhitespace() || char == '\uFEFF'

/** A text file as the text in front ([text]) and what reading cuts off its end ([block], with the line breaks before it). */
internal class TextWithBlock(val file: ByteArray, private val cut: Int) {
    val text: ByteArray get() = file.copyOf(cut)
    val block: ByteArray get() = file.copyOfRange(cut, file.size)
}

/** Where the text of [file] ends: everything [stripFamdPayload] cuts is behind it, also when there are several blocks. */
private fun endOfText(file: ByteArray): Int {
    var text = stripFamdPayload(file.decodeToString())
    while (true) {
        val shorter = stripFamdPayload(text)
        if (shorter.length == text.length) break
        text = shorter
    }
    val bytes = text.encodeToByteArray()
    if (bytes.size <= file.size && bytes.indices.all { bytes[it] == file[it] }) return bytes.size
    // Bytes in the text that are no UTF-8 were read as replacement characters: the last place that gives as many characters.
    var low = 0
    var high = file.size
    while (low < high) {
        val middle = (low + high + 1) ushr 1
        if (file.decodeToString(0, middle).length <= text.length) low = middle else high = middle - 1
    }
    return low
}

/** [file] as text and block, or null when it has no block. */
internal fun textWithBlock(file: ByteArray?): TextWithBlock? {
    if (file == null || lastIndexOf(file, BLOCK_TOKEN) < 0) return null
    val found = TextWithBlock(file, endOfText(file))
    return found.takeUnless { it.block.decodeToString().all(::isBlank) }
}

/** [text] in the line endings the text in front of the block has. */
internal fun TextWithBlock.withLineEndings(text: String): ByteArray {
    val before = this.text.decodeToString() + block.decodeToString().takeWhile(::isBlank)
    return applyLineEnding(toLf(text), detectLineEnding(before)).encodeToByteArray()
}

/** The file with [next] as its text and its own block; a block that [next] still has is left out. */
internal fun TextWithBlock.withText(next: ByteArray): ByteArray {
    val body = next.copyOf(endOfText(next))
    if (body.isEmpty() || text.isNotEmpty()) return body + block
    // The block begins the file: a byte order mark stays at the front, and the block still has to start a line.
    val marked = block.size >= UTF8_BOM.size && block.copyOf(UTF8_BOM.size).contentEquals(UTF8_BOM)
    val rest = if (marked) block.copyOfRange(UTF8_BOM.size, block.size) else block
    val front = if (marked && !body.decodeToString().startsWith('\uFEFF')) UTF8_BOM + body else body
    val startsLine = rest.decodeToString().takeWhile(::isBlank).contains('\n')
    return if (startsLine) front + rest else front + "\n".encodeToByteArray() + rest
}

/** The text file at [path] when it has a block and an `X.famd` lies beside it, else null: then the block is not kept. */
internal fun guardedText(io: VaultIo, path: String): TextWithBlock? {
    if (extensionOf(path) !in setOf(".md", ".markdown") || !io.exists(companionPath(path, FAMD_EXTENSION))) return null
    return textWithBlock(io.read(path) ?: if (io.exists(path)) throw java.io.IOException("$path could not be read") else null)
}
