package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BacklinksTest {
    @Test
    fun anotherNoteThatNamesThisTitleIsABacklink() {
        val found = backlinksFor(
            "Mathe/Algebra.md",
            listOf(
                "Deutsch/Text.md" to "Siehe [[Algebra]] im Heft.",
                "Mathe/Algebra.md" to "Selbst [[Algebra]].",
            ),
        )
        assertEquals(1, found.size)
        assertEquals("Deutsch/Text.md", found[0].path)
        assertEquals("Text", found[0].title)
        assertTrue(found[0].excerpt.contains("[[Algebra]]"))
        assertEquals(listOf("Andere"), wikilinkTargets("Siehe [[Andere#Kapitel|hier]] und [[Andere]]"))
        val example = "Siehe [[Algebra]] und `[[Physik]]`.\n```\n[[Chemie]]\n```\n"
        assertEquals(listOf("Algebra"), wikilinkTargets(example))
        val onlyCode = backlinksFor("Mathe/Physik.md", listOf("Deutsch/Text.md" to "Beispiel `[[Physik]]`."))
        assertEquals(0, onlyCode.size)
        val byPath = backlinksFor(
            "Mathe/Algebra.md",
            listOf(
                "Index.md" to "Siehe [[Mathe/Algebra]] und [[Mathe/Algebra.md]].",
                "Deutsch/Text.md" to "[[Deutsch/Algebra]] ist ein anderes Fach.",
                "Extra.md" to "[[Algebra.md]]",
            ),
        )
        assertEquals(listOf("Extra.md", "Index.md"), byPath.map { it.path }.sorted())
        val dotted = "İ".repeat(50) + "[[Algebra]] Ende"
        val shifted = backlinksFor("Mathe/Algebra.md", listOf("Deutsch/Text.md" to dotted))
        assertEquals(1, shifted.size)
        assertTrue(shifted[0].excerpt.contains("[[Algebra]]"))
    }

    @Test
    fun wikiTargetPrefersTheSameFolderThenTheShortestPath() {
        val paths = listOf("Mathe/Algebra.md", "Deutsch/Algebra.md", "Note.md", "Fach/Note.md", "Loose.md")
        assertEquals("Mathe/Algebra.md", resolveWikiTarget("Mathe/Algebra.md", paths))
        assertEquals("Mathe/Algebra.md", resolveWikiTarget("Algebra", paths, "Mathe/Aufgaben.md"))
        assertEquals("Deutsch/Algebra.md", resolveWikiTarget("Algebra", paths, "Deutsch/Text.md"))
        assertEquals("Note.md", resolveWikiTarget("Note", paths, "Andere/Text.md"))
        assertEquals("Loose.md", resolveWikiTarget("loose", paths))
        assertNull(resolveWikiTarget("Fehlt", paths))
        assertNull(resolveWikiTarget("  ", paths))
    }

    /** `[[Algebra]]`, `[[Algebra.md]]`, `[[Algebra.famd]]` and `[[Algebra.fanote]]` are the same link, in every form a note has. */
    @Test
    fun everySpellingOfALinkFindsTheNoteInWhicheverFormItExists() {
        val spellings = listOf("Algebra", "Algebra.md", "Algebra.famd", "Algebra.fanote", "Mathe/Algebra", "Mathe/Algebra.md", "Mathe/Algebra.famd", "Mathe/Algebra.fanote")
        val missed = mutableListOf<String>()
        for (form in listOf(".md", ".markdown", ".famd", ".fanote")) {
            val note = "Mathe/Algebra$form"
            val paths = listOf("Physik/Text$form", note, "Physik/Mechanik$form")
            for (spelling in spellings) {
                if (resolveWikiTarget(spelling, paths, "Physik/Text$form") != note) missed += "[[$spelling]] does not open $note"
                val found = backlinksFor(note, listOf("Physik/Text$form" to "Siehe [[$spelling]].", note to "# Algebra"))
                if (found.map { it.path to it.title } != listOf("Physik/Text$form" to "Text")) missed += "[[$spelling]] is no backlink of $note"
            }
        }
        assertEquals(emptyList(), missed)
    }

    @Test
    fun theConvertedNoteWinsAndTheNearestFolderStaysTheChoice() {
        val twice = listOf("Mathe/Algebra.md", "Mathe/Algebra.famd", "Mathe/Algebra.fanote")
        for (spelling in listOf("Algebra", "Algebra.md", "Algebra.famd", "Algebra.fanote", "Mathe/Algebra", "Mathe/Algebra.md")) {
            assertEquals("Mathe/Algebra.fanote", resolveWikiTarget(spelling, twice), spelling)
            assertEquals("Mathe/Algebra.fanote", resolveWikiTarget(spelling, twice.reversed()), spelling)
        }
        // The folder is chosen first, as before: the own folder, then the shortest path. The form only decides inside it.
        val folders = listOf("Mathe/Algebra.fanote", "Deutsch/Algebra.md", "Note.fanote", "Fach/Note.md", "Fach/Sub/Loose.fanote", "Fach/Loose.md")
        assertEquals("Deutsch/Algebra.md", resolveWikiTarget("Algebra", folders, "Deutsch/Text.fanote"))
        assertEquals("Mathe/Algebra.fanote", resolveWikiTarget("Algebra", folders, "Mathe/Aufgaben.fanote"))
        assertEquals("Note.fanote", resolveWikiTarget("Note", folders, "Andere/Text.fanote"))
        assertEquals("Fach/Loose.md", resolveWikiTarget("Loose", folders, "Andere/Text.fanote"))
        assertNull(resolveWikiTarget("Physik/Algebra", folders), "a path never means another folder")
        // A link that names the PDF means the PDF, and a text link prefers a text note to a PDF of the same name.
        val script = listOf("Mathe/Skript.fanote", "Mathe/Skript.pdf", "Bio/Blatt.pdf", "Chemie/Blatt.fanote")
        assertEquals("Mathe/Skript.pdf", resolveWikiTarget("Skript.pdf", script))
        assertEquals("Mathe/Skript.fanote", resolveWikiTarget("Skript", script))
        assertEquals("Mathe/Skript.fanote", resolveWikiTarget("Skript.pdf", listOf("Mathe/Skript.fanote")))
        assertEquals("Chemie/Blatt.fanote", resolveWikiTarget("Blatt.md", script, "Bio/Text.fanote"))
        assertEquals("Deutsch/Roman.story", resolveWikiTarget("Deutsch/Roman.story", script + "Deutsch/Roman.story"))
        assertEquals("Mathe/Kapitel 1.2.fanote", resolveWikiTarget("Kapitel 1.2", listOf("Mathe/Kapitel 1.2.fanote")))
    }

    @Test
    fun theDesktopAndTheTabletAgreeWhichNoteALinkNames() {
        var directory: File? = File(System.getProperty("user.dir")).absoluteFile
        var file: File? = null
        while (directory != null && file == null) {
            file = File(directory, "fanotes/scripts/fixtures/wiki-link-vectors.json").takeIf { it.isFile }
            directory = directory.parentFile
        }
        val vectors = (parseJson(assertNotNull(file, "wiki-link-vectors.json not found").readText()) as JsonValue.Obj).array("matches")!!.items.map { it as JsonValue.Obj }
        assertTrue(vectors.size >= 18)
        val wrong = vectors.filter { wikiTargetMatchesNote(it.string("target")!!, it.string("path")!!) != (it.fields["expected"] as JsonValue.Bool).value }
        assertEquals(emptyList(), wrong.map { "${it.string("target")} -> ${it.string("path")}" })
    }
}
