package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The note merge gives the same bytes as the desktop's `mergeNoteStrict` (src/lib/sync/autoMerge.ts), and refuses
 * exactly where the desktop refuses. The cases in `fanotes/scripts/fixtures/merge-golden.json` are generated from the
 * TypeScript code (`node scripts/gen-merge-golden.mjs`).
 */
class AutoMergeTest {
    private val cases: List<JsonValue.Obj> by lazy {
        var directory: File? = File(System.getProperty("user.dir")).absoluteFile
        var file: File? = null
        while (directory != null && file == null) {
            file = File(directory, "fanotes/scripts/fixtures/merge-golden.json").takeIf { it.isFile }
            directory = directory.parentFile
        }
        val root = parseJson(assertNotNull(file, "fanotes/scripts/fixtures/merge-golden.json not found").readText(Charsets.UTF_8)) as JsonValue.Arr
        root.items.map { it as JsonValue.Obj }
    }

    @Test
    fun everyGoldenCaseGivesTheDesktopsBytesOrTheDesktopsRefusal() {
        assertTrue(cases.size >= 40)
        val failures = ArrayList<String>()
        for (case in cases) {
            val name = case.string("name")!!
            val got = mergeNoteStrict(
                case.string("base")!!.toByteArray(),
                case.string("local")!!.toByteArray(),
                case.string("remote")!!.toByteArray(),
            )?.toString(Charsets.UTF_8)
            val expected = case.string("expected")
            if (got != expected) failures.add("$name: " + when {
                expected == null -> "the desktop refuses, this merged"
                got == null -> "the desktop merges, this refused"
                else -> {
                    val at = expected.indices.firstOrNull { it >= got.length || expected[it] != got[it] } ?: expected.length
                    "different bytes from index $at: expected ...${expected.drop(at).take(100)} got ...${got.drop(at).take(100)}"
                }
            })
        }
        assertEquals(emptyList(), failures)
    }

    @Test
    fun bothRefusalsAndMergesAreCovered() {
        assertTrue(cases.any { it.string("expected") == null })
        assertTrue(cases.any { it.string("expected") != null })
    }

    @Test
    fun bytesThatAreNotUtf8AreRefused() {
        assertNull(mergeNoteStrict("a\n".toByteArray(), byteArrayOf(0x61, 0xC3.toByte(), 0x0A), "b\n".toByteArray()))
    }
}
