package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.noteEndingOf
import ch.fasrv.fanotes.vault.withoutNoteEnding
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
    fun theNearestFolderStaysTheChoiceAndTheExactFileComesFirst() {
        // An `X.md` beside `X.fanote` can be another note: the link opens the file it names, as on the desktop.
        val twice = listOf("Mathe/Algebra.md", "Mathe/Algebra.fanote")
        for ((spelling, note) in listOf("Algebra" to twice[0], "Algebra.md" to twice[0], "Mathe/Algebra" to twice[0], "Mathe/Algebra.md" to twice[0], "Mathe/Algebra.fanote" to twice[1])) {
            assertEquals(note, resolveWikiTarget(spelling, twice), spelling)
            assertEquals(note, resolveWikiTarget(spelling, twice.reversed()), spelling)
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
        // Another kind is another note, also when it is the only one of the name.
        for (link in listOf("Skript.pdf", "Mathe/Skript.pdf", "Mathe/Skript.PDF")) assertNull(resolveWikiTarget(link, listOf("Mathe/Skript.fanote", "Mathe/Skript.md", "Mathe/Skript.famd")), link)
        for (link in listOf("Skript.md", "Skript.markdown", "Skript.famd", "Mathe/Skript.md")) {
            assertNull(resolveWikiTarget(link, listOf("Mathe/Skript.fanote")) { true }, link)
            assertNull(resolveWikiTarget(link, listOf("Mathe/Skript.pdf")), link)
        }
        assertEquals("Mathe/Skript.fanote", resolveWikiTarget("Skript.fanote", listOf("Mathe/Skript.fanote")) { true })
        assertEquals("Chemie/Blatt.fanote", resolveWikiTarget("Blatt.md", script, "Bio/Text.fanote"))
        // Two archives of one name: only their content says which is the PDF.
        val archives = listOf("Mathe/Skript.fanote", "Bio/Skript.fanote")
        val bioIsPdf = { path: String -> path.startsWith("Bio/") }
        for (source in listOf(null, "Mathe/Text.fanote", "Bio/Text.fanote")) {
            assertEquals("Bio/Skript.fanote", resolveWikiTarget("Skript.pdf", archives, source, isPdf = bioIsPdf), "$source")
            assertEquals("Mathe/Skript.fanote", resolveWikiTarget("Skript.md", archives, source, isPdf = bioIsPdf), "$source")
        }
        assertEquals("Bio/Skript.fanote", resolveWikiTarget("Skript", archives, "Bio/Text.fanote", isPdf = bioIsPdf))
        assertEquals("Bio/Skript.fanote", resolveWikiTarget("Skript.pdf", listOf("Skript.fanote", "Bio/Skript.fanote"), null, isPdf = bioIsPdf), "not the text in the root")
        // The PDF file itself, whatever lies beside it.
        assertEquals("Mathe/Skript.pdf", resolveWikiTarget("Skript.pdf", listOf("Mathe/Skript.fanote", "Mathe/Skript.pdf")))
        assertEquals("Mathe/Skript.pdf", resolveWikiTarget("Skript.pdf", listOf("Mathe/Skript.pdf", "Mathe/Skript.fanote")) { true })
        assertEquals("Bio/Skript.fanote", resolveWikiTarget("Skript.pdf", listOf("Mathe/Blatt.fanote", "Bio/Skript.fanote", "Text.fanote"), null, isPdf = bioIsPdf))
        assertEquals("Deutsch/Roman.story", resolveWikiTarget("Deutsch/Roman.story", script + "Deutsch/Roman.story"))
        assertEquals("Mathe/Kapitel 1.2.fanote", resolveWikiTarget("Kapitel 1.2", listOf("Mathe/Kapitel 1.2.fanote")))
    }

    /** `Skript.md` and `Skript.pdf` of one folder: the conversion numbers one of them and notes it in the aliases. */
    @Test
    fun aLinkFindsTheNoteThatGotANumberedName() {
        val paths = listOf("Mathe/Skript.fanote", "Mathe/Skript (2).fanote", "Bio/Start (2).fanote", "Bio/Start.fanote")
        val aliases = mapOf("Mathe/Skript.pdf" to "Mathe/Skript (2).fanote", "Bio/Start.md" to "Bio/Start (2).fanote", "Mathe/Weg.md" to "Mathe/Weg (2).fanote")
        fun open(link: String, source: String? = "Mathe/Text.fanote", known: Map<String, String> = aliases) = resolveWikiTarget(link, paths, source, known) { it == "Mathe/Skript (2).fanote" }
        for (link in listOf("Skript.pdf", "Mathe/Skript.pdf", "skript.PDF", "Skript (2)", "Skript (2).pdf")) assertEquals("Mathe/Skript (2).fanote", open(link), link)
        for (link in listOf("Skript", "Skript.md", "Mathe/Skript", "Mathe/Skript.md")) assertEquals("Mathe/Skript.fanote", open(link), link)
        assertNull(open("Skript.pdf", known = emptyMap()), "without the alias it is not found, and the text is not opened instead")
        // Two texts of one name: with the ending the link means the old file, without it the note that has the title now.
        assertEquals("Bio/Start (2).fanote", open("Bio/Start.md"))
        assertEquals("Bio/Start.fanote", open("Bio/Start"))
        assertNull(open("Weg.md"), "the numbered note is gone")
        // An alias to a note of another kind is no answer.
        assertNull(open("Skript.pdf", known = mapOf("Mathe/Skript.pdf" to "Mathe/Skript.fanote")))
    }

    /** Without `.fanote` files every link that opened a note before opens the same one: [resolverBeforePages] is the old code. */
    @Test
    fun aLinkThatOpenedANoteBeforeOpensTheSameNote() {
        val random = kotlin.random.Random(20261219)
        val folders = listOf("", "Mathe/", "Mathe/Teil/", "Bio/", "bio/Teil/")
        val stems = listOf("Skript", "skript", "Kapitel 1.2", "Übung", "A.md", "Blatt.famd", "B.pdf")
        val endings = listOf(".md", ".markdown", ".famd", ".pdf", ".docx", ".story", ".MD", ".Pdf", "")
        val changed = mutableListOf<String>()
        var kept = 0
        var added = 0
        repeat(40_000) {
            val paths = List(1 + random.nextInt(8)) { folders.random(random) + stems.random(random) + endings.random(random) }.distinct()
            val source = listOf(null, folders.random(random) + "Text.md", paths.random(random)).random(random)
            // Every second link names a note of this vault: by its path, its path without the ending, or its title.
            val target = if (random.nextBoolean()) paths.random(random).let { listOf(it, it.substringBeforeLast('.'), it.substringAfterLast('/').substringBeforeLast('.')).random(random) }
            else listOf("", "", "", "Mathe/", "Mathe/Teil/", "bio/", "/", "Teil/", "Mathe\\").random(random) + stems.random(random) + (endings + listOf("", "", ".fanote")).random(random)
            val before = resolverBeforePages(target, paths, source)
            val now = resolveWikiTarget(target, paths, source)
            when {
                before == null -> if (now != null) {
                    added += 1
                    val named = noteEndingOf(target)
                    if (named.isNotEmpty() && named != ".fanote" && (named == ".pdf") != (noteEndingOf(now) == ".pdf")) changed += "[[$target]] opens another kind: $now $paths"
                }
                before == now -> kept += 1
                else -> changed += "[[$target]] in $source: $before -> $now $paths"
            }
        }
        assertEquals(emptyList(), changed.take(5), "${changed.size} links open another note than before")
        assertTrue(kept > 5_000 && added > 500, "the random vaults must hold both cases: $kept kept, $added new")
        println("random vaults: $kept links unchanged, $added found that were dead before")
    }

    /** Every note becomes an archive, a second one of a name is numbered and has its alias: a link with an ending keeps its note. */
    @Test
    fun aLinkWithAnEndingOpensTheSameNoteAfterTheConversion() {
        val random = kotlin.random.Random(20261221)
        val lost = mutableListOf<String>()
        repeat(40_000) {
            val notes = List(1 + random.nextInt(8)) { listOf("", "Mathe/", "Mathe/Teil/", "Bio/").random(random) + listOf("Skript", "Kapitel 1.2", "Übung", "Blatt").random(random) + listOf(".md", ".markdown", ".famd", ".pdf").random(random) }.distinct()
            // A page beside a text or a PDF of its name is their companion, not a note.
            val own = notes.filter { note -> !note.endsWith(".famd") || notes.none { it != note && withoutNoteEnding(it) == withoutNoteEnding(note) } }
            val now = LinkedHashMap<String, String>()
            for (note in own.sortedBy { listOf(".md", ".markdown", ".famd", ".pdf").indexOf(noteEndingOf(it)) }) {
                val stem = withoutNoteEnding(note)
                now[note] = generateSequence(1) { it + 1 }.map { if (it == 1) "$stem.fanote" else "$stem ($it).fanote" }.first { it !in now.values }
            }
            val aliases = now.filter { (old, archive) -> withoutNoteEnding(old) != withoutNoteEnding(archive) }
            val old = now.entries.associate { (note, archive) -> archive to withoutNoteEnding(archive) + noteEndingOf(note) }
            val source = own.random(random)
            val target = own.random(random).let { if (random.nextBoolean()) it else it.substringAfterLast('/') }
            val before = resolveWikiTarget(target, own, source)
            val after = resolveWikiTarget(target, now.values.toList(), now[source], aliases, oldPathOf = old::getValue)
            if (before == null || after != now[before]) lost += "[[$target]] in $source: $before -> $after $own"
        }
        assertEquals(emptyList(), lost.take(5), "${lost.size} links open another note after the conversion")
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

// The resolver as it was before handwriting pages and `.fanote` names counted. Only a reference: do not improve it.
private fun resolverBeforePages(target: String, paths: List<String>, sourcePath: String? = null): String? {
    val trimmed = target.trim()
    if (trimmed.isEmpty()) return null
    val withExtension = if (trimmed.lowercase(java.util.Locale.GERMANY).endsWith(".md") || trimmed.lowercase(java.util.Locale.GERMANY).endsWith(".markdown") || trimmed.lowercase(java.util.Locale.GERMANY).endsWith(".pdf")) {
        trimmed
    } else {
        "$trimmed.md"
    }
    paths.firstOrNull { it == trimmed || it == withExtension }?.let { return it }
    val wanted = trimmed.lowercase(java.util.Locale.GERMANY)
    val matches = paths.filter { titleBeforePages(it).lowercase(java.util.Locale.GERMANY) == wanted }
    if (matches.isEmpty()) return null
    val folder = sourcePath?.substringBeforeLast('/', "").orEmpty()
    return matches.firstOrNull { it.substringBeforeLast('/', "") == folder } ?: matches.minBy { it.length }
}

private fun titleBeforePages(path: String): String {
    val name = path.substringAfterLast('/')
    return name.replace(Regex("""\.(md|markdown|pdf)$""", RegexOption.IGNORE_CASE), "").ifEmpty { path }
}
