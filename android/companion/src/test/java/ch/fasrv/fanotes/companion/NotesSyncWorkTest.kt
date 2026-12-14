package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.NetworkType
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

/** Kanti+ syncs notes in the background like the tablet app: a few times a day with a network, while signed in. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class NotesSyncWorkTest {
    @Test
    fun theJobRunsAFewTimesADayWithANetworkAndNotOnALowBattery() {
        val spec = NotesSyncWork.request().workSpec
        assertEquals(TimeUnit.HOURS.toMillis(4), spec.intervalDuration)
        assertEquals("room to run together with other jobs", TimeUnit.HOURS.toMillis(2), spec.flexDuration)
        assertEquals(TimeUnit.HOURS.toMillis(12), NotesSyncWork.request(ch.fasrv.fanotes.schulnetz.BackgroundMode.SAVER).workSpec.intervalDuration)
        assertEquals(true, spec.constraints.requiresBatteryNotLow())
        assertEquals(NetworkType.CONNECTED, spec.constraints.requiredNetworkType)
        assertEquals(NotesSyncWorker::class.java.name, spec.workerClassName)
    }

    @Test
    fun anUnfinishedUploadContinuesInAOneTimeJobWithANetwork() {
        val spec = NotesSyncWork.continueRequest().workSpec
        assertEquals(false, spec.isPeriodic)
        assertEquals(NetworkType.CONNECTED, spec.constraints.requiredNetworkType)
        assertEquals(NotesSyncWorker::class.java.name, spec.workerClassName)
    }

    /** What the user just added or wrote does not wait for the periodic job, also on a low battery. */
    @Test
    fun unsyncedEditsStillGoUpAtOnce() {
        val spec = NotesSyncWork.uploadRequest(34).workSpec
        assertEquals(true, spec.expedited)
        assertEquals(0L, spec.initialDelay)
        assertEquals(false, spec.constraints.requiresBatteryNotLow())
    }

    @Test
    fun signingInSchedulesAndOnlyASignOutSeenHereCancels() {
        assertEquals(NotesSyncWork.Action.SCHEDULE, NotesSyncWork.action(signedIn = true, seenSignedIn = false))
        assertEquals(NotesSyncWork.Action.SCHEDULE, NotesSyncWork.action(signedIn = true, seenSignedIn = true))
        // The process (maybe started by the job itself) has not loaded the session yet: that is no sign-out.
        assertEquals(NotesSyncWork.Action.NONE, NotesSyncWork.action(signedIn = false, seenSignedIn = false))
        assertEquals(NotesSyncWork.Action.CANCEL, NotesSyncWork.action(signedIn = false, seenSignedIn = true))
    }
}
