package ch.fasrv.fanotes

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import java.io.FileNotFoundException
import java.util.zip.ZipInputStream
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowBinder

/** A window of the app's own kind without the app in it: [AuditBar] only needs its content. */
class PlainActivity : android.app.Activity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(android.widget.FrameLayout(this))
    }
}

/** An app that finds a file of an earlier start: its own clearing at the start is over when that file is gone. */
class LeftOverApplication : TestFaNotesApplication() {
    val found get() = File(cacheDir, "${AuditProvider.READ_FOLDER}/read000.tmp")

    override fun onCreate() {
        found.apply { parentFile!!.mkdirs(); writeText("old") }
        super.onCreate()
    }
}

/** Who may read the report over adb: only the shell, only after the owner's yes, only while the bar is on the screen. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class AuditAccessTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val access get() = graph.auditAccess
    private val provider = AuditProvider()
    private val status = Uri.parse("content://ch.fasrv.fanotes.audit/status")
    private val bundle = Uri.parse("content://ch.fasrv.fanotes.audit/bundle")

    @Before
    fun attach() {
        provider.attachInfo(app, android.content.pm.ProviderInfo().apply { authority = "ch.fasrv.fanotes.audit"; exported = true; applicationInfo = app.applicationInfo })
        ShadowBinder.setCallingUid(AuditProvider.SHELL_UID)
    }

    @After
    fun reset() { ShadowBinder.reset() }

    private fun read(uri: Uri): ByteArray = ParcelFileDescriptor.AutoCloseInputStream(provider.openFile(uri, "r")).use { it.readBytes() }
    private fun refused(uri: Uri): String = assertThrows(FileNotFoundException::class.java) { provider.openFile(uri, "r") }.message.orEmpty()
    private fun log() = access.log.entries(access.session.value != null).map { "${it.kind}:${it.reason ?: it.count}" }
    /** The line of an end follows a moment later. */
    private fun logged(expected: List<String>) {
        val until = System.currentTimeMillis() + 5_000
        while (log() != expected && System.currentTimeMillis() < until) Thread.sleep(10)
        assertEquals(expected, log())
    }
    private fun leftOver() = File(app.cacheDir, AuditProvider.READ_FOLDER).list().orEmpty().toList()

    @Test
    fun itIsOffUntilTheOwnerSwitchesItOnAndSaysNothingElse() {
        graph.auditWindows = 1
        assertEquals("""{"format":"fanotes-audit","state":"off"}""", read(status).decodeToString().trim())
        assertEquals("off", refused(bundle))
        for (method in listOf("on", "begin", "status", "ON")) assertEquals("off", provider.call(method, "60", android.os.Bundle().apply { putInt("minutes", 60) }).getString("state"))
        assertEquals("off", refused(bundle))
        access.begin(15)
        val text = read(status).decodeToString()
        assertTrue(text, text.contains("\"state\":\"on\"") && text.contains("\"until\":"))
        val names = ZipInputStream(read(bundle).inputStream()).use { zip -> generateSequence { zip.nextEntry }.map { it.name }.toList() }
        assertTrue(names.toString(), "bundle.json" in names)
        assertEquals("off", provider.call("off", null, null).getString("state"))
        assertEquals("off", refused(bundle))
        logged(listOf("end:off", "read:1", "start:1"))
        assertEquals("nothing of a reading stays", emptyList<String>(), leftOver())
    }

    /** The start clears up in the background, so it can come while a file is being made. */
    @Test
    @Config(application = LeftOverApplication::class)
    fun theClearingAtTheStartLeavesAReadingAlone() {
        // The app clears up itself at its start. Two clearings of one file at a time never happen in the app, only here.
        val found = (app as LeftOverApplication).found
        val until = System.currentTimeMillis() + 10_000
        while (found.exists() && System.currentTimeMillis() < until) Thread.sleep(5)
        assertFalse("the start clears what an earlier one left", found.exists())
        val left = File(app.cacheDir, "${AuditProvider.READ_FOLDER}/read123.tmp").apply { parentFile!!.mkdirs(); writeText("old") }
        val given = provider.handOver(app) { file ->
            AuditProvider.clearEarlier(app.cacheDir)
            assertFalse("what an earlier start left is gone", left.exists())
            assertTrue("the file being made stays", file.exists())
            file.writeText("text")
        }
        assertEquals("text", ParcelFileDescriptor.AutoCloseInputStream(given).use { it.readBytes() }.decodeToString())
        assertEquals(emptyList<String>(), leftOver())
    }

    @Test
    fun everyOtherAppIsRefusedAlsoOneThatHoldsTheRight() {
        graph.auditWindows = 1
        access.begin(15)
        shadowOf(app).grantPermissions(Manifest.permission.DUMP)
        for (uid in listOf(10_123, android.os.Process.myUid().takeIf { it > 2000 } ?: 10_001, 1000, 9999, 102_000)) {
            ShadowBinder.setCallingUid(uid)
            assertThrows(SecurityException::class.java) { provider.openFile(status, "r") }
            assertThrows(SecurityException::class.java) { provider.openFile(bundle, "r") }
            assertThrows(SecurityException::class.java) { provider.call("off", null, null) }
        }
        assertNull(provider.query(status, null, null, null, null))
        assertNull(provider.getType(bundle))
        assertEquals(AuditAccess.State.ON, access.state())
        val info = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PROVIDERS).providers!!.single { it.name == AuditProvider::class.java.name }
        assertEquals(Manifest.permission.DUMP, info.readPermission)
        assertEquals(Manifest.permission.DUMP, info.writePermission)
        assertFalse(info.grantUriPermissions)
    }

    @Test
    fun onlyTheTwoPlacesAreAnsweredAndOnlyForReading() {
        graph.auditWindows = 1
        access.begin(15)
        File(graph.defaultRoot, "Note.md").writeText("text")
        for (path in listOf("", "/", "/bundle/", "/bundle/../status", "/../../files/vault/Note.md", "/%2e%2e/files/vault/Note.md", "//bundle", "/Bundle")) {
            assertThrows(path, FileNotFoundException::class.java) { provider.openFile(Uri.parse("content://ch.fasrv.fanotes.audit$path"), "r") }
        }
        for (mode in listOf("w", "rw", "rwt", "wa")) assertThrows(mode, FileNotFoundException::class.java) { provider.openFile(bundle, mode) }
    }

    @Test
    fun withoutTheBarOnTheScreenThereIsNoAnswer() {
        access.begin(15)
        graph.auditWindows = 0
        assertEquals("hidden", refused(bundle))
        assertTrue(read(status).decodeToString().contains("\"state\":\"hidden\""))
        graph.auditWindows = 1
        assertTrue(read(bundle).isNotEmpty())
    }

    @Test
    fun itEndsWithItsTimeOnAClockNobodyCanChange() {
        var wall = 1_000_000L
        var running = 5_000L
        val own = AuditAccess(File(app.cacheDir, "a/access.jsonl"), { "v" }, { true }, { wall }, { running })
        own.begin(15)
        wall -= 86_400_000
        running += 15 * 60_000L - 1
        assertEquals(AuditAccess.State.ON, own.state())
        running += 1
        assertEquals(AuditAccess.State.OFF, own.state())
        assertFalse(own.reading { 1 })
        assertEquals("expired", own.log.entries(false).first().reason)
        assertThrows(IllegalArgumentException::class.java) { own.begin(100_000) }
    }

    @Test
    fun itEndsWithTheVaultAndIsNeverKept() {
        var vault = "one"
        val file = File(app.cacheDir, "b/access.jsonl")
        val own = AuditAccess(file, { vault }, { true })
        own.begin(60)
        vault = "two"
        assertEquals(AuditAccess.State.OFF, own.state())
        own.begin(60)
        // The next start of the app, after an update for example, knows nothing of it, whatever its file says.
        val next = AuditAccess(file, { vault }, { true })
        assertEquals(AuditAccess.State.OFF, next.state())
        assertEquals("closed", next.log.entries(false).first().reason)
    }

    @Test
    fun whatIsStoppedMeanwhileIsNotHandedOn() {
        graph.auditWindows = 1
        access.begin(15)
        assertFalse(access.reading { access.end("stopped-by-owner"); 1 })
        access.begin(15)
        assertFalse("another one switched on meanwhile did not allow it", access.reading { access.begin(60); 1 })
        assertFalse("one at a time", access.reading { assertFalse(access.reading { 1 }); access.end("off"); 1 })
        assertFalse(log().any { it.startsWith("read") })
    }

    @Test
    fun withoutALineInTheLogThereIsNoAnswerAndNoBeginning() {
        val folder = File(app.cacheDir, "c").apply { mkdirs() }
        val file = File(folder, "access.jsonl")
        val own = AuditAccess(file, { "v" }, { true })
        own.begin(15)
        file.delete()
        file.mkdirs() // cannot be written any more
        assertFalse(own.reading { 1 })
        own.end("off")
        assertThrows(java.io.IOException::class.java) { own.begin(15) }
        assertEquals(AuditAccess.State.OFF, own.state())
    }

    @Test
    fun theLogStaysBounded() {
        val file = File(app.cacheDir, "d/access.jsonl")
        val own = AuditAccess(file, { "v" }, { true })
        repeat(4) { own.begin(15); repeat(AuditAccess.MAX_READINGS + 5) { own.reading { 1 } } }
        assertTrue("${file.readLines().size}", file.readLines().count { it.isNotBlank() } <= AuditAccessLog.MAX)
        assertEquals(AuditAccess.MAX_READINGS, own.log.entries(true).first().count)
    }

    @Test
    fun theBarShowsItAndOneTapEndsIt() {
        shadowOf(app.packageManager).addActivityIfNotPresent(android.content.ComponentName(app, PlainActivity::class.java))
        val controller = Robolectric.buildActivity(PlainActivity::class.java).setup()
        val activity = controller.get()
        val content = activity.findViewById<android.widget.FrameLayout>(android.R.id.content)
        val bar = AuditBar(activity, graph).also { it.shown() }
        val looper = shadowOf(Looper.getMainLooper())
        looper.idle()
        assertNull("no view while it is off", content.findViewWithTag(AuditBar.TAG))
        graph.auditWindows = 1
        access.begin(15)
        looper.idle()
        val row = content.findViewWithTag<android.widget.LinearLayout>(AuditBar.TAG)
        assertNotNull(row)
        assertTrue((row.getChildAt(0) as TextView).text.isNotEmpty())
        assertTrue("the app begins below it", (content.getChildAt(0).layoutParams as android.view.ViewGroup.MarginLayoutParams).topMargin > 0)
        assertTrue(row.getChildAt(1).performClick())
        assertEquals(AuditAccess.State.OFF, access.state())
        looper.idle()
        assertNull(content.findViewWithTag(AuditBar.TAG))
        assertEquals(0, (content.getChildAt(0).layoutParams as android.view.ViewGroup.MarginLayoutParams).topMargin)
        bar.gone()
    }

    /** A dialog is a window of its own over the bar. One that fills the screen shows the bar itself; the others are a card on a scrim. */
    @Test
    fun aDialogThatFillsTheScreenShowsTheBar() {
        val sources = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "src/main/java/ch/fasrv/fanotes") }.first { it.isDirectory }
        // The whole window in one colour, or a size that is the whole window when that is small.
        val filling = Regex("fillMaxSize\\(\\)[^\\n]*(?:background\\(|color = )MaterialTheme|settingsModalSize\\(|aiPanelSize\\(")
        val card = Regex("SCRIM|widthIn\\(max")
        val found = sources.walkTopDown().filter { it.extension == "kt" }.flatMap { file ->
            val text = file.readText()
            Regex("DialogProperties\\([^)]*usePlatformDefaultWidth = false").findAll(text)
                .filter { "AlertDialog(" !in text.substring(maxOf(0, it.range.first - 400), it.range.first) }
                .map { file to text.substring(it.range.first).lineSequence().take(26).joinToString("\n") }.toList()
        }.toList()
        assertTrue("${found.size}", found.size > 10)
        val without = found.filter { (_, body) -> "auditBarOver(" !in body && (filling.containsMatchIn(body) || !card.containsMatchIn(body)) }.map { (file, body) -> file.name + if ("firstRunDraft" in body || "FIRST_RUN" in body) " first run" else "" }
        // Before the first setup nobody has been in the settings, so there is no access yet.
        assertEquals(listOf("DesktopScreens.kt first run"), without)
    }

    /** One place asks the owner; anything else that began an access would be found here. */
    @Test
    fun onlyTheSettingsCardBeginsIt() {
        val sources = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "src/main/java/ch/fasrv/fanotes") }.first { it.isDirectory }
        val callers = sources.walkTopDown().filter { it.extension == "kt" && Regex("(?i)(?:auditAccess|access)\\??\\.begin\\(").containsMatchIn(it.readText()) }.map { it.name }.toList()
        assertEquals(listOf("AuditAccessCard.kt"), callers)
    }
}
