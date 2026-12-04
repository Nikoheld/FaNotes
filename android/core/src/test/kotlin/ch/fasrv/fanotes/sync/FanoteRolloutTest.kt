package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.FANOTE_MIGRATION_JOURNAL
import ch.fasrv.fanotes.vault.FanoteLease
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.FanoteTestVault
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * The Android side of the server-coordinated conversion (FANOTE-SERVER-API.md 3-4): a capable device claims the lease
 * only when every device is ready, reports the size before the first archive, renews the lease with progress, and
 * stops between two notes when the lease is gone; the next claim resumes from the journal.
 */
class FanoteRolloutTest {
    /** The migration routes of the server, as a small state machine. */
    private class FakeServer(val vault: Path) {
        var state = "none"
        var enabled = true
        var ready = true
        var leaderIsMe = false
        var otherLeaderLive = false
        var refuseProgressAfter = Int.MAX_VALUE
        var revertedAt: String? = null
        val progress = ArrayList<Pair<Int, Int>>()
        val archivesAtFirstProgress = ArrayList<Int>()
        val headers = ArrayList<String?>()

        fun view(): String {
            val leader = when {
                leaderIsMe -> """{"deviceId":"me","name":"Tablet","platform":"android"}"""
                otherLeaderLive -> """{"deviceId":"other","name":"Laptop","platform":"linux"}"""
                else -> "null"
            }
            val blocking = if (ready) "[]" else """[{"deviceId":"old","name":"Altes Tablet","platform":"android","lastSeenAt":"2026-12-01T00:00:00.000Z","product":"tablet","version":"2.40.0","reason":"no-fanote1"}]"""
            return """{"state":"$state","enabled":$enabled,"ready":$ready,"gate":${state != "none" && state != "pending"},"leader":$leader,"leaseActive":${leaderIsMe || otherLeaderLive},"youAreLeader":$leaderIsMe,"leaseMs":900000,"epoch":1,"blocking":$blocking${revertedAt?.let { ",\"revertedAt\":\"$it\"" }.orEmpty()}}"""
        }

        fun refuse(reason: String) = SyncHttpResponse(409, emptyMap(), """{"error":"nein","reason":"$reason","fanote":${view()},"blocking":[]}""".encodeToByteArray())

        val transport = SyncTransport { request ->
            headers += request.headers["X-FaNotes-Client"]
            val route = request.url.substringAfter("/api/v1/sync")
            fun ok() = SyncHttpResponse(200, emptyMap(), view().encodeToByteArray())
            when {
                request.method == "GET" && route == "/formats/fanote" -> ok()
                route == "/formats/fanote/claim" -> when {
                    !ready -> refuse("not-ready")
                    otherLeaderLive -> refuse("lease-held")
                    else -> {
                        if (state == "none" || state == "pending") state = "leader-leased"
                        leaderIsMe = true
                        ok()
                    }
                }
                route == "/formats/fanote/progress" -> {
                    if (!leaderIsMe) return@SyncTransport refuse("not-leader")
                    if (progress.size >= refuseProgressAfter) {
                        leaderIsMe = false
                        otherLeaderLive = false
                        return@SyncTransport refuse("not-leader")
                    }
                    val body = ch.fasrv.fanotes.json.parseJson(request.body!!.decodeToString()) as ch.fasrv.fanotes.json.JsonValue.Obj
                    if (progress.isEmpty()) archivesAtFirstProgress += countArchives()
                    progress += body.double("done")!!.toInt() to body.double("total")!!.toInt()
                    if (state == "leader-leased") state = "converting"
                    ok()
                }
                route == "/formats/fanote/heartbeat" -> if (leaderIsMe) ok() else refuse("not-leader")
                route == "/formats/fanote/done" -> {
                    if (!leaderIsMe) return@SyncTransport refuse("not-leader")
                    state = "converted"
                    leaderIsMe = false
                    ok()
                }
                else -> SyncHttpResponse(404, emptyMap(), "{}".encodeToByteArray())
            }
        }

        fun countArchives(): Int = Files.walk(vault).filter { it.toString().endsWith(".fanote") }.count().toInt()
    }

    private val session = SyncSession("acc", "me", "token", "", "ada@example.com")

    private fun rollout(server: FakeServer, root: Path, flag: Boolean = true, cycles: MutableList<String> = ArrayList(), flagOnSince: Long = 0L) = FanoteRollout(
        api = SyncApi(server.transport, clientHeader = { syncClientHeader("tablet", "2026.12.3", "android", listOf(FANOTE_CAPABILITY)) }),
        session = { session },
        migration = { lease: FanoteLease? -> FanoteMigration(DirectoryVault(root), Files.createTempDirectory("work").toFile(), FanoteTestVault.generator, lease = lease) },
        syncCycle = { cycles += "sync" },
        flag = { flag },
        flagOnSince = { flagOnSince },
    )

