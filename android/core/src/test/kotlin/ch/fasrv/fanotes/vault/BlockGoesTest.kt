package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals

/** Does a version of an old `X.md` lack something of the block in the one here (FANOTE_FORMAT.md 11.7, point 4)? Made-up data. */
class BlockGoesTest {
    private val now = "2026-12-28T08:00:00.000Z"
    private val old = "# Zellen\n\nEin Kern.\n"
    private val new = "# Zellen\n\nEin Kern und eine Wand.\n"
    private fun stroke(id: String) = """{"id":"$id","tool":"pen","color":"#2457d6","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}"""
    private fun ink(vararg ids: String, height: Int = 1273, more: String = "") =
        """"ink":{"version":1,"title":"Zellen","paperStyle":"blank","sourceWidth":900,"sourceHeight":$height,"createdAt":"$now","updatedAt":"$now"$more,"strokes":[${ids.joinToString(",") { stroke(it) }}]}"""
    private val stats = """"pageStats":{"createdAt":"$now","modifiedAt":"$now"}"""
    private val box = """"textFields":[{"id":"b","page":1,"x":0.1,"y":0.4,"width":0.3,"text":"Kern","fontSize":16}]"""

    private fun json(vararg fields: String) = emptyFamdPayload(now).also { it.fields.putAll((parseJson("{${fields.joinToString(",")}}") as JsonValue.Obj).fields) }
    /** Written as they are, also a key no app knows. */
    private fun v1(text: String, vararg fields: String) = json(*fields).stringify().let { "$text\n<!-- fanotes-famd:v1 chars=${it.length} -->\n$it\n" }
    private fun v2(text: String, vararg fields: String) = serializeFamd(text, json(*fields), "v2")
    private fun headerless(text: String, vararg fields: String) = "$text\n${json(*fields).stringify()}\n"
    private fun newer(text: String) = "$text\n<!-- fanotes-famd:v3 chars=2 -->\n{\"schema\":\"fanotes-famd-v3\"}\n"
    private val forms = mapOf<String, (String, Array<String>) -> String>("v1" to { t, f -> v1(t, *f) }, "v2" to { t, f -> v2(t, *f) }, "headerless" to { t, f -> headerless(t, *f) })

    private fun check(goes: Boolean, here: String, next: String, what: String) =
        assertEquals(goes, blockGoes(here.encodeToByteArray(), next.encodeToByteArray()), what)

    @Test
    fun whatIsLackingInEachForm() {
        for ((name, form) in forms) {
            fun file(text: String, vararg fields: String) = form(text, arrayOf(*fields))
            check(true, file(old, ink("a", "b")), file(new, ink("b")), "$name: a stroke")
            check(true, file(old, ink("a")), new, "$name: no block")
            check(true, file(old, ink("a")), "", "$name: nothing at all")
            check(true, file(old, box), new, "$name: a box")
            check(true, file(old, ink("a"), box), file(new, ink("a")), "$name: the box of a drawing")
            check(true, file(old, ink("a")), file(new, ink("a", height = 900)), "$name: another sheet size")
            check(false, file(old, ink("a")), file(new, ink("a")), "$name: only the text")
            check(false, file(old, ink("a")), file(new, ink("a", "b"), box), "$name: everything and more")
            check(false, file(old, stats), new, "$name: statistics only")
            check(false, file(old, ink(), stats), new, "$name: statistics and an empty sheet")
        }
    }

    @Test
    fun whatNoAppKnowsCounts() {
        check(true, v1(old, stats, """"futureField":{"kind":"made-up"}"""), new, "in the payload")
        check(true, v1(old, ink(more = ""","futureField":{"kind":"made-up"}""")), new, "in the drawing")
        check(true, v1(old, ink("a", more = ""","searchTranscript":"Kern"""")), v1(new, ink("a")), "the recognised text")
        check(true, v1(old, """"noteBackups":[{"id":"b","createdAt":"$now","content":"# Zellen"}]"""), new, "a backup")
    }

    @Test
    fun aBlockNobodyCanRead() {
        for (whole in listOf(v1(old, ink("a")), v2(old, ink("a")))) {
            val damaged = whole.dropLast(20)
            check(true, damaged, new, "damaged here")
            check(true, damaged, whole, "damaged here, a good one arrives")
            check(true, damaged, damaged.replace("Ein Kern", "Zwei Kerne"), "damaged here and there")
            check(true, whole, damaged, "a damaged one arrives")
            check(true, whole, newer(new), "a newer one arrives")
        }
        check(true, newer(old), new, "newer here")
        check(true, newer(old), newer(new), "newer here and there")
        check(true, v1(old, ink("a")).trimEnd() + "\n\n" + v2("", ink("b")), v2(new, ink("b")), "two blocks, only the last one arrives")
        check(true, newer(old).trimEnd() + "\n\n" + v2("", ink("b")), v2(new, ink("b")), "a newer one in front of the one that arrives")
        check(true, "Text davor " + v2("", ink("a")).trimStart(), new, "a header behind other text")
    }

    @Test
    fun noBlock() {
        check(false, old, new, "text")
        check(false, "Die Zeile `fanotes-famd` ist ein Wort.\n", new, "a word of it")
    }
}
