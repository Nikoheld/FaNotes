package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.ConnectionRegistry
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.WebSession
import ch.fasrv.fanotes.schulnetz.connectionRouteKey
import java.io.File
import kotlinx.coroutines.launch
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A disconnect the server has not heard, a sign-in it has not confirmed, and which of the user's actions wins.
 * Invented school, account and server; no school is ever asked.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class DisconnectWaitingTest {
    private val app: Application get() = ApplicationProvider.getApplicationContext()
    // Not a website-session school: a sign-in reads no school page here (the WebView of a unit test never loads one).
    private val school = "https://bbbb.schulnetz.ch"
    private val account = SchoolAuth(token = "account-token-never-stored", accountId = "a".repeat(32), guest = false)
    private val guestId = "f".repeat(32)
    private val guestToken = "g".repeat(43)

    private val requests = java.util.Collections.synchronizedList(mutableListOf<String>())
    private val bodies = java.util.concurrent.ConcurrentHashMap<String, String>()
    /** No network at all. */
    @Volatile private var down = false
    /** Only the disconnect fails. */
    @Volatile private var deleteDown = false
    @Volatile private var lateDisconnect = true
    @Volatile private var linked = true
    @Volatile private var superseded = false
    @Volatile private var linkCode = 200
    /** The school the server's link is for. */
    @Volatile private var serverSchool = school

    private val fake = Interceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath.substringAfterLast("/schulnetz")
        requests += "${request.method} $path" + request.url.encodedQuery?.let { "?$it" }.orEmpty() + if (request.header("X-Kanti-Guest") != null) " guest" else ""
        if (down || (deleteDown && request.method == "DELETE")) throw java.io.IOException("offline")
        request.body?.let { body -> bodies[path] = okio.Buffer().also { body.writeTo(it) }.readUtf8() }
        val text = when {
            request.method == "POST" && path == "/guest" -> """{"accountId":"$guestId","token":"$guestToken"}"""
            path == "/status" -> """{"linked":$linked,"mode":"web","baseUrl":"$serverSchool"${if (lateDisconnect) ",\"lateDisconnect\":true" else ""}}"""
            request.method == "DELETE" && path == "/link" -> if (superseded) """{"linked":true,"superseded":true}""" else """{"linked":false}"""
            request.method == "PUT" && path == "/link" -> """{"linked":true,"mode":"web","baseUrl":"$school"}"""
            else -> "{}"
        }
        val code = if (request.method == "PUT" && path == "/link") linkCode else 200
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("x")
            .body(text.toResponseBody("application/json".toMediaType())).build()
    }

    private fun prefs() = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    private fun unlinks() = synchronized(requests) { requests.filter { it.startsWith("DELETE /link") } }

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 20_000
        while (!condition()) {
            if (System.currentTimeMillis() > until) org.junit.Assert.fail("timed out waiting for $what: $requests")
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    private fun await(work: suspend () -> Unit) {
        var failure: Throwable? = null
        val worker = Thread { runCatching { kotlinx.coroutines.runBlocking { work() } }.onFailure { failure = it } }
        worker.start()
        waitFor("the work to finish") { !worker.isAlive }
        failure?.let { throw it }
    }

    private fun model(signedIn: Boolean = true): CompanionModel {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
        prefs().edit().putBoolean("school-linked", true).putString("schulnetz-base", school).commit()
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = false
        if (signedIn) graph.accountAuthOverride = account
        val model = CompanionModel(graph)
        await { graph.boot() }
        waitFor("the model") { model.schoolReady && !model.loading }
        return model
    }

    private fun disconnect(model: CompanionModel, history: UnlinkHistory = UnlinkHistory.KEEP) {
        waitFor("the model to be free") { !model.busy }
        model.unlink(history)
        waitFor("the disconnect") { !model.busy && model.message != null }
    }

    private fun send(model: CompanionModel) = await { model.graph.sendWaitingDisconnects() }

    @Test fun aDisconnectTheServerDidNotHearIsSaidSoAndSentAgainWithHowLongAgoItWas() {
        val model = model()
        down = true
        disconnect(model)
        assertEquals(t(R.string.schulnetz_disconnect_waiting), model.message)
        assertEquals(DisconnectNotice.WAITING, model.graph.disconnectNotice.value)
        val note = prefs().getString(CompanionGraph.DISCONNECT_WAITING_PREF, null).orEmpty()
        assertTrue(note, note.contains(account.accountId))
        assertFalse("no sign-in data: $note", note.contains(account.token))
        // Still offline: nothing is forgotten.
        send(model)
        assertTrue(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
        down = false
        requests.clear()
        send(model)
        assertTrue("$requests", unlinks().single().matches(Regex("DELETE /link\\?history=keep&age=\\d+")))
        assertFalse(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
        assertEquals(DisconnectNotice.NONE, model.graph.disconnectNotice.value)
        // The server dropped the alert settings with the link: they go up at the next one.
        assertTrue(prefs().getBoolean("notify-settings-after-disconnect", false))
    }

    @Test fun aDisconnectTheServerHeardIsSimplyDisconnected() {
        val model = model()
        disconnect(model)
        assertEquals(t(R.string.schulnetz_disconnected), model.message)
        assertEquals(listOf("DELETE /link?history=keep"), unlinks())
        assertFalse(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
    }

    @Test fun anOlderServerIsNeverSentADisconnectLate() {
        val model = model()
        down = true
        disconnect(model)
        down = false
        lateDisconnect = false
        requests.clear()
        send(model)
        // It would end whatever is linked by now.
        assertEquals(emptyList<String>(), unlinks())
        assertTrue(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
        lateDisconnect = true
        send(model)
        assertEquals(1, unlinks().size)
        assertFalse(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
    }

    @Test fun aSchoolConnectedAgainSinceStaysAndIsSaidSo() {
        val model = model()
        down = true
        disconnect(model)
        down = false
        superseded = true
        send(model)
        assertFalse(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
        assertEquals(DisconnectNotice.CONNECTED_AGAIN, model.graph.disconnectNotice.value)
    }

    @Test fun aNewSignInOnThisPhoneWinsOverTheWaitingDisconnect() {
        val model = model()
        down = true
        disconnect(model)
        down = false
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined)
        val screen = scope.launch { model.graph.loginRequests.collect { model.graph.finishVisibleLogin(WebSession(school, "p", "1", "2")) } }
        requests.clear()
        await { model.graph.current().runVisibleLogin("test") }
        screen.cancel()
        send(model)
        assertEquals("$requests", emptyList<String>(), unlinks())
        assertFalse(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
    }

    @Test fun signingOutOfTheAccountDoesNotCopyASchoolThatIsStillBeingDisconnected() {
        val model = model()
        deleteDown = true
        disconnect(model)
        requests.clear()
        await { model.graph.detachKeepingSchool() }
        assertFalse("$requests", requests.any { it.startsWith("POST /detach") })
        deleteDown = false
        // Signed out before it went: it waits for that account and says so.
        model.graph.accountAuthOverride = null
        send(model)
        assertEquals(emptyList<String>(), unlinks().filter { "age=" in it && "guest" !in it })
        assertEquals(DisconnectNotice.NEEDS_ACCOUNT, model.graph.disconnectNotice.value)
        model.graph.accountAuthOverride = account
        send(model)
        assertFalse(prefs().contains(CompanionGraph.DISCONNECT_WAITING_PREF))
    }

    /** A second school next to the account's own, with its anonymous Kanti+ identity. */
    private fun twoSchools(): Pair<String, String> {
        val (planned, one) = ConnectionRegistry().add(SchoolProvider.SCHULNETZ, "", school, "d".repeat(24), "2026-11-01T08:00:00Z")
        val (both, two) = planned.listed(one).add(SchoolProvider.SCHULNETZ, "", "https://www.schulnetz-ag.ch/aksb", "e".repeat(24), "2026-11-02T08:00:00Z")
        prefs().edit().putString("school-connections", both.listed(two).toJson()).putString("web-session@${two.slot}", "x").commit()
        slotFile(app, two.slot, "kanti-guest.json").writeText("""{"accountId":"$guestId","token":"$guestToken"}""")
        return two.id to two.slot
    }

    private fun guestFile(slot: String) = File(app.filesDir, "connections/$slot/kanti-guest.json")

    @Test fun aConnectionRemovedOfflineKeepsOnlyWhatSendsTheRemoval() {
        val (id, slot) = twoSchools()
        val model = model()
        down = true
        await { model.graph.removeConnection(id, UnlinkHistory.NONE) }
        assertTrue(model.graph.connections.value.byId(id) == null)
        assertTrue(model.graph.disconnectWaits())
        assertTrue("the identity that can send it", guestFile(slot).isFile)
        // Nothing else of the connection stays.
        assertEquals(setOf("${CompanionGraph.DISCONNECT_WAITING_PREF}@$slot"), prefs().all.keys.filter { it.endsWith("@$slot") }.toSet())
        // The server still reads that school: its pushes are not this phone's any more.
        assertEquals(connectionRouteKey(guestId), model.graph.current().let { parseWaitingDisconnects(prefs().getString("${CompanionGraph.DISCONNECT_WAITING_PREF}@$slot", null)).single().route })
        down = false
        requests.clear()
        await { model.graph.pullChangeDelta(connectionRouteKey(guestId)) }
        assertTrue("$requests", unlinks().single().matches(Regex("DELETE /link\\?age=\\d+ guest")))
        assertTrue("$requests", "DELETE /guest guest" in requests)
        assertFalse("$requests", requests.any { it.startsWith("GET /changes") })
        assertFalse(model.graph.disconnectWaits())
        assertFalse(guestFile(slot).exists())
    }

    @Test fun aConnectionRemovedOnlineLeavesNothing() {
        val (id, slot) = twoSchools()
        val model = model()
        await { model.graph.removeConnection(id, UnlinkHistory.NONE) }
        assertEquals(listOf("DELETE /link guest"), unlinks())
        assertTrue("$requests", "DELETE /guest guest" in requests)
        assertFalse(model.graph.disconnectWaits())
        assertFalse(guestFile(slot).exists())
    }

    private fun microsoftCookie() = SchoolCookies.manager("").setCookie("https://login.microsoftonline.com/", "ESTSAUTHPERSISTENT=synthetic-cookie-value")

    @Test fun aSignInTheServerHasNotConfirmedSaysHowOldItIsAndStopsAfterALaterDisconnect() {
        val model = model()
        microsoftCookie()
        linked = false
        prefs().edit().putString(CompanionGraph.LINK_PENDING_PREF, school)
            .putLong(CompanionGraph.SIGNED_IN_AT_PREF, System.currentTimeMillis() - 600_000).commit()
        // The server has heard a disconnect made on another phone since.
        linkCode = 410
        val remote = SchulnetzLinkState(linked = false, baseUrl = school)
        val read = ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot(fetchedAt = "2026-11-10T08:00:00Z")
        fun ownRead() = await { kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { model.graph.current().shareOwnRead(account, read, remote, statusOk = true) } }
        ownRead()
        val age = Regex("\"signInAge\":(\\d+)").find(bodies["/link"].orEmpty())?.groupValues?.get(1)?.toLong()
        assertTrue("${bodies["/link"]}", age != null && age in 600..700)
        assertFalse(prefs().contains(CompanionGraph.LINK_PENDING_PREF))
        // The server has no link: this phone follows the disconnect and offers the sign-in again, with no error shown.
        assertTrue(model.graph.schoolDisconnected())
        assertFalse(model.graph.current().schoolLinked())
        assertFalse(model.graph.current().link.value.linked)
        assertEquals("", model.graph.current().link.value.lastError)
        prefs().edit().putLong(CompanionGraph.RELINK_AT, 0L).commit()
        requests.clear()
        await { model.graph.refreshSchulnetz("test") }
        await { model.graph.pullChangeDelta() }
        assertEquals("$requests", emptyList<String>(), requests.toList())
    }

    @Test fun aRefusalBecauseAnotherSchoolIsConnectedNeitherDisconnectsNorIsSentAgain() {
        val model = model()
        microsoftCookie()
        serverSchool = "https://aaaa.schulnetz.ch"
        prefs().edit().putString(CompanionGraph.LINK_PENDING_PREF, school).commit()
        linkCode = 410
        val remote = SchulnetzLinkState(linked = true, baseUrl = serverSchool)
        val read = ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot(fetchedAt = "2026-11-10T08:00:00Z")
        fun ownRead() = await { kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { model.graph.current().shareOwnRead(account, read, remote, statusOk = true) } }
        ownRead()
        assertEquals("$requests", 1, requests.count { it.startsWith("PUT /link") })
        assertFalse(model.graph.schoolDisconnected())
        assertFalse(prefs().contains(CompanionGraph.LINK_PENDING_PREF))
        prefs().edit().putLong(CompanionGraph.RELINK_AT, 0L).commit()
        requests.clear()
        ownRead()
        assertFalse("$requests", requests.any { it.startsWith("PUT /link") })
    }

    @Test fun aClockSetByHandAndARestartNeverMakeADisconnectLookNewer() {
        val made = UserAction(at = 1_000_000_000_000, uptime = 10_000_000, boot = 4, autoClock = false)
        val anHour = 3_600_000L
        // Same start: the time the phone ran says it, whatever was done to the clock.
        assertEquals(3600, disconnectAge(made, UserAction(made.at - 2 * anHour, made.uptime + anHour, 4, false)))
        // Restarted with a clock set by hand: it may have been set back, so the disconnect passes for old.
        assertEquals(UNKNOWN_ACTION_AGE_S, disconnectAge(made, UserAction(made.at + 60_000, 5_000, 5, false)))
        assertEquals(UNKNOWN_ACTION_AGE_S, disconnectAge(made, UserAction(made.at + 60_000, 5_000, 5, true)))
        assertEquals(UNKNOWN_ACTION_AGE_S, disconnectAge(made.copy(autoClock = true), UserAction(made.at + 60_000, 5_000, 5, false)))
        // Restarted with the phone's own clock both times: the clock counts.
        assertEquals(7200, disconnectAge(made.copy(autoClock = true), UserAction(made.at + 2 * anHour, 5_000, 5, true)))
        // A clock that is simply wrong is wrong at both ends.
        val wrong = made.copy(at = made.at + 400 * 86_400_000L)
        assertEquals(600, disconnectAge(wrong, UserAction(wrong.at + 600_000, made.uptime + 600_000, 4, false)))
        // Never negative. After a restart, a clock that now stands before the disconnect makes it unknown.
        assertEquals(0, disconnectAge(made, UserAction(made.at - anHour, made.uptime, 4, false)))
        assertEquals(UNKNOWN_ACTION_AGE_S, disconnectAge(made.copy(autoClock = true), UserAction(made.at - anHour, 5_000, 5, true)))
        // A phone that does not count its starts falls back to both clocks.
        assertEquals(600, disconnectAge(made.copy(boot = 0), UserAction(made.at + 600_000, made.uptime + 600_000, 0, false)))
        // The note keeps what the age is worked out from.
        val note = WaitingDisconnect("a".repeat(32), made, UnlinkHistory.KEEP, false, false, false, "route")
        assertEquals(listOf(note), parseWaitingDisconnects(waitingDisconnectsJson(listOf(note))))
    }

    @Test fun anActionIsNeverTakenForNewerThanItIs() {
        val now = UserAction(at = 1_000_000_000_000, uptime = 10_000_000)
        assertEquals(600, userActionAge(UserAction(now.at - 600_000, now.uptime - 600_000), now))
        // The clock was set back an hour since: the time the phone ran still counts.
        assertEquals(3600, userActionAge(UserAction(now.at, now.uptime - 3_600_000), now))
        // Restarted since: only the clock is left.
        assertEquals(600, userActionAge(UserAction(now.at - 600_000, now.uptime + 5), now))
        // Unknown, or later than now: older than anything, so it undoes nothing.
        assertEquals(UNKNOWN_ACTION_AGE_S, userActionAge(UserAction(0, 0), now))
        assertEquals(UNKNOWN_ACTION_AGE_S, userActionAge(UserAction(now.at + 3_600_000, now.uptime + 1), now))
    }
}