    private fun manyNotes(count: Int): Path {
        val root = Files.createTempDirectory("rollout")
        repeat(count) { Files.writeString(root.resolve("Notiz $it.md"), "# $it\n") }
        return root
    }

    @Test
    fun aReadyAccountIsConvertedByThisDeviceAsLeader() = runBlocking {
        val root = FanoteTestVault.build()
        val server = FakeServer(root)
        val cycles = ArrayList<String>()
        val status = rollout(server, root, cycles = cycles).step()
        val ran = assertIs<FanoteRolloutStatus.Ran>(status)
        assertTrue(ran.report.finished)
        assertEquals("converted", server.state)
        assertEquals(listOf(0), server.archivesAtFirstProgress.map { it - 1 }, "only Alt.fanote existed before the first progress")
        assertEquals(0, server.progress.first().first)
        assertEquals(server.progress.first().second, server.progress.last().first)
        assertTrue(cycles.size >= 2, "a full cycle before converting and one after")
        assertTrue(server.headers.all { it == "tablet/2026.12.3 (android); formats=fanote1" })
        assertFalse(Files.exists(root.resolve("Bio/Zelle.md")))
    }

    @Test
    fun nothingHappensWithTheFlagOffOrWhileDevicesBlock() = runBlocking {
        val root = FanoteTestVault.build()
        val server = FakeServer(root)
        assertEquals(FanoteRolloutStatus.FlagOff, rollout(server, root, flag = false).step())
        server.ready = false
        val blocked = assertIs<FanoteRolloutStatus.Blocked>(rollout(server, root).step())
        assertEquals("Altes Tablet", blocked.devices.single().name)
        assertEquals("no-fanote1", blocked.devices.single().reason)
        server.ready = true
        server.enabled = false
        assertIs<FanoteRolloutStatus.Waiting>(rollout(server, root).step())
        server.enabled = true
        server.state = "converting"
        server.otherLeaderLive = true
        assertIs<FanoteRolloutStatus.OtherLeader>(rollout(server, root).step())
        assertEquals(1, server.countArchives(), "nothing was converted")
        assertTrue(server.progress.isEmpty())
    }

    @Test
    fun aLostLeaseStopsBetweenNotesAndTheNextClaimResumes() = runBlocking {
        val root = manyNotes(130)
        val server = FakeServer(root)
        server.refuseProgressAfter = 2 // progress(0, N), one batch, then the lease is gone
        val stopped = assertIs<FanoteRolloutStatus.Stopped>(rollout(server, root).step())
        assertEquals("lease-lost", stopped.reason)
        val converted = server.countArchives()
        assertTrue(converted in 50..129, "stopped after a batch: $converted")
        assertTrue(Files.exists(root.resolve(FANOTE_MIGRATION_JOURNAL)))
        // The lease expired; this device claims again (handover) and finishes from the journal.
        server.refuseProgressAfter = Int.MAX_VALUE
        server.progress.clear()
        val ran = assertIs<FanoteRolloutStatus.Ran>(rollout(server, root).step())
        assertTrue(ran.report.finished)
        assertEquals("converted", server.state)
        assertEquals(130, server.countArchives())
        assertEquals(0, Files.list(root).filter { it.toString().endsWith(".md") }.count())
    }

    /** Desktop re-review 3: an account reverted (undo) is not converted again right away, only after the flag is switched on anew. */
    @Test
    fun anUndoneAccountIsNotConvertedAgainUntilTheFlagIsSwitchedOnAnew() = runBlocking {
        val root = manyNotes(2)
        val server = FakeServer(root)
        server.revertedAt = "2026-12-03T10:00:00.000Z"
        val reverted = java.time.Instant.parse("2026-12-03T10:00:00.000Z").toEpochMilli()
        assertEquals(FanoteRolloutStatus.Waiting("reverted"), rollout(server, root, flagOnSince = reverted - 60_000).step())
        assertEquals(FanoteRolloutStatus.Waiting("reverted"), rollout(server, root).step(), "flag time unknown: wait")
        assertEquals("none", server.state)
        assertEquals(0, server.countArchives())
        assertTrue(server.progress.isEmpty())
        // Switched on again after the undo: the user wants it.
        val ran = assertIs<FanoteRolloutStatus.Ran>(rollout(server, root, flagOnSince = reverted + 60_000).step())
        assertEquals(2, ran.report.converted)
    }

    @Test
    fun aConvertedAccountConvertsNotesWrittenHereOffline() = runBlocking {
        val root = manyNotes(3)
        val server = FakeServer(root)
        server.state = "converted"
        val ran = assertIs<FanoteRolloutStatus.Ran>(rollout(server, root).step())
        assertEquals(3, ran.report.converted)
        assertTrue(server.progress.isEmpty(), "a straggler is no leader")
    }

