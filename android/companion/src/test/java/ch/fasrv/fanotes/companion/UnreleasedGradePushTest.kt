package ch.fasrv.fanotes.companion

import android.app.Application
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.NotifyPrefs
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.SchoolGrade
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.UnreleasedGrade
import ch.fasrv.fanotes.schulnetz.changeFromPayload
import ch.fasrv.fanotes.schulnetz.linkedChange
import ch.fasrv.fanotes.schulnetz.notifyLinkOf
import ch.fasrv.fanotes.schulnetz.routeNotify
import ch.fasrv.fanotes.schulnetz.slotKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The notice for a grade that is entered but not released yet: one notification for the same star seen by the server and the phone, and the tap. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class UnreleasedGradePushTest {
    private fun setUp(): Application {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        CompanionAlerts.ensureChannels(app)
        return app
    }

    private fun posted(app: Application) = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications

    private val id = "unreleased:Gesch 2.2 (GF):2026-11-12:Referat:1"
    // The phone builds "<course> · <title>", the server the same text; the ids are what must match.
    private val fromPhone = linkedChange(id, "grade", "Note eingetragen", "Gesch 2.2 (GF) Geschichte · Referat: noch nicht freigegeben", targetId = "", courseId = "Gesch 2.2 (GF)", date = "2026-11-12")
    private val fromServer = fromPhone.copy(body = "Geschichte · Referat: noch nicht freigegeben")

    @Test fun theSameStarFromTheServerPushAndThePhoneIsOneNotification() {
        val app = setUp()
        CompanionAlerts.showAll(app, listOf(fromServer))
        CompanionAlerts.showAll(app, listOf(fromPhone))
        CompanionAlerts.show(app, fromServer)
        val shown = posted(app)
        assertEquals(1, shown.size)
        assertEquals("Note eingetragen", shadowOf(shown.single()).contentTitle.toString())
        assertEquals("schulnetz-grade", shown.single().channelId)
    }

    @Test fun theGradeSettingOffSilencesIt() {
        val app = setUp()
        app.getSharedPreferences(NotifyPrefs.FILE, android.content.Context.MODE_PRIVATE).edit()
            .putBoolean(slotKey(PRIMARY_SLOT, NotifyPrefs.GRADES), false).putBoolean(slotKey(PRIMARY_SLOT, NotifyPrefs.GRADE_NEW), false).commit()
        CompanionAlerts.showAll(app, listOf(fromPhone))
        assertEquals(0, posted(app).size)
    }

    @Test fun theTapOpensTheCourseInNoten() {
        val app = setUp()
        CompanionAlerts.showAll(app, listOf(fromServer))
        val intent = shadowOf(posted(app).single().contentIntent).savedIntent
        val change = changeFromPayload(intent.getStringExtra(CompanionAlerts.EXTRA_PAYLOAD).orEmpty())
        assertNotNull(change)
        val link = notifyLinkOf(change!!)
        assertEquals("unreleased", link.kind)
        // The grades of the Kurs/Durchschnitt page carry the first word as their course id: the tap finds them by it.
        val grade = SchoolGrade("g1", "Gesch 2.2 (GF) Geschichte", "Gesch", "Geschichte", "Test A", "2026-10-02", 5.0, 1.0, true, 5.0, "")
        val snapshot = SchulnetzSnapshot(grades = listOf(grade), unreleasedGrades = listOf(UnreleasedGrade("Gesch 2.2 (GF)", "Gesch 2.2 (GF) Geschichte", "Referat", "2026-11-12")))
        val route = routeNotify(link, snapshot)
        assertEquals("Noten", route.tab)
        assertEquals("Gesch", route.courseId)
    }
}
