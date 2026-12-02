package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.SyncAccount
import ch.fasrv.fanotes.sync.SyncPublicState
import ch.fasrv.fanotes.sync.SyncStatus
import ch.fasrv.fanotes.vault.DirectoryVault
import java.nio.file.Files
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Account statistics (AccountStats.kt, AccountStatsRecorder.kt); the desktop runs the same cases in check-account-stats.mjs. */
class AccountStatsTest {
    private val zone: ZoneId = ZoneOffset.UTC
    private fun at(day: String, hour: Int = 10): Long = LocalDate.parse(day).atTime(hour, 0).toInstant(ZoneOffset.UTC).toEpochMilli()
    private fun roundTrip(doc: AccountStatsDoc) = parseAccountStats(serializeAccountStats(doc), doc.device)!!
    private fun record(doc: AccountStatsDoc, path: String, day: String, dwell: Long = 0, strokes: Long = 0, opened: Boolean = false) =
        recordAccountActivity(doc, AccountActivity(path, dwellMs = dwell, strokes = strokes, opened = opened), at(day), zone)

    @Test
    fun aRoundTripKeepsUnknownFieldsAndGivesStableBytes() {
        val doc = emptyAccountStats("tablet01", "tablet", at("2026-12-01"))
        record(doc, "Mathe/Algebra.md", "2026-12-01", dwell = 60_000, opened = true)
        val raw = parseJson(serializeAccountStats(doc)) as JsonValue.Obj
        raw.put("future", jsonObject("keep" to JsonValue.Bool(true)))
        raw.obj("days")!!.obj("2026-12-01")!!.put("x", jsonNumber(7.0))
        val parsed = parseAccountStats(raw.stringify(), "tablet01")!!
        record(parsed, "Mathe/Algebra.md", "2026-12-01", dwell = 1000)
        val again = parseJson(serializeAccountStats(parsed)) as JsonValue.Obj
        assertNotNull(again.obj("future"))
        assertEquals(7.0, again.obj("days")!!.obj("2026-12-01")!!.double("x"))
        assertEquals(61_000.0, again.obj("days")!!.obj("2026-12-01")!!.double("t"))
        assertEquals(1.0, again.obj("days")!!.obj("2026-12-01")!!.double("o"), "opened once per note and day")
        assertEquals(serializeAccountStats(parsed), serializeAccountStats(roundTrip(parsed)))
        assertEquals("tablet01", deviceOfAccountStatsPath(".fanotes/stats/tablet01.json"))
        assertNull(deviceOfAccountStatsPath(".fanotes/stats/tablet01 (Konflikt Laptop 2026-12-02 10-00).json"))
    }

    @Test
    fun damagedAndMismatchedFilesAreSkipped() {
        assertNull(parseAccountStats("{\"format\":\"fanotes-account-stats\",\"v\":1,\"device\":\"abc"))
        assertNull(parseAccountStats("null"))
        assertNull(parseAccountStats("""{"format":"other","v":1,"device":"laptop01"}"""))
        assertNull(parseAccountStats("""{"format":"fanotes-account-stats","v":1,"device":"laptop01"}""", "tablet01"))
        val odd = parseAccountStats("""{"format":"fanotes-account-stats","v":1,"device":"laptop01","days":{"x":{"t":5},"2026-12-01":{"t":-4,"w":"x","s":3}},"notes":[],"moves":[[1,2]]}""")!!
        assertEquals(listOf("2026-12-01"), odd.days.keys.toList())
        assertEquals(3L, mergeAccountStats(listOf(odd)).strokes)
        assertEquals(0L, mergeAccountStats(listOf(odd)).dwellMs)
    }

    @Test
    fun theSumOverSeveralDeviceFiles() {
        val laptop = emptyAccountStats("laptop01", "desktop")
        val tablet = emptyAccountStats("tablet01", "tablet")
        val phone = emptyAccountStats("phone001", "phone")
        record(laptop, "Mathe/Algebra.md", "2026-11-30", dwell = 600_000, opened = true)
        record(tablet, "Mathe/Algebra.md", "2026-11-30", dwell = 300_000, strokes = 12, opened = true)
        record(phone, "Deutsch/Gedicht.md", "2026-12-01", dwell = 120_000, opened = true)
        val totals = mergeAccountStats(listOf(laptop, tablet, phone).map(::roundTrip))
        assertEquals(3, totals.devices)
        assertEquals(1_020_000L, totals.dwellMs)
        assertEquals(12L, totals.strokes)
        assertEquals(900_000L, totals.notes.getValue("Mathe/Algebra.md")[0])
        assertEquals(2L, totals.opensByDay["2026-11-30"])
        assertEquals(listOf("2026-11-30", "2026-12-01"), totals.activeDays)
        assertEquals(900_000L, totals.byWeekday[1], "2026-11-30 is a Monday")
        assertEquals(600_000L, mergeAccountStats(listOf(roundTrip(laptop))).dwellMs)
    }

