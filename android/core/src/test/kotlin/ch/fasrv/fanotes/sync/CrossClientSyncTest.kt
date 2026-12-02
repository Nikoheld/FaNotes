package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.readFamdForEdit
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.TestInstance
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * One account, every client: the desktop (the real desktop engine and Electron host, through
 * `fanotes/scripts/cross-client-sync-driver.mjs`), the FaNotes tablet app and Kanti+ (the shared Kotlin engine as
 * both apps build it), all against the real server module (`fanotes-site/sync-api.mjs`) on a local port.
 *
 * Needs `node` and `fanotes/node_modules` (npm ci in fanotes/). Without them the tests are skipped, unless
 * `FANOTES_CROSS_SYNC=required` (CI) turns the missing setup into a failure.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class CrossClientSyncTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val counter = AtomicInteger()

    @BeforeAll
    fun startDriver() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cross-client sync test cannot run: $missing")
        assumeTrue(missing == null, "cross-client sync test skipped: $missing")
        temp = Files.createTempDirectory("fanotes-cross-sync-kt-")
        driver = DesktopDriver.start()
    }

    @AfterAll
    fun stopDriver() {
        opened.asReversed().forEach { runCatching { it.close() } }
        driver?.close()
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private fun d() = driver!!
    private fun unique(prefix: String) = "$prefix${counter.incrementAndGet()}${System.nanoTime() % 100_000}"
    private fun desktop(name: String, platform: String = "linux") = Desktop(d(), unique(name), platform)
    private fun tablet(name: String = "Tablet") = AndroidDevice(d().origin, unique(name), "android", temp.resolve(unique("t"))).also { opened += it }
    private fun kantiPlus(name: String = "Kanti") = AndroidDevice(d().origin, unique(name), "android-phone", temp.resolve(unique("k"))).also { opened += it }

    private val password = "korrektes Pferd Batterie Äpfel"

    /** An account made on the desktop the way the app makes it today (username + password), with cloud sync turned on. */
    private fun desktopAccount(laptop: Desktop): String {
        val username = unique("ada.")
        laptop.createAccount(username, password)
        laptop.setVaultSync(true)
        return username
    }

    private fun famdWithStrokes(markdown: String, strokes: Int): ByteArray {
        val list = JsonValue.Arr()
        repeat(strokes) { index ->
            val points = JsonValue.Arr()
            repeat(10) { step -> points.items += JsonValue.Obj().put("x", jsonNumber(5.0 + step + index)).put("y", jsonNumber(9.0 + index)).put("pressure", jsonNumber(0.5)) }
            list.items += JsonValue.Obj().put("tool", jsonString("pen")).put("color", jsonString("#111111")).put("width", jsonNumber(2.0)).put("points", points)
        }
        val payload = emptyFamdPayload("2026-12-01T11:00:00.000Z").put("ink", JsonValue.Obj().put("strokes", list))
        return serializeFamd(markdown, payload).toByteArray(StandardCharsets.UTF_8)
    }

    private fun strokesOn(device: AndroidDevice, path: String): Int = readFamdForEdit(device.bytes(path)!!, "t", null).document.strokes.size

    private fun pdfBytes(label: String): ByteArray = (
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
            "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n% $label\ntrailer<</Root 1 0 R>>\n%%EOF\n"
        ).toByteArray(StandardCharsets.ISO_8859_1)

    private fun pngBytes(seed: Int): ByteArray = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A) + ByteArray(2048) { ((it * 31 + seed) % 251).toByte() }

    @Test
    fun aDesktopAccountSignsInOnTheTabletAndKantiPlusByItsUsername() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        laptop.put("Willkommen.md", "# Hallo\n")
        laptop.sync()
        val tablet = tablet()
        tablet.login(username, password)
        tablet.sync()
        assertEquals("# Hallo\n", tablet.text("Willkommen.md"))
        val phone = kantiPlus()
        // Typed with capitals, as people do: usernames are unique ignoring case.
        phone.login(username.uppercase(), password)
        phone.sync()
        assertEquals("# Hallo\n", phone.text("Willkommen.md"))
        assertEquals(username, phone.engine.state.value.account?.email, "the account is named by its username")
    }

    @Test
    fun everyKindOfNoteTravelsBetweenEveryPairOfClients() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        val tablet = tablet()
        val phone = kantiPlus()
        tablet.login(username, password)
        phone.login(username, password)

        // ── Desktop → tablet and Kanti+ ──
        val crlf = "# Zeilen\r\n\r\nWindows-Zeilenenden bleiben, wie sie sind.\r\n"
        laptop.put("Fächer/Mathe/Grüße 🎉 äöü.md", "# Grüße 🎉\n\nÄpfel, Öl, Übung – ß\n")
        laptop.put("Fächer/Deutsch/Windows.md", crlf)
        laptop.put("Fächer/Mathe/Skizze.famd", famdWithStrokes("# Skizze\n", 3).let { it })
        d().call("famd", "device" to laptop.name, "path" to "Fächer/Mathe/Desktop-Tinte.famd", "markdown" to "# Tinte vom Desktop\n", "strokes" to 4)
        d().call("famd", "device" to laptop.name, "path" to "Fächer/Mathe/Desktop-Tinte-v2.famd", "markdown" to "# v2\n", "strokes" to 5, "encoding" to "v2")
        laptop.put("Fächer/Physik/Blatt.pdf", pdfBytes("desktop"))
        d().call("famd", "device" to laptop.name, "path" to "Fächer/Physik/Blatt.famd", "markdown" to "", "strokes" to 2)
        laptop.put("Fächer/Physik/Bild.png", pngBytes(1))
        laptop.put(".fanotes/folder-colors.json", "{\"Fächer/Mathe\":\"#ef4444\"}\n")
        laptop.put(".fanotes/file-colors.json", "{\"Fächer/Mathe/Skizze.famd\":\"#22c55e\"}\n")
        laptop.put(".fanotes/assets/drawing-1.png", pngBytes(2))
        laptop.put(".fanotes/pdf-side/Fächer/Physik/Blatt.pdf/after-1.famd", famdWithStrokes("", 1))
        laptop.put("Hausaufgaben.md", "# Hausaufgaben\n\n- [ ] Mathe S. 12 📅 2026-12-03\n")
        laptop.put("Kalender.md", "# Kalender\n\n- 2026-12-04 Prüfung Physik\n")
        laptop.put("Tags.md", "# Mit Tags\n\n<!-- fanotes-tags: schule, mathe -->\n")
        laptop.put("Gross/gross.bin", ByteArray(6 * 1024 * 1024) { (it % 253).toByte() })
        laptop.sync()

        val desktopFiles = laptop.files()
        for (client in listOf(tablet, phone)) {
            client.sync()
            for (path in desktopFiles) {
                assertContentEquals(laptop.bytes(path), client.bytes(path), "${client.name} has $path byte for byte")
            }
            assertEquals(3, strokesOn(client, "Fächer/Mathe/Skizze.famd"))
            assertEquals(4, strokesOn(client, "Fächer/Mathe/Desktop-Tinte.famd"), "the desktop's ink opens on Android")
            assertEquals(5, strokesOn(client, "Fächer/Mathe/Desktop-Tinte-v2.famd"), "v2 ink from the desktop opens on Android")
            assertEquals(2, strokesOn(client, "Fächer/Physik/Blatt.famd"), "PDF annotations arrive")
        }

        // ── Tablet → desktop and Kanti+ ──
        tablet.put("Tablet/Notiz ü.md", "# Vom Tablet\n")
        tablet.put("Tablet/Tinte.famd", famdWithStrokes("# Tablet-Tinte\n", 6))
        tablet.put("Fächer/Physik/Blatt.famd", famdWithStrokes("", 3))
        tablet.put("Tablet/Foto.jpg", pngBytes(3))
        tablet.sync()
        laptop.sync()
        phone.sync()
        assertEquals("# Vom Tablet\n", laptop.text("Tablet/Notiz ü.md"))
        assertEquals("# Vom Tablet\n", phone.text("Tablet/Notiz ü.md"))
        assertEquals(6L, d().call("famdInfo", "device" to laptop.name, "path" to "Tablet/Tinte.famd").double("strokes")?.toLong(), "the tablet's ink opens on the desktop")
        assertEquals(3L, d().call("famdInfo", "device" to laptop.name, "path" to "Fächer/Physik/Blatt.famd").double("strokes")?.toLong(), "PDF annotations made on the tablet reach the desktop")
        assertEquals(3, strokesOn(phone, "Fächer/Physik/Blatt.famd"))
        assertContentEquals(pngBytes(3), laptop.bytes("Tablet/Foto.jpg"))

        // ── Kanti+ → desktop and tablet ──
        phone.put("Hausaufgaben.md", "# Hausaufgaben\n\n- [ ] Mathe S. 12 📅 2026-12-03\n- [ ] Deutsch Aufsatz 📅 2026-12-05\n")
        phone.put("Kanti/Notiz.md", "# Vom Handy\n")
        phone.sync()
        laptop.sync()
        tablet.sync()
        assertEquals(phone.text("Hausaufgaben.md"), laptop.text("Hausaufgaben.md"))
        assertEquals(phone.text("Hausaufgaben.md"), tablet.text("Hausaufgaben.md"))
        assertEquals("# Vom Handy\n", laptop.text("Kanti/Notiz.md"))
        assertEquals("# Vom Handy\n", tablet.text("Kanti/Notiz.md"))

        // ── Edits go every way ──
        laptop.put("Fächer/Mathe/Grüße 🎉 äöü.md", "# Grüße 🎉\n\nÄpfel, Öl, Übung – ß\n\nZweite Fassung vom Desktop.\n")
        laptop.sync()
        tablet.sync()
        phone.sync()
        assertEquals(laptop.text("Fächer/Mathe/Grüße 🎉 äöü.md"), tablet.text("Fächer/Mathe/Grüße 🎉 äöü.md"))
        assertEquals(laptop.text("Fächer/Mathe/Grüße 🎉 äöü.md"), phone.text("Fächer/Mathe/Grüße 🎉 äöü.md"))

        // Nothing was copied as a conflict along the way, and every client holds the same files.
        assertEquals(laptop.files(), tablet.files(), "desktop and tablet hold the same files")
        assertEquals(laptop.files(), phone.files(), "desktop and Kanti+ hold the same files")
        assertTrue(laptop.files().none { "Konflikt" in it }, laptop.files().joinToString())
    }

    @Test
    fun renamesMovesFoldersAndDeletesTravelEveryWay() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        val tablet = tablet()
        val phone = kantiPlus()
        tablet.login(username, password)
        phone.login(username, password)
        laptop.put("A/Erste.md", "# Erste\n")
        laptop.put("A/Erste.famd", famdWithStrokes("", 2))
        laptop.put("A/Zweite.md", "# Zweite\n")
        laptop.put("B/Dritte.md", "# Dritte\n")
        laptop.sync()
        tablet.sync()
        phone.sync()

        // Desktop renames a note (with its ink companion) and moves a folder.
        laptop.rename("A/Erste.md", "A/Umbenannt.md")
        laptop.rename("A/Erste.famd", "A/Umbenannt.famd")
        laptop.rename("B", "C/B")
        laptop.sync()
        tablet.sync()
        phone.sync()
        for (client in listOf(tablet, phone)) {
            assertNull(client.text("A/Erste.md"), "${client.name}: the old name is gone")
            assertEquals("# Erste\n", client.text("A/Umbenannt.md"))
            assertEquals(2, strokesOn(client, "A/Umbenannt.famd"), "${client.name}: the ink moved with the note")
            assertEquals("# Dritte\n", client.text("C/B/Dritte.md"))
            assertNull(client.text("B/Dritte.md"))
        }

        // The tablet moves a note into another folder; Kanti+ renames one.
        tablet.rename("A/Zweite.md", "C/Zweite.md")
        tablet.sync()
        phone.rename("A/Umbenannt.md", "A/Von Kanti.md")
        phone.rename("A/Umbenannt.famd", "A/Von Kanti.famd")
        phone.sync()
        laptop.sync()
        tablet.sync()
        for (client in listOf(laptop.files(), tablet.files(), phone.files())) {
            assertTrue("C/Zweite.md" in client && "A/Zweite.md" !in client, client.joinToString())
            assertTrue("A/Von Kanti.md" in client && "A/Von Kanti.famd" in client && "A/Umbenannt.md" !in client, client.joinToString())
        }

        // Deletes: a note on the desktop, a folder on Kanti+.
        laptop.remove("C/Zweite.md")
        laptop.sync()
        phone.remove("C/B")
        phone.sync()
        laptop.sync()
        tablet.sync()
        phone.sync()
        for (files in listOf(laptop.files(), tablet.files(), phone.files())) {
            assertTrue("C/Zweite.md" !in files && "C/B/Dritte.md" !in files, files.joinToString())
            assertTrue("A/Von Kanti.md" in files, files.joinToString())
        }
        assertEquals(laptop.files(), tablet.files())
        assertEquals(laptop.files(), phone.files())

        // Restored on the desktop (from its trash): it comes back everywhere.
        laptop.put("C/Zweite.md", "# Zweite\n")
        laptop.sync()
        tablet.sync()
        phone.sync()
        assertEquals("# Zweite\n", tablet.text("C/Zweite.md"))
        assertEquals("# Zweite\n", phone.text("C/Zweite.md"))
    }

    @Test
    fun offlineEditsOnTwoClientsKeepBothVersionsAndNeverLoseTheNewer() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        val tablet = tablet()
        val phone = kantiPlus()
        tablet.login(username, password)
        phone.login(username, password)
        laptop.put("Gemeinsam.md", "# Gemeinsam\n\nAnfang\n")
        laptop.put("Tinte.famd", famdWithStrokes("# Tinte\n", 2))
        laptop.sync()
        tablet.sync()
        phone.sync()

        // Both edit the same note while offline, then come back.
        laptop.put("Gemeinsam.md", "# Gemeinsam\n\nAnfang\n\nDesktop offline geschrieben.\n")
        tablet.put("Gemeinsam.md", "# Gemeinsam\n\nAnfang\n\nTablet offline geschrieben.\n")
        laptop.put("Tinte.famd", famdWithStrokes("# Tinte\n", 3))
        tablet.put("Tinte.famd", famdWithStrokes("# Tinte\n", 5))
        tablet.sync()
        laptop.sync()
        tablet.sync()
        phone.sync()
        laptop.sync()

        for ((name, files, read) in listOf(
            Triple("desktop", laptop.files(), laptop::text),
            Triple("tablet", tablet.files(), tablet::text),
            Triple("kanti", phone.files(), phone::text),
        )) {
            val texts = files.filter { it.startsWith("Gemeinsam") && it.endsWith(".md") }.mapNotNull { read(it) }
            assertTrue(texts.any { "Desktop offline" in it }, "$name keeps the desktop's text: $files")
            assertTrue(texts.any { "Tablet offline" in it }, "$name keeps the tablet's text: $files")
        }
        // Ink: both versions survive (merged or as a copy), none is lost.
        val inkFiles = phone.files().filter { it.startsWith("Tinte") && it.endsWith(".famd") }
        val counts = inkFiles.map { strokesOn(phone, it) }
        assertTrue(counts.any { it >= 5 } && (counts.any { it == 3 } || counts.any { it >= 6 }), "ink of both devices is kept: $inkFiles $counts")
        assertEquals(laptop.files(), tablet.files())
        assertEquals(laptop.files(), phone.files())

        // An empty save (a crashed editor, a truncated file) never replaces the note elsewhere.
        tablet.put("Gemeinsam.md", "")
        tablet.sync()
        laptop.sync()
        phone.sync()
        assertTrue(laptop.text("Gemeinsam.md").orEmpty().isNotBlank(), "the desktop keeps the note")
        assertTrue(phone.text("Gemeinsam.md").orEmpty().isNotBlank(), "Kanti+ keeps the note")
    }

    @Test
    fun anAccountMadeOnTheTabletSignsInOnTheDesktopAndKantiPlus() {
        val tablet = tablet()
        val email = "${unique("tablet")}@example.com"
        tablet.put("Vom Tablet.md", "# Vom Tablet\n")
        tablet.register(email, password)
        tablet.sync()
        val laptop = desktop("Laptop")
        laptop.login(email.uppercase(), password)
        assertEquals(true, laptop.state().bool("vaultSync"), "signing in on the desktop syncs the account's notes")
        laptop.sync()
        assertEquals("# Vom Tablet\n", laptop.text("Vom Tablet.md"))
        laptop.put("Vom Desktop.md", "# Vom Desktop\n")
        laptop.sync()
        val phone = kantiPlus()
        phone.login(email, password)
        phone.sync()
        tablet.sync()
        assertEquals("# Vom Desktop\n", tablet.text("Vom Desktop.md"))
        assertEquals(listOf("Vom Desktop.md", "Vom Tablet.md"), phone.files())
    }

    @Test
    fun twoDesktopsAndTwoAndroidDevicesOnOneAccount() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        val pc = desktop("Windows-PC", platform = "win32")
        pc.login(username, password)
        val tabletA = tablet("TabletA")
        val tabletB = tablet("TabletB")
        tabletA.login(username, password)
        tabletB.login(username, password)
        laptop.put("Linux.md", "# Linux\n")
        laptop.sync()
        pc.sync()
        assertEquals("# Linux\n", pc.text("Linux.md"), "the second desktop pulls after sign-in without any switch")
        pc.put("Windows.md", "# Windows\r\n")
        pc.sync()
        tabletA.sync()
        tabletA.put("TabletA.md", "# A\n")
        tabletA.sync()
        tabletB.sync()
        tabletB.put("TabletB.md", "# B\n")
        tabletB.sync()
        laptop.sync()
        pc.sync()
        tabletA.sync()
        val expected = listOf("Linux.md", "TabletA.md", "TabletB.md", "Windows.md")
        for (files in listOf(laptop.files(), pc.files(), tabletA.files(), tabletB.files())) assertEquals(expected, files)
        assertEquals("# Windows\r\n", tabletB.text("Windows.md"))
    }

    @Test
    fun namesWindowsCannotHoldStayOnAndroidAndLinuxAndAreReportedOnWindows() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        val pc = desktop("Windows-PC", platform = "win32")
        pc.login(username, password)
        val tablet = tablet()
        tablet.login(username, password)
        tablet.put("Mathe: Kapitel 1?.md", "# Doppelpunkt\n")
        tablet.put("Bio/Zelle <Kern>.md", "# Spitze Klammern\n")
        tablet.sync()
        laptop.sync()
        val state = pc.sync()
        assertEquals("# Doppelpunkt\n", laptop.text("Mathe: Kapitel 1?.md"), "Linux takes every name Android takes")
        assertNull(pc.text("Mathe: Kapitel 1?.md"))
        val failed = state.array("failed")?.items.orEmpty().mapNotNull { (it as? JsonValue.Obj)?.string("path") }
        assertTrue(failed.any { it.startsWith("Mathe") } && failed.any { it.startsWith("Bio/") }, "Windows lists the notes it cannot hold: $failed")
        // The Windows desktop must never delete them on the server.
        tablet.sync()
        assertEquals("# Doppelpunkt\n", tablet.text("Mathe: Kapitel 1?.md"))
        assertEquals("# Spitze Klammern\n", tablet.text("Bio/Zelle <Kern>.md"))
    }

    @Test
    fun decomposedUmlautsFromOneClientAreTheSameNoteOnTheOther() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        val tablet = tablet()
        tablet.login(username, password)
        // A name in NFD (copied from a Mac or a zip) on the desktop.
        val decomposed = "Grüsse.md"
        laptop.put(decomposed, "# NFD\n")
        laptop.sync()
        tablet.sync()
        val arrived = tablet.files().single { it.startsWith("Gru") }
        assertEquals("# NFD\n", tablet.text(arrived))
        tablet.put(arrived, "# NFD\n\nvom Tablet\n")
        tablet.sync()
        laptop.sync()
        assertEquals(listOf(decomposed), laptop.files(), "no second copy under the other form")
        assertEquals("# NFD\n\nvom Tablet\n", laptop.text(decomposed))
    }

    @Test
    fun signingInToAnotherAccountOnAndroidHoldsTheNotesOfTheFirst() {
        val first = desktop("Laptop")
        val firstUser = desktopAccount(first)
        first.put("Erstes Konto.md", "# Erstes\n")
        first.sync()
        val second = desktop("Laptop2")
        val secondUser = desktopAccount(second)
        second.put("Zweites Konto.md", "# Zweites\n")
        second.sync()

        val tablet = tablet()
        tablet.login(firstUser, password)
        tablet.sync()
        assertNotNull(tablet.text("Erstes Konto.md"))
        tablet.logout()
        tablet.login(secondUser, password)
        tablet.sync()
        second.sync()
        assertNull(second.text("Erstes Konto.md"), "the first account's note never reaches the second account")
        assertNull(tablet.text("Zweites Konto.md"), "nothing of the second account is mixed into the first account's notes")
        assertTrue(tablet.engine.state.value.foreignVault != null, "the tablet says whose notes these are")

        // The user decides the notes belong to this account now.
        runBlockingUnit { tablet.engine.adoptForeignVault() }
        tablet.sync()
        second.sync()
        assertEquals("# Erstes\n", second.text("Erstes Konto.md"))
        assertEquals("# Zweites\n", tablet.text("Zweites Konto.md"))
    }

    /**
     * `.fanote` phase 2: a note the desktop saves as an archive arrives byte for byte on the tablet and on Kanti+, an
     * edit made in a working copy there goes back as one file the desktop reads (with its preview marked stale), and
     * an archive that cannot be read never leaves the device. Needs the desktop driver's `.fanote` ops (desktop sync PR).
     */
    @Test
    fun fanoteNotesTravelBetweenDesktopTabletAndKantiPlus() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        assumeTrue(laptop.setFanote(true), "the desktop driver has no .fanote ops yet (desktop .fanote sync PR)")
        laptop.fanote("Bio/Zelle.fanote", "# Zelle\n\nvom Laptop\n", "Zelle")
        laptop.sync()
        val fromLaptop = assertNotNull(laptop.bytes("Bio/Zelle.fanote"))

        val tablet = tablet()
        tablet.login(username, password)
        tablet.sync()
        assertContentEquals(fromLaptop, tablet.vault.read("Bio/Zelle.fanote"))
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        val workspace = ch.fasrv.fanotes.vault.FanoteWorkspace(
            tablet.vault, temp.resolve(unique("work")).toFile(),
            ch.fasrv.fanotes.vault.FanoteWorkspaceOptions(generator, writable = { true }),
        )
        val store = ch.fasrv.fanotes.vault.NoteStore(tablet.vault, fanote = workspace)
        val note = store.readNote("Bio/Zelle.fanote")
        assertTrue(note.markdown.contains("vom Laptop"))
        store.save(note, note.document, "# Zelle\n\nvom Laptop\nvom Tablet\n", guardDisk = true)
        assertTrue(workspace.pack("Bio/Zelle.fanote") is ch.fasrv.fanotes.vault.FanotePackResult.Written)
        tablet.engine.notifyLocalChange()
        tablet.sync()
        laptop.sync()
        val onLaptop = laptop.fanoteInfo("Bio/Zelle.fanote")
        assertEquals("markdown", onLaptop.string("kind"))
        assertTrue(onLaptop.string("markdown")!!.contains("vom Tablet"))
        assertEquals(true, onLaptop.bool("previewStale"), "the desktop renders a fresh preview")

        val phone = kantiPlus()
        phone.login(username, password)
        phone.sync()
        val fromTablet = assertNotNull(phone.vault.read("Bio/Zelle.fanote"))
        val edited = ch.fasrv.fanotes.vault.replaceFanoteEntries(
            fromTablet, mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to "# Zelle\n\nvom Laptop\nvom Tablet\nvom Handy\n".toByteArray()),
            ch.fasrv.fanotes.fanote.FanoteGenerator("Kanti+", "2026.12.3", "android"), "2026-12-02T09:00:00.000Z",
        )!!
        phone.put("Bio/Zelle.fanote", edited)
        phone.sync()
        laptop.sync()
        assertTrue(laptop.fanoteInfo("Bio/Zelle.fanote").string("markdown")!!.contains("vom Handy"))
        tablet.sync()
        assertContentEquals(edited, tablet.vault.read("Bio/Zelle.fanote"))

        // A damaged archive (cut off by a full disk) stays where it is.
        tablet.put("Kaputt.fanote", fromLaptop.copyOf(fromLaptop.size / 2))
        tablet.sync()
        laptop.sync()
        assertNull(laptop.bytes("Kaputt.fanote"))
    }

    /** The account statistics of an Android client, as AppGraph (tablet) and CompanionGraph (Kanti+) build them. */
    private class AndroidStats(val device: AndroidDevice, kind: String) {
        val recorder = ch.fasrv.fanotes.desk.AccountStatsRecorder(device.vault, ch.fasrv.fanotes.desk.AccountStatsRecorder.newDeviceId(), kind)
        private val syncAtStart = device.engine.state.value.lastSyncAt

        fun record(path: String, dwellMs: Long) {
            if (ch.fasrv.fanotes.desk.AccountStatsRecorder.mayCreate(device.engine.state.value, syncAtStart)) recorder.canCreate = true
            recorder.record(ch.fasrv.fanotes.desk.AccountActivity(path, dwellMs = dwellMs, opened = true))
            assertTrue(recorder.flush(), "the stats file of ${device.name} is written")
        }

        fun totals(thisDevice: Boolean = false) = recorder.totals(thisDevice)
    }

    private fun desktopStats(laptop: Desktop, path: String, dwellMs: Long) = d().call("statsRecord", "device" to laptop.name, "path" to path, "dwellMs" to dwellMs, "opened" to true)
    private fun desktopTotals(laptop: Desktop, scope: String = "all") = d().call("statsTotals", "device" to laptop.name, "scope" to scope)
    private fun dwellOf(totals: JsonValue.Obj) = (totals["dwellMs"] as JsonValue.Num).value.toLong()
    private fun devicesOf(totals: JsonValue.Obj) = (totals["devices"] as JsonValue.Num).value.toInt()

    @Test
    fun studyTimeOnTheDesktopTheTabletAndKantiPlusAddsUpOnEveryClient() {
        val laptop = desktop("Laptop")
        val username = desktopAccount(laptop)
        laptop.put("Mathe/Algebra.md", "# Algebra\n")
        laptop.sync()
        val tablet = tablet()
        val phone = kantiPlus()
        // As AppGraph and CompanionGraph: the recorder exists from the start of the app.
        val tabletStats = AndroidStats(tablet, "tablet")
        val phoneStats = AndroidStats(phone, "phone")
        tablet.login(username, password)
        phone.login(username, password)
        tablet.sync()
        phone.sync()

        desktopStats(laptop, "Mathe/Algebra.md", 600_000)
        laptop.sync()
        tabletStats.record("Mathe/Algebra.md", 120_000)
        tablet.sync()
        phoneStats.record("Mathe/Algebra.md", 300_000)
        phone.sync()
        tablet.sync()
        laptop.sync()

        val sum = 600_000L + 120_000L + 300_000L
        assertEquals(sum, dwellOf(desktopTotals(laptop)), "the desktop shows the sum")
        assertEquals(3, devicesOf(desktopTotals(laptop)))
        assertEquals(600_000L, dwellOf(desktopTotals(laptop, "device")), "Dieses Gerät: the desktop's own time")
        assertEquals(sum, tabletStats.totals().dwellMs, "the tablet shows the sum")
        assertEquals(sum, phoneStats.totals().dwellMs, "Kanti+ shows the sum")
        assertEquals(300_000L, phoneStats.totals(thisDevice = true).dwellMs)

        // More time later: every device only ever changes its own file, so the next round brings no conflict.
        desktopStats(laptop, "Mathe/Algebra.md", 60_000)
        laptop.sync()
        phoneStats.record("Mathe/Algebra.md", 30_000)
        phone.sync()
        laptop.sync()
        assertEquals(sum + 90_000L, dwellOf(desktopTotals(laptop)))
        assertEquals(sum + 90_000L, phoneStats.totals().dwellMs)
        assertTrue(phone.engine.state.value.conflicts.isEmpty(), "no conflict copies: ${phone.engine.state.value.conflicts}")
        val statsFiles = laptop.files().filter { it.startsWith(".fanotes/stats/") }
        assertEquals(3, statsFiles.size, "one file per device: $statsFiles")
    }

    @Test
    fun theStatisticsOfNotesHeldForAnotherAccountAreNotUploadedToIt() {
        val first = desktop("Laptop")
        val firstUser = desktopAccount(first)
        first.put("Erstes Konto.md", "# Erstes\n")
        first.sync()
        val second = desktop("Laptop2")
        val secondUser = desktopAccount(second)
        desktopStats(second, "Zweites.md", 60_000)
        second.sync()

        val tablet = tablet()
        val stats = AndroidStats(tablet, "tablet")
        tablet.login(firstUser, password)
        tablet.sync()
        stats.record("Erstes Konto.md", 240_000)
        tablet.sync()
        first.sync()
        assertEquals(240_000L, dwellOf(desktopTotals(first)), "the first account has the tablet's time")

        tablet.logout()
        tablet.login(secondUser, password)
        tablet.sync()
        assertTrue(tablet.engine.state.value.foreignVault != null)
        // Time counted while the notes are on hold stays in the file on the tablet; nothing goes to the second account.
        stats.record("Erstes Konto.md", 60_000)
        tablet.sync()
        second.sync()
        assertTrue(second.files().none { it == ch.fasrv.fanotes.desk.accountStatsPath(stats.recorder.device) }, "the tablet's stats file stays out of the second account")
        assertEquals(60_000L, dwellOf(desktopTotals(second)), "the second account counts only its own time")
        assertEquals(300_000L, stats.totals(thisDevice = true).dwellMs, "the tablet keeps its history")
    }

    private fun runBlockingUnit(block: suspend () -> Unit) = kotlinx.coroutines.runBlocking { block() }
}
