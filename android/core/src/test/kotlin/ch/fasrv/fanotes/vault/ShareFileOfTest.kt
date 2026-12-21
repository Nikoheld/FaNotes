package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.share.ShareLinkRecord
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.parseShareDirectory
import ch.fasrv.fanotes.share.rememberConverted
import ch.fasrv.fanotes.share.serializeShareDirectory
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The lookup of an upload ([shareFileOf]) never guesses; the lookup of a tapped link ([noteFileOf]) may. */
class ShareFileOfTest {
    private fun vault(vararg files: Pair<String, String>): DirectoryVault {
        val io = DirectoryVault(Files.createTempDirectory("share-file"))
        for ((path, text) in files) {
            io.write(path, if (isFanotePath(path)) newMarkdownFanote("t", text.toByteArray(), FanoteTestVault.generator, "2026-12-01T08:00:00.000Z") else text.toByteArray())
        }
        return io
    }

    private fun DirectoryVault.alias(old: String, archive: String) = apply { write(FANOTE_ALIASES_PATH, """{"v":1,"aliases":{"$old":"$archive"}}""".toByteArray()) }

    @Test
    fun onlyTheExactFileTheRememberedArchiveOrTheAliasCount() {
        val io = vault("X.fanote" to "other")
        assertNull(shareFileOf(io, "X.md"), "a name that fits is no proof")
        assertEquals("X.fanote", noteFileOf(io, "X.md"), "a tapped link may search by name")
        assertEquals("X.fanote", shareFileOf(io, "X.fanote"))
        assertEquals("X.fanote", shareFileOf(io, "X.md", remembered = "X.fanote"))
        io.alias("X.md", "X.fanote")
        assertEquals("X.fanote", shareFileOf(io, "X.md"))
        assertNull(shareFileOf(io, "X.md", otherArchive = "X.fanote"), "the archive another note of that name went to")
        assertNull(shareFileOf(io, "X.pdf"), "a text is no PDF")
        io.write("X.md", "mine".toByteArray())
        assertEquals("X.md", shareFileOf(io, "X.md", remembered = "X.fanote"), "the exact file wins")
    }

    @Test
    fun aRememberedOrAliasedArchiveThatIsGoneMeansNothing() {
        val io = vault("X.fanote" to "other", "Y.fanote" to "third").alias("X.md", "X (2).fanote")
        assertNull(shareFileOf(io, "X.md"))
        assertNull(shareFileOf(io, "X.md", remembered = "X (3).fanote"))
        io.alias("X.md", "Y.fanote")
        assertNull(shareFileOf(io, "X.md", remembered = "X (3).fanote"), "the alias does not stand in for what the link followed")
        assertEquals("Y.fanote", shareFileOf(io, "X.md"))
        for (hidden in listOf("../X.fanote", ".fanotes/X.fanote", "X.md")) assertNull(shareFileOf(vault(), "X.md", remembered = hidden), hidden)
    }

    @Test
    fun aRecordKeepsWhereItsNoteWentAndOneFromBeforeLoads() {
        val old = """{"shares":[{"id":"abcdef0012345678abcdef0012345678","link":"l","title":"T","rootPath":"S/X.md","mode":"live","kind":"note","createdAt":"","stopped":false}]}"""
        val loaded = parseShareDirectory(old).single()
        assertEquals(Triple("", "", false), Triple(loaded.archive, loaded.otherArchive, loaded.notUpdated))
        val folder = loaded.copy(id = "bbbbbbbb12345678bbbbbbbb12345678", kind = "folder", rootPath = "S")
        val converted = rememberConverted(listOf(loaded, folder, loaded.copy(rootPath = "S/Y.md"), loaded.copy(vault = "other")), "", "S/X.md", "S/X (2).fanote")
        assertEquals(listOf("S/X (2).fanote", "", "", ""), converted.map { it.archive })
        // The first conversion of the file stays: a later note of that name is another one.
        assertEquals("S/X (2).fanote", rememberConverted(converted, "", "S/X.md", "S/X (3).fanote").first().archive)
        val full = ShareLinkRecord("abcdef0012345678abcdef0012345678", "l", "T", "S/X.md", ShareMode.LIVE, "note", "", archive = "S/A.fanote", otherArchive = "S/B.fanote", vault = "v1", notUpdated = true)
        val back = parseShareDirectory(serializeShareDirectory(listOf(full))).single()
        assertEquals(Triple("S/A.fanote", "S/B.fanote", true), Triple(back.archive, back.otherArchive, back.notUpdated))
        assertEquals("v1", back.vault)
    }
}