    @Test
    fun renamesMovesAndDeletes() {
        val laptop = emptyAccountStats("laptop01", "desktop")
        val tablet = emptyAccountStats("tablet01", "tablet")
        record(tablet, "Mathe/Alt.md", "2026-11-20", dwell = 30_000)
        record(tablet, "Bio/Zelle.md", "2026-11-20", dwell = 20_000)
        record(laptop, "Mathe/Alt.md", "2026-11-21", dwell = 10_000)
        recordAccountMove(laptop, "Mathe/Alt.md", "Mathe/Neu.md", at("2026-11-22"), zone)
        recordAccountMove(laptop, "Bio", "Biologie", at("2026-11-22"), zone)
        assertNotNull(laptop.notes["Mathe/Neu.md"])
        val exists = setOf("Mathe/Neu.md", "Biologie/Zelle.md")
        val totals = mergeAccountStats(listOf(laptop, tablet).map(::roundTrip)) { it in exists }
        assertEquals(40_000L, totals.notes.getValue("Mathe/Neu.md")[0])
        assertEquals(20_000L, totals.notes.getValue("Biologie/Zelle.md")[0])
        val converted = mergeAccountStats(listOf(roundTrip(tablet))) { it == "Bio/Zelle.fanote" }
        assertEquals(20_000L, converted.notes.getValue("Bio/Zelle.fanote")[0])
        val deleted = mergeAccountStats(listOf(roundTrip(tablet))) { false }
        assertEquals(50_000L, deleted.dwellMs)
        val vault = aggregateVault(StatsInput(emptyList(), 0, account = deleted, nowMs = at("2026-12-01"), zone = zone))
        assertEquals(50_000L, vault.time.dwellMs)
        assertEquals(listOf("Mathe" to 30_000L, "Bio" to 20_000L), vault.time.bySubject.map { it.name to it.dwellMs })
        assertEquals(1, vault.time.devices)
    }

    @Test
    fun sizeIsBoundedAndTotalsStay() {
        val doc = emptyAccountStats("laptop01", "desktop")
        val start = LocalDate.of(2022, 1, 1)
        var expected = 0L
        for (index in 0 until 1500) {
            record(doc, "Fach${index % 9}/Notiz $index.md", start.plusDays(index.toLong()).toString(), dwell = 60_000, strokes = 1, opened = true)
            expected += 60_000
        }
        for (index in 0 until ACCOUNT_STATS_MAX_NOTES + 300) record(doc, "Viele/N$index.md", "2026-02-01", dwell = 1000)
        expected += (ACCOUNT_STATS_MAX_NOTES + 300) * 1000L
        val before = mergeAccountStats(listOf(roundTrip(doc)))
        compactAccountStats(doc, at("2026-02-10", 12), zone)
        assertTrue(doc.days.size <= ACCOUNT_STATS_DAILY_DAYS + 1)
        assertTrue(doc.notes.size <= ACCOUNT_STATS_MAX_NOTES)
        val text = serializeAccountStats(doc)
        assertTrue(text.length < 400_000, "file is ${text.length} bytes")
        val after = mergeAccountStats(listOf(parseAccountStats(text, "laptop01")!!))
        assertEquals(expected, after.dwellMs)
        assertEquals(before.byWeekday, after.byWeekday)
        assertEquals(before.activeDays, after.activeDays)
        assertEquals(1500L, after.strokes)
    }

    private fun pageStats(created: String, dwell: Long, days: List<String> = emptyList(), accounted: Long? = null): JsonValue.Obj {
        val obj = jsonObject(
            "createdAt" to jsonString(created),
            "firstOpenedAt" to jsonString(created),
            "dwellMs" to jsonNumber(dwell.toDouble()),
            "dwellByWeekday" to jsonArray(*List(7) { jsonNumber(if (it == 1) dwell.toDouble() else 0.0) }.toTypedArray()),
            "activeDays" to jsonArray(*days.map(::jsonString).toTypedArray()),
            "document" to jsonObject("wordsAdded" to jsonNumber(40.0)),
        )
        if (accounted != null) obj.put("accounted", jsonObject("t" to jsonNumber(accounted.toDouble())))
        return obj
    }

