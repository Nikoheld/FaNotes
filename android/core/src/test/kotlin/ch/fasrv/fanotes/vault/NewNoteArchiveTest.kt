package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.FanoteGenerator
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A note created while the vault uses `.fanote` is an archive at once: nothing is left for the next conversion run. */
class NewNoteArchiveTest {
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "android")

    private fun withStore(asArchive: Boolean, block: (java.nio.file.Path, NoteStore) -> Unit) {
        val root = Files.createTempDirectory("new-note-archive")
        try {
            block(root, NoteStore(DirectoryVault(root), deviceName = { "Test" }, newArchiveGenerator = { if (asArchive) generator else null }))
        } finally {
            root.toFile().deleteRecursively()
        }
    }

    @Test
    fun createdNoteIsAnArchiveWhenTheFormatIsOn() = withStore(true) { root, store ->
        val path = store.createUniqueMarkdown("Bio", "Zelle")
        assertEquals("Bio/Zelle.md", path)
        assertTrue(Files.exists(root.resolve("Bio/Zelle.fanote")))
        assertFalse(Files.exists(root.resolve("Bio/Zelle.md")))
        assertFalse(Files.exists(root.resolve("Bio/Zelle.famd")))
        // The next new note of that name takes the archive's name into account (no `.md` beside the archive).
        assertEquals("Bio/Zelle 2.md", store.createUniqueMarkdown("Bio", "Zelle"))
        assertFalse(Files.exists(root.resolve("Bio/Zelle 2.md")))
    }

    @Test
    fun importedTextIsAnArchiveToo() = withStore(true) { root, store ->
        store.importMarkdownNote("", "Geteilt.md", "# Geteilt\n\ninhalt\n")
        assertTrue(Files.exists(root.resolve("Geteilt.fanote")))
        assertFalse(Files.exists(root.resolve("Geteilt.md")))
    }

    @Test
    fun importedPdfIsAnArchiveToo() = withStore(true) { root, store ->
        val path = store.importUniquePdf("Bio", "Skript.pdf", FanoteTestVault.pdfBytes)
        assertEquals("Bio/Skript.fanote", path)
        assertEquals(listOf("Skript.fanote"), root.resolve("Bio").toFile().list()!!.toList())
        val archive = ch.fasrv.fanotes.fanote.openFanote(Files.readAllBytes(root.resolve(path)))
        assertEquals("pdf", archive.manifest.kind)
        assertTrue(archive.read("document.pdf").contentEquals(FanoteTestVault.pdfBytes))
        assertEquals("Bio/Skript 2.fanote", store.importUniquePdf("Bio", "Skript.pdf", FanoteTestVault.pdfBytes))
        store.importUniquePdf("Mit mir geteilt/Ben", "Blatt.pdf", FanoteTestVault.pdfBytes)
        assertTrue(Files.exists(root.resolve("Mit mir geteilt/Ben/Blatt.pdf")))
    }

    @Test
    fun sharedInboxAndFlagOffStayLegacy() {
        withStore(true) { root, store ->
            store.createMarkdown("Mit mir geteilt/Ben", "Aus Freigabe")
            assertTrue(Files.exists(root.resolve("Mit mir geteilt/Ben/Aus Freigabe.md")))
            assertFalse(Files.exists(root.resolve("Mit mir geteilt/Ben/Aus Freigabe.fanote")))
        }
        withStore(false) { root, store ->
            store.createMarkdown("", "Alt")
            assertTrue(Files.exists(root.resolve("Alt.md")))
            assertFalse(Files.exists(root.resolve("Alt.fanote")))
        }
    }
}
