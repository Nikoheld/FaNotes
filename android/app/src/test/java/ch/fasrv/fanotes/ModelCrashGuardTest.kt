package ch.fasrv.fanotes

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.os.Build
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.ModelCrashGuard.End
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowActivityManager.ApplicationExitInfoBuilder
import org.robolectric.util.ReflectionHelpers

/** A crash in the native code of the reading model ends the app at most twice; no other end of the app counts. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ModelCrashGuardTest {
    private val directory: File = Files.createTempDirectory("ink-model").toFile()
    private val mark = File(directory, "running")
    private val ends = HashMap<Int, End>()
    private val crashes = ArrayList<Pair<Int, Boolean>>()
    private var pid = 100
    private var boot: Int? = 7

    @After fun clean() { directory.deleteRecursively() }

    /** A new process of the app, on the screen. */
    private fun start(key: String = "1.0 model", shown: Boolean = true): ModelCrashGuard {
        pid += 1
        val own = pid
        return ModelCrashGuard(directory, { key }, object : ModelCrashGuard.ProcessEnds {
            override val pid = own
            override val boot = this@ModelCrashGuardTest.boot
            override fun endOf(pid: Int, since: Long) = ends[pid]
        }) { count, off -> crashes += count to off }.also { it.shown(shown) }
    }

    /** The app starts, the model works, and the process ends like this. True when the model was allowed to start by itself. */
    private fun dies(end: End?, key: String = "1.0 model", asked: Boolean = false): Boolean {
        val guard = start(key)
        guard.look()
        val allowed = !guard.stopped.value
        if (allowed || asked) guard.working()
        end?.let { ends[pid] = it }
        return allowed
    }

    private fun stopped(key: String = "1.0 model") = start(key).run { look(); stopped.value }

    @Test
    fun afterTwoCrashesTheModelNoLongerStartsByItself() {
        assertEquals(listOf(true, true, false, false, false), List(5) { dies(End.NATIVE_CRASH) })
        assertEquals("said once per crash", listOf(1 to false, 2 to true), crashes)
    }

    @Test
    fun theMarkStandsOnlyWhileTheModelWorks() {
        val guard = start()
        assertFalse(mark.exists())
        guard.working()
        guard.working()
        assertTrue(mark.exists())
        guard.rested()
        assertFalse(mark.exists())
        ends[pid] = End.NATIVE_CRASH
        assertFalse(stopped())
        assertEquals("a native crash of something else", emptyList<Any>(), crashes)
    }

    @Test
    fun otherEndsOfTheAppNeverCount() {
        assertTrue(List(20) { dies(End.OTHER) }.all { it })
        assertFalse(stopped())
        assertEquals(emptyList<Any>(), crashes)
    }

    @Test
    fun crashesWithGoodReadingsBetweenThemCountTogether() {
        dies(End.NATIVE_CRASH)
        repeat(3) { start().run { working(); rested() } }
        dies(End.NATIVE_CRASH)
        assertTrue(stopped())
    }

    // Android 10, or an end the system has no entry for.

    @Test
    fun withoutWordFromTheSystemADeathOnTheScreenCounts() {
        assertEquals(listOf(true, true, false), List(3) { dies(null) })
    }

    @Test
    fun withoutWordFromTheSystemADeathInTheBackgroundDoesNot() {
        repeat(5) {
            val guard = start()
            guard.working()
            // Home, or the list of apps: the system may end it now, the user may swipe it away.
            guard.shown(false)
        }
        repeat(5) { start(shown = false).working() }
        assertFalse(stopped())
        val back = start()
        back.working()
        back.shown(false)
        back.shown(true)
        assertFalse(stopped())
        assertEquals("on the screen again", listOf(1 to false), crashes)
    }

    @Test
    fun withoutWordFromTheSystemARestartOfTheDeviceDoesNot() {
        repeat(5) { dies(null); boot = boot!! + 1 }
        assertFalse(stopped())
        boot = null
        repeat(5) { dies(null) }
        assertFalse("unknown which start it was", stopped())
    }

    @Test
    fun anUpdateDuringAReadingDoesNotCountAndTheNewVersionTriesAgain() {
        dies(null)
        dies(null, key = "1.0 model")
        assertTrue(stopped())
        assertFalse(stopped("1.1 model"))
        assertEquals(listOf(true, true, false), List(3) { dies(End.NATIVE_CRASH, key = "1.1 model") })
        assertFalse(stopped("1.1 other-model"))
    }

    @Test
    fun theMarkOfAnOlderVersionDoesNotCountForTheNewOne() {
        repeat(3) { dies(End.NATIVE_CRASH, key = "1.0 model"); assertFalse(stopped("1.1 model")) }
        assertEquals(emptyList<Any>(), crashes)
    }

    @Test
    fun whatTheUserAsksForMayCrashAndTheAppStillStarts() {
        repeat(2) { dies(End.NATIVE_CRASH) }
        assertFalse(dies(End.NATIVE_CRASH, asked = true))
        assertFalse(dies(End.NATIVE_CRASH, asked = true))
        assertTrue(stopped())
    }

    @Test
    fun anotherTryEndsWithTheNextCrash() = runBlocking {
        repeat(2) { dies(End.NATIVE_CRASH) }
        val guard = start()
        val waiting = async { guard.awaitAllowed() }
        while (!guard.stopped.value) yield()
        assertFalse(waiting.isCompleted)
        guard.tryAgain()
        withTimeout(5_000) { waiting.await() }
        assertFalse("also at the next start", stopped())
        assertEquals(listOf(true, false), List(2) { dies(End.NATIVE_CRASH) })
    }

    @Test
    fun anotherTryDoesNotForgiveACrashBeforeTheLimit() {
        dies(End.NATIVE_CRASH)
        start().tryAgain()
        dies(End.NATIVE_CRASH)
        assertTrue(stopped())
    }

    /** The app ended again before the mark was deleted. */
    @Test
    fun oneMarkCountsOnce() {
        dies(End.NATIVE_CRASH)
        val left = mark.readText()
        assertFalse(stopped())
        mark.writeText(left)
        assertFalse(stopped())
        assertEquals(1, crashes.size)
    }

    @Test
    fun damagedFilesAndAFullDiskNeverStopAnything() {
        directory.mkdirs()
        mark.writeText("\u0000\u0000")
        File(directory, "crashes").writeText("1.0 model\nmany")
        assertFalse(stopped())
        val nowhere = File(directory, "file").apply { writeText("no folder") }
        val guard = ModelCrashGuard(nowhere, { "k" }, object : ModelCrashGuard.ProcessEnds {
            override val pid = 1
            override val boot = 1
            override fun endOf(pid: Int, since: Long): End? = null
        })
        guard.working()
        guard.rested()
        assertFalse(guard.stopped.value)
    }

    @Test
    fun theSystemsOwnWordForTheEnd() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val shadow = shadowOf(app.getSystemService(ActivityManager::class.java))
        fun end(pid: Int, reason: Int, status: Int = 0, at: Long = 6_000): End? {
            shadow.addApplicationExitInfo(ApplicationExitInfoBuilder.newBuilder().setPid(pid).setProcessName(app.packageName).setReason(reason).setStatus(status).setTimestamp(at).build())
            return SystemProcessEnds(app).endOf(pid, 5_000)
        }
        assertEquals(End.NATIVE_CRASH, end(1, ApplicationExitInfo.REASON_CRASH_NATIVE))
        assertEquals("SIGSEGV", End.NATIVE_CRASH, end(2, ApplicationExitInfo.REASON_SIGNALED, 11))
        assertEquals("SIGKILL", End.OTHER, end(3, ApplicationExitInfo.REASON_SIGNALED, 9))
        val others = listOf(
            ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_ANR, ApplicationExitInfo.REASON_LOW_MEMORY, ApplicationExitInfo.REASON_USER_REQUESTED,
            ApplicationExitInfo.REASON_USER_STOPPED, ApplicationExitInfo.REASON_EXIT_SELF, ApplicationExitInfo.REASON_OTHER, ApplicationExitInfo.REASON_PACKAGE_UPDATED,
        )
        others.forEachIndexed { at, reason -> assertEquals("reason $reason", End.OTHER, end(10 + at, reason)) }
        assertEquals(null, SystemProcessEnds(app).endOf(99, 5_000))
        // The battery ran empty: no entry for that end, but one of an earlier process with the same number.
        assertEquals("older than the mark", null, end(30, ApplicationExitInfo.REASON_CRASH_NATIVE, at = 4_000))
    }

    /** The tests have Android 15 only, so the number of the version is what changes here. */
    @Test
    fun android10HasNoWordForIt() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        shadowOf(app.getSystemService(ActivityManager::class.java)).addApplicationExitInfo(
            ApplicationExitInfoBuilder.newBuilder().setPid(1).setProcessName(app.packageName).setReason(ApplicationExitInfo.REASON_CRASH_NATIVE).setTimestamp(6_000).build(),
        )
        val version = Build.VERSION.SDK_INT
        try {
            ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", 29)
            assertEquals(null, SystemProcessEnds(app).endOf(1, 5_000))
        } finally {
            ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", version)
        }
        assertEquals(End.NATIVE_CRASH, SystemProcessEnds(app).endOf(1, 5_000))
    }
}