    @Test
    fun theBaselineCountsSharedHistoryOnce() {
        val own = pageStats("2026-10-01T10:00:00.000Z", 600_000, listOf("2026-10-05"))
        val laptop = emptyAccountStats("laptop01", "desktop").also { it.base = buildAccountBaseline(listOf("Mathe/A.md" to own), at("2026-12-01")) }
        val inherited = pageStats("2026-10-01T10:00:00.000Z", 720_000, listOf("2026-10-05"))
        val tablet = emptyAccountStats("tablet01", "tablet").also { it.base = buildAccountBaseline(listOf("Mathe/A.md" to inherited), at("2026-12-03"), wordsFromDocument = true) }
        val totals = mergeAccountStats(listOf(laptop, tablet).map(::roundTrip))
        assertEquals(720_000L, totals.dwellMs, "one copy of the shared history, the largest")
        assertEquals(1L, totals.opensByDay["2026-10-05"])
        assertEquals(40L, totals.wordsTyped, "the tablet's words came from the words added between saves")
        // A stamped record: only the part up to the stamp is history.
        val stamped = stampAccounted(pageStats("2026-11-01T10:00:00.000Z", 100_000), false)
        assertEquals(100_000.0, stamped.obj("accounted")!!.double("t"))
        stamped.put("dwellMs", jsonNumber(250_000.0))
        assertEquals(100_000L, buildAccountBaseline(listOf("B.md" to stamped), at("2026-12-05")).notes.getValue("B.md").counters[0])
        // A note created after booking started (zero stamp) brings no history along.
        assertTrue(buildAccountBaseline(listOf("C.md" to pageStats("2026-12-02T10:00:00.000Z", 60_000, accounted = 0)), at("2026-12-05")).notes.isEmpty())
    }

    private fun vault() = DirectoryVault(Files.createTempDirectory("fanotes-account-stats-"))

    @Test
    fun migrationIsIdempotentAndAReinstallDoesNotCountTwice() {
        val io = vault()
        val legacy = listOf("Mathe/A.md" to pageStats("2026-10-01T10:00:00.000Z", 300_000, listOf("2026-10-02")))
        var clock = at("2026-12-01")
        val first = AccountStatsRecorder(io, "tablet01", "tablet", { clock }, { zone })
        first.canCreate = true
        first.migrate({ legacy }, true)
        first.migrate({ legacy }, true)
        assertEquals(300_000L, first.totals(false).dwellMs)
        // The app restarts (same id): a second recorder finds the baseline and adds nothing.
        val second = AccountStatsRecorder(io, "tablet01", "tablet", { clock }, { zone })
        second.canCreate = true
        second.migrate({ legacy }, true)
        second.record(AccountActivity("Mathe/A.md", dwellMs = 60_000, opened = true))
        clock += 1000
        assertTrue(second.flush())
        assertTrue(second.flush())
        assertEquals(360_000L, AccountStatsRecorder(io, "tablet01", "tablet", { clock }, { zone }).totals(false).dwellMs)
        // Reinstalled: a new id, the old file still there.
        val reinstall = AccountStatsRecorder(io, "tablet02", "tablet", { clock }, { zone })
        reinstall.canCreate = true
        reinstall.migrate({ legacy }, true)
        assertEquals(2, reinstall.snapshot().size)
        assertEquals(360_000L, reinstall.totals(false).dwellMs)
        assertEquals(0L, reinstall.totals(true).dwellMs - reinstall.totals(true).notes.values.sumOf { it[0] }, "this device alone")
    }

