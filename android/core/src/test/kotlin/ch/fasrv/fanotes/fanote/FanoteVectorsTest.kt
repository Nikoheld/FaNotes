package ch.fasrv.fanotes.fanote

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import java.util.Base64
import java.util.zip.Deflater
import java.util.zip.Inflater
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The shared golden vectors (fanotes/scripts/fixtures/fanote, written by fanotes/scripts/check-fanote.mjs): the
 * Kotlin core must write the same bytes as the desktop for the same input and refuse the same hostile archives
 * with the same codes.
 */
class FanoteVectorsTest {
    private val dir = File("../../fanotes/scripts/fixtures/fanote")
    private val vectors = parseJson(File(dir, "vectors.json").readText()) as JsonValue.Obj

    private fun list(key: String) = (vectors[key] as JsonValue.Arr).items.map { it as JsonValue.Obj }

    private fun xorshift(seed: Int, length: Int, alphabet: String?): ByteArray {
        val chars = alphabet?.toByteArray(Charsets.UTF_8)
        var x = if (seed == 0) 1 else seed
        return ByteArray(length) {
            x = x xor (x shl 13)
            x = x xor (x ushr 17)
            x = x xor (x shl 5)
            if (chars != null) chars[((x.toLong() and 0xffffffffL) % chars.size).toInt()] else x.toByte()
        }
    }

    private fun materialize(spec: JsonValue.Obj): ByteArray {
        spec.string("text")?.let { return it.toByteArray(Charsets.UTF_8) }
        spec.string("base64")?.let { return Base64.getDecoder().decode(it) }
        spec.obj("prng")?.let { return xorshift(it.double("seed")!!.toInt(), it.double("length")!!.toInt(), it.string("alphabet")) }
        spec.obj("repeat")?.let { repeat ->
            val unit = repeat.string("text")!!.toByteArray(Charsets.UTF_8)
            val count = repeat.double("count")!!.toInt()
            val out = ByteArray(unit.size * count)
            for (i in 0 until count) System.arraycopy(unit, 0, out, i * unit.size, unit.size)
            return out
        }
        error("Unknown input $spec")
    }

    private fun inflate(packed: ByteArray, size: Int): ByteArray {
        val inflater = Inflater(true)
        inflater.setInput(packed)
        val out = ByteArray(size)
        var n = 0
        while (n < size) {
            val r = inflater.inflate(out, n, size - n)
            if (r == 0 && (inflater.finished() || inflater.needsInput())) break
            n += r
        }
        inflater.end()
        assertEquals(size, n)
        return out
    }

    @Test
    fun deflateMatchesTheDesktopByteForByte() {
        for (vector in list("deflate")) {
            val input = materialize(vector.obj("input")!!)
            val packed = deflateRaw(input)
            assertEquals(vector.double("outputSize")!!.toInt(), packed.size, vector.string("name"))
            assertEquals(vector.string("sha256"), sha256Hex(packed), vector.string("name"))
            assertContentEquals(input, inflate(packed, input.size), vector.string("name"))
        }
    }

    @Test
    fun archivesMatchTheDesktopByteForByte() {
        for (vector in list("archives")) {
            val name = vector.string("name")!!
            val write = vector.obj("write")!!
            val entries = LinkedHashMap<String, ByteArray>()
            for ((entry, spec) in write.obj("entries")!!.fields) entries[entry] = materialize(spec as JsonValue.Obj)
            val preview = when (val p = write["preview"]) {
                is JsonValue.Str -> if (p.value == "current") FanotePreviewInput.Current else error("bad preview")
                is JsonValue.Obj -> FanotePreviewInput.Source(p.string("source")!!)
                else -> null
            }
            val generator = write.obj("generator")!!
            val unknown = write.obj("unknownKeys")?.fields ?: emptyMap()
            val result = writeFanote(
                FanoteWriteInput(
                    kind = write.string("kind")!!,
                    title = write.string("title")!!,
                    created = write.string("created")!!,
                    modified = write.string("modified")!!,
                    generator = FanoteGenerator(generator.string("app")!!, generator.string("version")!!, generator.string("platform")!!),
                    entries = entries,
                    preview = preview,
                    legacyExtension = write.string("legacyExtension"),
                    unknownKeys = unknown,
                ),
            )
            val committed = File(dir, vector.string("file")!!).readBytes()
            assertEquals(vector.string("sha256"), sha256Hex(result.bytes), name)
            assertContentEquals(committed, result.bytes, name)
            assertEquals(vector.string("contentHash"), result.manifest.contentHash, name)

            val archive = openFanote(committed)
            val all = archive.readAll()
            assertEquals(entries.keys.sortedWith(entryNameOrder), all.keys.toList(), name)
            for ((entry, bytes) in entries) assertContentEquals(bytes, all[entry], "$name/$entry")
            assertEquals(vector.string("contentHash"), archive.actualContentHash(), name)
            assertEquals(emptyList(), archive.warnings, name)
            assertFalse(archive.readOnly)
            assertTrue(looksLikeFanote(committed.copyOf(128)))

            // Read and write back: the same bytes again (unknown keys and entries survive).
            val again = writeFanote(
                FanoteWriteInput(
                    archive.manifest.kind, archive.manifest.title, archive.manifest.created, archive.manifest.modified,
                    archive.manifest.generator, all,
                    archive.manifest.preview?.let { if (it.stale) FanotePreviewInput.Source(it.source) else FanotePreviewInput.Current },
                    archive.manifest.legacyExtension, archive.manifest.unknownKeys,
                ),
            )
            assertContentEquals(committed, again.bytes, "$name rewritten")
        }
    }

