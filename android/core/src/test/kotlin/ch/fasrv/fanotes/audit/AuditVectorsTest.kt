package ch.fasrv.fanotes.audit

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import kotlin.io.path.createTempDirectory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The same input gives the same answer as on the desktop: `fanotes/scripts/fixtures/audit-vectors.json`, made and checked by
 * `fanotes/electron/audit/vectors.test.cjs`.
 */
class AuditVectorsTest {
    private val vectors = run {
        var directory: File? = File("").absoluteFile
        while (directory != null && !File(directory, PATH).isFile) directory = directory.parentFile
        parseJson(File(assertNotNull(directory, "$PATH not found"), PATH).readText()) as JsonValue.Obj
    }
    private val key = vectors.string("key")!!.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    private val names = AuditPseudonyms(key)
    private val redactor = AuditRedactor({ names })

    private fun each(name: String, run: (String) -> Any) {
        val cases = vectors.array(name)!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.isNotEmpty(), name)
        val wrong = cases.mapNotNull { case ->
            val input = case.array("in")!!.items.joinToString("") { (it as JsonValue.Str).value }
            val wanted: Any = when (val out = case["out"]) { is JsonValue.Str -> out.value; is JsonValue.Bool -> out.value; else -> error("$name: $out") }
            val got = run(input)
            if (got == wanted) null else "$input\n  wanted $wanted\n  got    $got"
        }
        assertEquals("", wrong.joinToString("\n"), name)
    }

    @Test fun textKeepsContentAndLosesSecrets() = each("text", redactor::text)
    @Test fun logLosesNamesPathsAndAddresses() = each("log", redactor::log)
    @Test fun logWithoutAKeyHasNoPseudonyms() = each("logWithoutNames", AuditRedactor()::log)
    @Test fun secretsHeldInMemoryAreFoundInEverySpelling() {
        val held = vectors.array("held")!!.items.map { (it as JsonValue.Str).value }
        each("textWithHeld", AuditRedactor({ names }, { held })::text)
    }
    @Test fun valuesUnderSecretNamesGo() = each("value") { redactor.value(parseJson(it)).stringify() }
    @Test fun hasSecretSaysTheSame() = each("hasSecret", redactor::hasSecret)
    @Test fun secretKeys() = each("secretKey", AuditRedactor::isSecretKey)
    @Test fun pseudonymsOfNotes() = each("note", names::note)
    @Test fun pseudonymsOfOtherNames() = each("name", names::text)

    @Test fun theLinesOfTheJournalAreTheSame() {
        val folder = createTempDirectory("audit-vectors").toFile()
        File(folder, "key").writeText(vectors.string("key")!!)
        val journal = AuditJournal(folder, now = { 1_766_400_000_000 })
        val cases = vectors.array("lines")!!.items.map { it as JsonValue.Obj }
        fun lines() = File(folder, "journal").listFiles().orEmpty().flatMap { it.readLines() }
        for (case in cases) {
            val event = case.obj("event")!!
            val before = lines().size
            fun plain(value: JsonValue?): Any? = when (value) { is JsonValue.Str -> value.value; is JsonValue.Bool -> value.value; is JsonValue.Num -> value.value; is JsonValue.Arr -> value.items.map(::plain); else -> null }
            journal.record(
                AuditJournal.Level.valueOf(event.string("level")!!.uppercase()), event.string("area")!!, event.string("event")!!, event.string("note"), event.double("ms"), event.double("bytes")?.toLong(), event.string("code"),
                details = event.obj("d")?.fields?.mapValues { plain(it.value) }.orEmpty(),
            )
            journal.flush()
            val written = lines().drop(before)
            // The desktop keeps no switch inside a list and neither does the tablet; everything else is byte for byte.
            assertEquals(listOfNotNull((case["out"] as? JsonValue.Str)?.value), written.map { it.replace(Regex("\"s\":\"[0-9a-f]{8}\""), "\"s\":\"*\"") }, event.stringify())
        }
    }

    private companion object { const val PATH = "fanotes/scripts/fixtures/audit-vectors.json" }
}