    @Test
    fun noOwnFileBeforeTheFirstSyncCycleAndNothingIsLost() {
        val io = vault()
        val recorder = AccountStatsRecorder(io, "phone001", "phone", { at("2026-12-01") }, { zone })
        recorder.record(AccountActivity("Mathe/B.md", dwellMs = 45_000, opened = true))
        assertFalse(recorder.flush(), "waits: the account may already hold this device's file")
        assertFalse(io.exists(accountStatsPath("phone001")))
        assertEquals(45_000L, recorder.totals(false).dwellMs)
        val earlier = emptyAccountStats("phone001", "phone")
        record(earlier, "Mathe/B.md", "2026-11-01", dwell = 15_000)
        io.write(accountStatsPath("phone001"), serializeAccountStats(earlier).encodeToByteArray())
        assertTrue(recorder.flush(), "an own file exists now: continued, not replaced")
        assertEquals(60_000L, mergeAccountStats(listOf(parseAccountStats(io.read(accountStatsPath("phone001"))!!.decodeToString())!!)).dwellMs)
    }

    @Test
    fun mayCreateFollowsTheSyncState() {
        val account = SyncAccount("ada", "acc", "dev")
        assertTrue(AccountStatsRecorder.mayCreate(SyncPublicState(status = SyncStatus.SIGNED_OUT), null))
        assertFalse(AccountStatsRecorder.mayCreate(SyncPublicState(status = SyncStatus.SYNCING, account = account, lastSyncAt = "a"), "a"))
        assertTrue(AccountStatsRecorder.mayCreate(SyncPublicState(status = SyncStatus.IDLE, account = account, lastSyncAt = "b"), "a"))
        assertTrue(AccountStatsRecorder.mayCreate(SyncPublicState(status = SyncStatus.IDLE, account = account, foreignVault = "Ada"), null), "held notes are not uploaded: the file stays local")
        assertTrue(AccountStatsRecorder.newDeviceId().matches(Regex("^[0-9a-z]{10}$")))
    }

    @Test
    fun writesTheSameBytesAsTheDesktop() {
        // fanotes/src/lib/accountStats.ts for the same steps (TZ=UTC): see check-account-stats.mjs.
        val desktop = """{"format":"fanotes-account-stats","v":1,"device":"laptop01","kind":"desktop","updatedAt":"2026-12-01T10:00:00.000Z","days":{"2026-12-01":{"t":61000,"w":3,"o":1}},"months":{"2024-10":{"t":5000,"o":1,"wd":[0,0,5000,0,0,0,0],"a":1}},"notes":{"Mathe/A.md":{"t":66000,"o":2,"d":"2026-12-01","w":3}},"other":{},"moves":[["Mathe/Alt.md","Mathe/A.md","2026-11-30"]],"base":{"at":"2026-12-01T09:00:00.000Z","from":"desktop-page-stats","notes":{"Mathe/A.md":{"t":1000,"l":"x|y","wd":[0,0,1000,0,0,0,0]}},"days":{"2026-10-02":1},"other":{}}}""" + "\n"
        val parsed = assertNotNull(parseAccountStats(desktop, "laptop01"))
        assertEquals(desktop, serializeAccountStats(parsed), "a desktop file is written back unchanged")
        val totals = mergeAccountStats(listOf(parsed))
        assertEquals(67_000L, totals.dwellMs)
        assertEquals(3L, totals.wordsTyped)
        assertEquals(listOf("2024-10-01", "2026-10-02", "2026-12-01"), totals.activeDays)

        val doc = emptyAccountStats("laptop01", "desktop", at("2026-12-01"))
        recordAccountActivity(doc, AccountActivity("Mathe/Alt.md", dwellMs = 5000), at("2024-10-01"), zone)
        recordAccountMove(doc, "Mathe/Alt.md", "Mathe/A.md", at("2026-11-30"), zone)
        recordAccountActivity(doc, AccountActivity("Mathe/A.md", dwellMs = 61_000, wordsTyped = 3, opened = true), at("2026-12-01"), zone)
        compactAccountStats(doc, at("2026-12-01", 12), zone)
        val legacy = jsonObject(
            "createdAt" to jsonString("x"),
            "firstOpenedAt" to jsonString("y"),
            "dwellMs" to jsonNumber(1000.0),
            "dwellByWeekday" to jsonArray(*listOf(0.0, 0.0, 1000.0, 0.0, 0.0, 0.0, 0.0).map(::jsonNumber).toTypedArray()),
            "activeDays" to jsonArray(jsonString("2026-10-02")),
        )
        doc.base = buildAccountBaseline(listOf("Mathe/A.md" to legacy), at("2026-12-01", 9), from = "desktop-page-stats")
        doc.updatedAt = jsIsoString(at("2026-12-01"))
        assertEquals(desktop, serializeAccountStats(doc), "the tablet and Kanti+ write what the desktop writes")
    }
}