    @Test
    fun hostileArchivesFailWithTheDesktopsCodes() {
        for (vector in list("invalid")) {
            val bytes = File(dir, vector.string("file")!!).readBytes()
            val error = assertFailsWith<FanoteException>(vector.string("name")) { openFanote(bytes).readAll() }
            assertEquals(vector.string("error"), error.code.code, "${vector.string("name")}: ${error.message}")
        }
    }

    @Test
    fun archivesFromOtherToolsOpenWithTheDesktopsWarnings() {
        for (vector in list("foreign")) {
            val archive = openFanote(File(dir, vector.string("file")!!).readBytes())
            archive.readAll()
            archive.actualContentHash()
            val expected = (vector["warnings"] as JsonValue.Arr).items.map { (it as JsonValue.Str).value }
            assertEquals(expected, archive.warnings.map { it.code }, vector.string("name"))
        }
    }

    @Test
    fun deflateRoundTripsWithZlibForManyShapes() {
        val inputs = mutableListOf(ByteArray(0))
        for (size in 1 until 600 step 37) inputs.add(xorshift(size, size, "ab"))
        inputs.add(xorshift(3, 200_000, "0123456789,.[]{}"))
        inputs.add(ByteArray(70_000))
        for (input in inputs) {
            val packed = deflateRaw(input)
            assertContentEquals(input, inflate(packed, input.size))
            assertContentEquals(packed, deflateRaw(input))
        }
        // Our reader takes zlib's output too.
        val text = "Lorem ipsum dolor sit amet, ".repeat(2000).toByteArray()
        for (level in listOf(0, 1, 6, 9)) {
            val deflater = Deflater(level, true)
            deflater.setInput(text)
            deflater.finish()
            val buffer = ByteArray(text.size + 1024)
            val n = deflater.deflate(buffer)
            deflater.end()
            val zip = writeZipWithRaw("note.md", text, buffer.copyOf(n))
            val directory = readZipDirectory(zip)
            assertContentEquals(text, extractZipEntry(zip, directory.byName.getValue("note.md")))
        }
    }

    /** A one-entry archive around an already deflated payload (zlib's), using the format's own header layout. */
    private fun writeZipWithRaw(name: String, data: ByteArray, payload: ByteArray): ByteArray {
        val nameBytes = name.toByteArray()
        val out = java.io.ByteArrayOutputStream()
        fun u16(v: Int) { out.write(v and 0xff); out.write((v ushr 8) and 0xff) }
        fun u32(v: Long) { u16((v and 0xffff).toInt()); u16(((v ushr 16) and 0xffff).toInt()) }
        val crc = java.util.zip.CRC32().apply { update(data) }.value
        u32(0x04034b50); u16(20); u16(0x0800); u16(8); u16(0); u16(0x21); u32(crc); u32(payload.size.toLong()); u32(data.size.toLong()); u16(nameBytes.size); u16(0)
        out.write(nameBytes); out.write(payload)
        val central = out.size().toLong()
        u32(0x02014b50); u16(20); u16(20); u16(0x0800); u16(8); u16(0); u16(0x21); u32(crc); u32(payload.size.toLong()); u32(data.size.toLong()); u16(nameBytes.size); u16(0); u16(0); u16(0); u16(0); u32(0); u32(0)
        out.write(nameBytes)
        val size = out.size() - central
        u32(0x06054b50); u16(0); u16(0); u16(1); u16(1); u32(size); u32(central); u16(0)
        return out.toByteArray()
    }

    @Test
    fun entryNamesFollowTheDesktopRules() {
        for (ok in listOf("note.md", "pictures/a1.png", "files/Übersicht 2026.pdf", "a/b/c/d/e/f/g/h", "pictures/", "x.y.z", "日本/メモ.md")) {
            assertNull(entryNameProblem(ok), ok)
        }
        for (bad in listOf("", "/abs", "../x", "a/../b", "a/./b", "a//b", "a\\b", "C:/x", "a/b:c", "nul", "Com1.txt", "a/LPT9", "trail.", "trail ", " lead", "x\u0000", "x\u007f", "a/b/c/d/e/f/g/h/i", "x".repeat(256), "e\u0301", "\ud800x", "con .txt", "a.\u0085")) {
            if (bad == "a.\u0085") assertNull(entryNameProblem(bad), "NEL is not a JavaScript space") else assertNotNull(entryNameProblem(bad), bad)
        }
        assertTrue(isStoredByName("document.pdf") && isStoredByName("pictures/A.JPG") && !isStoredByName("note.famd") && !isStoredByName("pdf"))
    }

    @Test
    fun canonicalJsonMatchesTheDesktop() {
        val value = parseStrictJson("""{"b":1,"a":[1,{"d":null,"c":"x"}],"e":{},"f":[]}""")
        assertEquals("{\n  \"a\": [\n    1,\n    {\n      \"c\": \"x\",\n      \"d\": null\n    }\n  ],\n  \"b\": 1,\n  \"e\": {},\n  \"f\": []\n}\n", canonicalJson(value))
        val escapes = JsonValue.Obj().apply { fields["s"] = JsonValue.Str("ä\"\\\n\u0001\u2028😀\ud800") }
        assertEquals("{\n  \"s\": \"ä\\\"\\\\\\n\\u0001\u2028😀\\ud800\"\n}\n", canonicalJson(escapes))
        assertFailsWith<FanoteException> { canonicalJson(parseStrictJson("""{"x":1.5}""")) }
        assertFailsWith<FanoteException> { parseStrictJson("{\u00a0}") }
        assertEquals("{\n  \"x\": 100\n}\n", canonicalJson(parseStrictJson("""{"x":1e2}""")))
    }
}
