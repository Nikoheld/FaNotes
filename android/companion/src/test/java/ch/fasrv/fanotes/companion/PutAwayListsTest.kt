package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.VaultIo
import java.io.File
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * After a change of school the lists can be put away into a copy, and brought back. With one school nothing is asked and
 * nothing changes. Without a FaNotes account; invented schools and lists.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PutAwayListsTest {
    private lateinit var phone: PutAwayPhone

    @Before fun open() { phone = PutAwayPhone() }
    @After fun close() = phone.close()

    /** A phone connected to school A, with something in every list. */
    private fun atSchoolA(): CompanionGraph = phone.start().also { graph ->
        phone.signInAtSchool(graph, SCHOOL_A)
        graph.writeLists()
    }

    private fun CompanionGraph.putAway(onlySeen: Boolean = true) = phone.await { putListsAway(onlySeen) }
    private fun CompanionGraph.bringBack(path: String) = phone.await { bringBackLists(path) }
    private fun CompanionGraph.disconnectAndRemove() = phone.await { removeConnection(connections.value.bySlot(PRIMARY_SLOT)!!.id, UnlinkHistory.KEEP) }

    private val original get() = PUT_AWAY_LISTS

    @Test fun oneSchoolInEveryOrdinaryWayIsAskedNothingAndKeepsEveryByte() {
        // An update: lists and a connection from before, and nothing of this noted.
        var graph = phone.start { it.writeLists() }
        phone.signInAtSchool(graph, SCHOOL_A)
        fun same(how: String) {
            assertNull(how, graph.question())
            assertEquals(how, original, graph.listTexts())
        }
        same("update")
        phone.signInAtSchool(graph, SCHOOL_A)
        same("signed in again at the same school")
        phone.signInAtSchool(graph, "https://www.aaaa.schulnetz.ch/")
        same("the same school written differently")
        graph.disconnectSchool()
        phone.signInAtSchool(graph, SCHOOL_A)
        same("disconnected and connected")
        graph.disconnectAndRemove()
        phone.signInAtSchool(graph, SCHOOL_A)
        same("removed and added again")
        phone.await { graph.deleteKantiData() }
        phone.signInAtSchool(graph, SCHOOL_A)
        same("data deleted and added again")
        phone.close()
        graph = phone.start()
        same("closed and opened")
    }

    @Test fun theScreensGetTheQuestionAlsoWhenItWasOpenBeforeThem() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        val model = phone.screens(graph)
        assertEquals(SCHOOL_A to SCHOOL_B, model.listsQuestion)
        model.keepLists()
        phone.waitFor("the dialog to close") { model.listsQuestion == null }
        assertEquals(original, graph.listTexts())
    }

    @Test fun aNewPhoneDoesNotKnowTheOldSchoolAndAsksNothing() {
        val graph = phone.start { it.writeLists() }
        phone.signInAtSchool(graph, SCHOOL_B)
        assertNull(graph.question())
        assertEquals(original, graph.listTexts())
    }

    @Test fun nothingIsAskedWhenTheOldSchoolLeftNothing() {
        val graph = phone.start()
        phone.signInAtSchool(graph, SCHOOL_A)
        phone.signInAtSchool(graph, SCHOOL_B)
        graph.writeLists()
        assertNull("what is there now was made at the new school", graph.question())
        assertEquals(original, graph.listTexts())
    }

    @Test fun anotherAddressAsksAndClosingOrKillingTheAppRemovesNothing() {
        var graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        assertEquals(SCHOOL_A to SCHOOL_B, graph.question())
        assertEquals(original, graph.listTexts())
        phone.close()

        graph = phone.start()
        assertEquals("still to be answered", SCHOOL_A to SCHOOL_B, graph.question())
        assertEquals(original, graph.listTexts())
        graph.keepLists()
        assertNull(graph.question())
        assertEquals(original, graph.listTexts())
        phone.signInAtSchool(graph, SCHOOL_B)
        assertNull("kept: they are this school's now", graph.question())
        phone.signInAtSchool(graph, SCHOOL_A)
        assertEquals("and the next change asks again", SCHOOL_B to SCHOOL_A, graph.question())
        assertEquals(original, graph.listTexts())
    }

    @Test fun whatTheOldSchoolIsStillKnownAfterTheConnectionIsGone() {
        val graph = atSchoolA()
        graph.disconnectAndRemove()
        phone.signInAtSchool(graph, SCHOOL_B)
        assertEquals(SCHOOL_A to SCHOOL_B, graph.question())
        graph.keepLists()
        phone.await { graph.deleteKantiData() }
        phone.signInAtSchool(graph, SCHOOL_A)
        assertEquals("also after the data was deleted", SCHOOL_B to SCHOOL_A, graph.question())
        assertEquals(original, graph.listTexts())
    }

    @Test fun putAwayAndBroughtBackIsEverythingExactlyOnce() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        assertTrue(graph.putAway())
        assertEquals(emptySet<String>(), graph.entries())
        assertEquals("colours stay", original[CompanionGraph.COLORS_PATH], graph.listTexts()[CompanionGraph.COLORS_PATH])
        assertNull(graph.question())
        val copy = graph.putAwayLists().single()
        assertEquals(SCHOOL_A, copy.school)
        assertTrue(copy.path.startsWith("$PUT_AWAY_DIR${schoolName(SCHOOL_A)}-"))

        assertTrue(graph.bringBack(copy.path))
        assertEquals(ALL_ENTRIES, graph.entries())
        val after = graph.listTexts()
        assertTrue(graph.bringBack(copy.path))
        assertEquals("a second time changes nothing", after, graph.listTexts())
        for ((path, text) in after) assertEquals("no entry twice in $path", text!!.count { it == '{' }, original.getValue(path).count { it == '{' })
        assertEquals("the copy stays", listOf(copy), graph.putAwayLists())
    }

    @Test fun anEntryThatExistsNowWinsOverTheCopy() {
        val graph = atSchoolA()
        assertTrue(graph.putAway(onlySeen = false))
        val newer = """{"version":1,"grades":[{"id":"g1","courseId":"D","title":"Newer","mark":6,"weight":1}]}"""
        graph.vault.write(CompanionGraph.HYPOTHETICAL_PATH, newer.encodeToByteArray())
        assertTrue(graph.bringBack(graph.putAwayLists().single().path))
        assertEquals(newer, graph.listTexts()[CompanionGraph.HYPOTHETICAL_PATH])
        assertEquals(ALL_ENTRIES, graph.entries())
    }

    @Test fun whatWasAddedOrChangedSinceTheOldSchoolStays() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        assertNotNull(graph.question())
        // Both while the question is open.
        graph.vault.write(CompanionGraph.HYPOTHETICAL_PATH,
            """{"version":1,"grades":[{"id":"g1","courseId":"D","title":"Test","mark":5,"weight":1},{"id":"new","courseId":"D","title":"New","mark":4,"weight":1}]}""".encodeToByteArray())
        graph.vault.write(CompanionGraph.PLANNED_PATH, original.getValue(CompanionGraph.PLANNED_PATH).replace("08:30", "09:15").encodeToByteArray())
        assertTrue(graph.putAway())
        assertEquals(setOf("hypothetical.json/grades/new", "planned-absences.json/items/p1"), graph.entries())
        assertTrue("\"Put lists away\" takes everything", graph.putAway(onlySeen = false))
        assertEquals(emptySet<String>(), graph.entries())
    }

    @Test fun nothingIsRemovedWhenTheCopyCannotBeWritten() {
        var graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        val blocker = File(graph.root, PUT_AWAY_DIR.trimEnd('/')).apply { writeText("in the way") }
        assertFalse(graph.putAway())
        assertEquals(original, graph.listTexts())
        assertNull("not asked again at once", graph.question())

        phone.close()
        assertTrue(blocker.delete())
        graph = phone.start()
        assertEquals("but at the next start", SCHOOL_A to SCHOOL_B, graph.question())
        assertTrue(graph.putAway())
        assertEquals(emptySet<String>(), graph.entries())
    }

    @Test fun nothingIsRemovedWhileOneListCannotBeRead() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        graph.vault.write(CompanionGraph.PLANNED_PATH, "{broken".encodeToByteArray())
        val before = graph.listTexts()
        assertFalse(graph.putAway())
        assertEquals(before, graph.listTexts())
        assertEquals(emptyList<PutAwayCopy>(), graph.putAwayLists())
    }

    /** The real files, with the second write of a list failing in the way [failure] says. */
    private class Failing(private val real: VaultIo, private val failure: () -> Throwable) : VaultIo by real {
        private var writes = 0
        override fun write(path: String, bytes: ByteArray) {
            if (++writes == 2) throw failure()
            real.write(path, bytes)
        }
    }

    private fun files(): Pair<File, DirectoryVault> {
        val root = File(phone.app.cacheDir, "lists-${System.nanoTime()}").apply { mkdirs() }
        val vault = DirectoryVault(root.toPath())
        PUT_AWAY_LISTS.forEach { (path, text) -> vault.write(path, text.encodeToByteArray()) }
        return root to vault
    }

    private fun DirectoryVault.texts() = PUT_AWAY_LISTS.keys.associateWith { read(it)?.decodeToString() }

    @Test fun aWriteThatFailsHalfWayPutsTheFirstListBack() {
        val (_, vault) = files()
        val copy = copyOfLists(vault, null, SCHOOL_A, Instant.EPOCH)!!
        val failed = runCatching { removeCopied(Failing(vault) { IOException("made up: disk full") }, copy) }
        assertTrue(failed.isFailure)
        assertEquals(original, vault.texts())
    }

    @Test fun killedHalfWayEverythingComesBackOnceFromTheCopy() {
        val (_, vault) = files()
        val copy = copyOfLists(vault, null, SCHOOL_A, Instant.EPOCH)!!
        // An Error is not caught, so nothing is put back: as when the app is killed.
        runCatching { removeCopied(Failing(vault) { StackOverflowError("made up: killed") }, copy) }
        assertTrue("some lists are emptied, some not", listEntries(vault).keys.let { it.isNotEmpty() && it != ALL_ENTRIES })
        assertTrue(bringBackCopy(vault, parseJson(copy.stringify()) as JsonValue.Obj))
        assertEquals(ALL_ENTRIES, listEntries(vault).keys)
        assertFalse("once", bringBackCopy(vault, copy))
    }

    @Test fun twoCopiesOfTheSameMomentDoNotTakeEachOthersPlace() {
        val paths = List(20) { newCopyPath(SCHOOL_A, Instant.EPOCH) }
        assertEquals(20, paths.toSet().size)
    }

    @Test fun aSecondSchoolsKeptListsComeBackWithoutItsOldSignInOrData() {
        val graph = atSchoolA()
        val added = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        phone.signInAtSchool(graph, SCHOOL_B, added)
        val slot = added.slot
        val folder = ".fanotes/schulnetz/connections/$slot"
        File(graph.root, folder).mkdirs()
        graph.vault.write("$folder/hypothetical.json", original.getValue(CompanionGraph.HYPOTHETICAL_PATH).encodeToByteArray())
        graph.vault.write("$folder/link.json", """{"invented":true}""".encodeToByteArray())
        graph.vault.write("$folder/snapshot.json", """{"invented":true}""".encodeToByteArray())

        phone.await { graph.deleteKantiData() }
        assertTrue("the lists stay, as the dialog says", graph.vault.exists("$folder/hypothetical.json"))
        phone.signInAtSchool(graph, SCHOOL_A)
        assertEquals(1, graph.connections.value.connections.size)

        val again = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        assertEquals("the same place, so the same lists", slot, again.slot)
        assertEquals(listOf("g1"), again.hypothetical().map { it.id })
        assertFalse(graph.vault.exists("$folder/link.json"))
        assertFalse(graph.vault.exists("$folder/snapshot.json"))
        assertFalse(again.link.value.linked)
        assertTrue(again.snapshot.value.fetchedAt.isBlank())
        assertEquals("the first school's lists are untouched", original, graph.listTexts())
    }

    private fun slotLists(slot: String) = ".fanotes/schulnetz/connections/$slot/hypothetical.json"

    /** A second school B with a guess of its own, then "Delete my Kanti+ data": its slot. */
    private fun keptSecondSchool(graph: CompanionGraph): String {
        val added = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        phone.signInAtSchool(graph, SCHOOL_B, added)
        File(graph.root, slotLists(added.slot)).parentFile!!.mkdirs()
        graph.vault.write(slotLists(added.slot), """{"version":1,"grades":[{"id":"of-b","courseId":"D","title":"B","mark":4,"weight":1}]}""".encodeToByteArray())
        phone.await { graph.deleteKantiData() }
        return added.slot
    }

    @Test fun aKeptSecondSchoolConnectedFirstIsOfferedToBringBack() {
        val graph = atSchoolA()
        val slot = keptSecondSchool(graph)
        phone.signInAtSchool(graph, SCHOOL_B)
        val copy = graph.putAwayLists().single()
        assertEquals(SCHOOL_B, copy.school)
        assertEquals("the first school's lists are asked about as ever", SCHOOL_A to SCHOOL_B, graph.question())
        assertEquals(original, graph.listTexts())
        assertTrue(graph.bringBack(copy.path))
        assertTrue("hypothetical.json/grades/of-b" in graph.entries())
        assertTrue("the slot's own file is left", graph.vault.exists(slotLists(slot)))

        phone.signInAtSchool(graph, SCHOOL_B)
        assertEquals("offered once", listOf(copy), graph.putAwayLists())
    }

    @Test fun theSlotIsNotedBeforeItsConnectionGoes() {
        val graph = atSchoolA()
        val added = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        phone.signInAtSchool(graph, SCHOOL_B, added)
        val asked = java.util.concurrent.CountDownLatch(1)
        val answer = java.util.concurrent.CountDownLatch(1)
        phone.meanwhile = { request -> if (request.startsWith("DELETE")) { asked.countDown(); answer.await() } }
        val deleting = CoroutineScope(Dispatchers.Default).launch { graph.deleteKantiData() }
        phone.waitFor("the server to be asked") { asked.count == 0L }
        // Ended while the second school is being removed.
        deleting.cancel()
        phone.meanwhile = null
        answer.countDown()
        phone.waitFor("the end") { deleting.isCompleted }
        val prefs = phone.app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
        assertEquals(added.slot, ListsMemory(prefs).keptSlot("", SCHOOL_B))
    }

    @Test fun aListThatIsNotAListStopsBringingBack() {
        val (_, vault) = files()
        val copy = copyOfLists(vault, null, SCHOOL_A, Instant.EPOCH)!!
        val strange = """{"version":1,"grades":{"made":"up"}}"""
        vault.write(CompanionGraph.HYPOTHETICAL_PATH, strange.encodeToByteArray())
        assertTrue(runCatching { bringBackCopy(vault, copy) }.isFailure)
        assertEquals(strange, vault.read(CompanionGraph.HYPOTHETICAL_PATH)!!.decodeToString())
    }

    @Test fun inTheDemoNothingIsAskedOrPutAway() {
        val graph = phone.start()
        assertTrue(graph.startDemo())
        graph.writeLists()
        assertNull(graph.question())
        assertFalse(graph.putAway(onlySeen = false))
        assertEquals(original, graph.listTexts())
        assertEquals(emptyList<PutAwayCopy>(), graph.putAwayLists())
    }

    @Test fun removingASecondSchoolStillDeletesItsListsAsBefore() {
        val graph = atSchoolA()
        val added = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        phone.signInAtSchool(graph, SCHOOL_B, added)
        val path = ".fanotes/schulnetz/connections/${added.slot}/hypothetical.json"
        File(graph.root, path).parentFile!!.mkdirs()
        graph.vault.write(path, original.getValue(CompanionGraph.HYPOTHETICAL_PATH).encodeToByteArray())
        assertNull("adding a second school asks nothing", graph.question())
        phone.await { graph.removeConnection(graph.connections.value.bySlot(added.slot)!!.id, UnlinkHistory.KEEP) }
        assertFalse(graph.vault.exists(path))
        assertEquals(original, graph.listTexts())
    }
}