    /** FANOTE-REVIEW-1 blocker 8: signed out (or the session expired), a vault that synced once never converts as local. */
    @Test
    fun aVaultThatSyncedOnceDoesNotConvertWhileSignedOut() = runBlocking {
        val root = manyNotes(2)
        val rollout = FanoteRollout(null, { null }, { lease -> FanoteMigration(DirectoryVault(root), Files.createTempDirectory("w").toFile(), FanoteTestVault.generator, lease = lease) }, {}, { true }, hadAccount = { true })
        assertEquals(FanoteRolloutStatus.Waiting("signed-out"), rollout.step())
        assertEquals(0, Files.list(root).filter { it.toString().endsWith(".fanote") }.count())
    }

    @Test
    fun aLocalVaultConvertsAtOnce() = runBlocking {
        val root = manyNotes(2)
        val rollout = FanoteRollout(null, { null }, { lease -> FanoteMigration(DirectoryVault(root), Files.createTempDirectory("w").toFile(), FanoteTestVault.generator, lease = lease) }, {}, { true })
        val ran = assertIs<FanoteRolloutStatus.Ran>(rollout.step())
        assertEquals(2, ran.report.converted)
    }

    /**
     * Beta.5 check (desktop froze 33 s converting at start-up): whoever calls the rollout, even from the main thread,
     * the conversion runs elsewhere and that thread keeps running (a ticker on it moves while notes convert), for a
     * local vault, notes written offline, and the leader.
     */
    @Test
    fun theConversionNeverRunsOnTheCallingThread() {
        val main = java.util.concurrent.Executors.newSingleThreadExecutor { Thread(it, "main") }
        val dispatcher = main.asCoroutineDispatcher()
        val mainThread = main.submit<Thread> { Thread.currentThread() }.get()
        try {
            for (case in listOf("local", "converted", "none")) {
                val root = manyNotes(40)
                val server = FakeServer(root).apply { state = case }
                val threads = java.util.concurrent.ConcurrentHashMap.newKeySet<Thread>()
                val ticks = java.util.concurrent.atomic.AtomicInteger()
                val ticksAtNotes = java.util.concurrent.CopyOnWriteArrayList<Int>()
                val rollout = FanoteRollout(
                    api = if (case == "local") null else SyncApi(server.transport, clientHeader = { syncClientHeader("tablet", "2026.12.3", "android", listOf(FANOTE_CAPABILITY)) }),
                    session = { if (case == "local") null else session },
                    migration = { lease ->
                        FanoteMigration(DirectoryVault(root), Files.createTempDirectory("work").toFile(), FanoteTestVault.generator, lease = lease).apply {
                            checkpoint = {
                                threads += Thread.currentThread()
                                ticksAtNotes += ticks.get()
                                Thread.sleep(2)
                            }
                        }
                    },
                    syncCycle = {},
                    flag = { true },
                )
                val status = runBlocking(dispatcher) {
                    val ticker = launch { while (true) { ticks.incrementAndGet(); kotlinx.coroutines.delay(1) } }
                    try { rollout.step() } finally { ticker.cancel() }
                }
                assertIs<FanoteRolloutStatus.Ran>(status, case)
                assertTrue(threads.isNotEmpty(), case)
                assertFalse(mainThread in threads, "$case: converted on the calling thread")
                assertTrue(ticksAtNotes.last() > ticksAtNotes.first(), "$case: the calling thread stood still while notes converted")
            }
        } finally {
            main.shutdownNow()
        }
    }

    /** A note open in an editor stays as it is; the leader reports that and the account is not marked converted yet. */
    @Test
    fun aNoteOpenInAnEditorHoldsTheLeaderUntilItIsClosed() = runBlocking {
        val root = manyNotes(3)
        val server = FakeServer(root)
        val open = java.util.concurrent.ConcurrentHashMap.newKeySet<String>().apply { add("Notiz 1.md") }
        val rollout = FanoteRollout(
            api = SyncApi(server.transport, clientHeader = { syncClientHeader("tablet", "2026.12.3", "android", listOf(FANOTE_CAPABILITY)) }),
            session = { session },
            migration = { lease -> FanoteMigration(DirectoryVault(root), Files.createTempDirectory("work").toFile(), FanoteTestVault.generator, lease = lease, inUse = { it in open }, busyWaitMs = 0) },
            syncCycle = {},
            flag = { true },
        )
        val first = rollout.step()
        assertEquals(FanoteRolloutStatus.Stopped(FANOTE_NOTES_OPEN), first)
        assertTrue(first.retrySoon())
        assertEquals("converting", server.state)
        assertTrue(Files.exists(root.resolve("Notiz 1.md")))
        open.clear()
        val second = assertIs<FanoteRolloutStatus.Ran>(rollout.step())
        assertEquals("converted", second.state)
        assertFalse(second.retrySoon())
        assertFalse(Files.exists(root.resolve("Notiz 1.md")))
        assertTrue(Files.exists(root.resolve("Notiz 1.fanote")))
    }
}
