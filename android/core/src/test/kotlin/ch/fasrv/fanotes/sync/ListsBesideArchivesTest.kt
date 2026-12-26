package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.vault.DirectoryVault
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/** When the next round of the conversion is due: at once for a list that lies beside its archive, else in an hour. */
class ListsBesideArchivesTest {
    private val root = Files.createTempDirectory("lists-beside")
    private val vault = DirectoryVault(root)

    @AfterTest
    fun clean() { root.toFile().deleteRecursively() }

    private fun put(vararg paths: String) = paths.forEach { vault.write(it, "x".toByteArray()) }
    private suspend fun ListsBesideArchives.ends(soon: Boolean = false) = withTimeoutOrNull(500) { pause(soon) } != null

    @Test
    fun aListThatArrivesBesideItsArchiveEndsThePause() = runBlocking {
        for (name in listOf("Hausaufgaben", "Kalender")) {
            val lists = ListsBesideArchives(quietMs = 0) { vault }
            val pause = async { withTimeoutOrNull(5_000) { lists.pause(false) } != null }
            delay(100)
            put("$name.md", "$name.fanote")
            lists.applied(listOf("$name.md"))
            assertEquals(true, pause.await(), name)
            vault.delete("$name.md")
        }
    }

    @Test
    fun anythingElseWaitsForTheHour() = runBlocking {
        val lists = ListsBesideArchives(quietMs = 0) { vault }
        put("Hausaufgaben.fanote", "Zelle.md", "Zelle.fanote")
        lists.applied(listOf("Hausaufgaben.fanote", "Zelle.md"))
        assertEquals(false, lists.ends(), "one file of the list")
        // Not told by the sync: the hourly round finds it.
        put("Hausaufgaben.md")
        assertEquals(false, lists.ends())
    }

    /** Both files can stay for good. The whole vault is not looked through every few minutes for them. */
    @Test
    fun afterThreeTriesTheHourIsEnough() = runBlocking {
        val lists = ListsBesideArchives(quietMs = 0, soonMs = 20) { vault }
        put("Kalender.md", "Kalender.fanote")
        assertEquals(listOf(true, true, true, false), List(4) { lists.ends() })
        lists.applied(listOf("Kalender.fanote"))
        assertEquals(true, lists.ends(), "a new version is a new reason")
    }
}
