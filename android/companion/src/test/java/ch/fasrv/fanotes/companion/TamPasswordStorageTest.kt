package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.TAM_PASSWORD_UNCLEAR_MAX
import ch.fasrv.fanotes.schulnetz.TamPasswordOutcome
import ch.fasrv.fanotes.schulnetz.tamPasswordAttemptAllowed
import ch.fasrv.fanotes.schulnetz.slotKey
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import java.time.Duration
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Every way the saved TAM password is kept and deleted, with a made-up account. Robolectric has no Android
 * keystore, so the sealed file uses a plain AES key here (ConnectionSecrets.testKey).
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class TamPasswordStorageTest {
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val key: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val user = "demo.student"
    private val password = "made-up-Pa55\"word"

    @Before fun install() {
        AppLanguage.install(app)
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        ConnectionSecrets.testKey = { key }
        SecondSchool.install(app)
    }

    @After fun reset() {
        ConnectionSecrets.testKey = null
        SchulnetzLoginBridge.takeTamCredential()
    }

    private fun graph() = CompanionGraph(app).also { graph ->
        graph.commuteRequestsAllowed = false
        val until = System.currentTimeMillis() + 20_000
        while (!graph.snapshotReady.value && System.currentTimeMillis() < until) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
    }

    private fun tbz(graph: CompanionGraph) = graph.sessionFor(SecondSchool.SLOT)

    private fun unclear(): Int = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
        .getInt(slotKey(SecondSchool.SLOT, CompanionGraph.TAM_PASSWORD_UNCLEAR_PREF), 0)

    /** A password-form sign-in where the user tapped "Save password". */
    private fun saved(graph: CompanionGraph): CompanionGraph.SchoolSession {
        val session = tbz(graph)
        session.finishTamLogin(true, "", "form", emptyList(), TamCredential(user, password, save = true))
        assertTrue(session.tamPasswordSaved())
        assertEquals(user, session.tamSavedUser())
        return session
    }

    @Test fun savingKeepsThePasswordSealedNotInPlainText() {
        val session = saved(graph())
        val file = slotFile(app, SecondSchool.SLOT, "connection-secrets.bin")
        assertTrue(file.isFile)
        val bytes = file.readBytes().decodeToString(throwOnInvalidSequence = false)
        assertFalse(bytes.contains(password))
        assertFalse(bytes.contains(user))
        // The primary (Schulnetz) connection keeps none.
        assertFalse(graph().sessionFor(ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT).tamPasswordSaved())
        assertTrue(session.tamPasswordSaved())
    }

    @Test fun notNowDeletesAKeptPassword() {
        val session = saved(graph())
        session.finishTamLogin(true, "", "form", emptyList(), TamCredential("other.student", "", save = false))
        assertFalse(session.tamPasswordSaved())
    }

    @Test fun aCentralOrMicrosoftSignInDeletesIt() {
        val graph = graph()
        val session = saved(graph)
        session.finishTamLogin(true, "", "oidc", listOf("idp.example.ch"))
        assertFalse(session.tamPasswordSaved())
        saved(graph).finishTamLogin(true, "", "azure", emptyList())
        assertFalse(session.tamPasswordSaved())
    }

    @Test fun aFormSignInWithoutACaptureKeepsTheOldOne() {
        val session = saved(graph())
        session.finishTamLogin(true, "", "form", emptyList(), null)
        assertTrue(session.tamPasswordSaved())
    }

    @Test fun disconnectingDeletesIt() {
        val session = saved(graph())
        session.disconnectSchool()
        assertFalse(session.tamPasswordSaved())
    }

    @Test fun theSettingsButtonDeletesIt() {
        val session = saved(graph())
        assertTrue(session.forgetTamPassword("user"))
        assertFalse(session.tamPasswordSaved())
    }

    @Test fun deletingTheAccountDeletesIt() {
        val session = saved(graph())
        session.forgetSchoolOfDeletedAccount()
        assertFalse(session.tamPasswordSaved())
    }

    @Test fun removingTheConnectionDeletesTheWholeSealedFile() {
        val session = saved(graph())
        val file = slotFile(app, SecondSchool.SLOT, "connection-secrets.bin")
        val leftover = java.io.File(file.parentFile, file.name + ".unreadable").apply { writeBytes(byteArrayOf(1, 2, 3)) }
        session.wipeStorage()
        assertFalse(file.exists())
        assertFalse(leftover.exists())
        assertFalse(session.tamPasswordSaved())
    }

    @Test fun aRefusedPasswordIsDeletedAndTheUserAsked() {
        val session = saved(graph())
        session.settleTamPasswordAnswer(TamPasswordOutcome.REJECTED, sent = true, unclear = 0)
        assertFalse(session.tamPasswordSaved())
        assertTrue(session.link.value.needsReauth)
    }

    @Test fun aCaptchaAfterASentPasswordStopsTheTries() {
        val session = saved(graph())
        session.settleTamPasswordAnswer(TamPasswordOutcome.INTERACTIVE, sent = true, unclear = 0)
        assertEquals(TAM_PASSWORD_UNCLEAR_MAX, unclear())
        assertFalse(tamPasswordAttemptAllowed(session.tamPasswordSaved(), unclear()))
        assertTrue(session.link.value.needsReauth)
        // The user's next sign-in allows tries again.
        session.finishTamLogin(true, "", "form", emptyList(), TamCredential(user, password, save = true))
        assertEquals(0, unclear())
    }

    @Test fun unclearAnswersCountOnlyWhenTheFormWentOut() {
        val session = saved(graph())
        session.settleTamPasswordAnswer(TamPasswordOutcome.UNSETTLED, sent = false, unclear = 0)
        assertEquals(0, unclear())
        session.settleTamPasswordAnswer(TamPasswordOutcome.FAILED, sent = true, unclear = 0)
        assertEquals(1, unclear())
        session.settleTamPasswordAnswer(TamPasswordOutcome.UNSETTLED, sent = true, unclear = 1)
        assertEquals(2, unclear())
        assertFalse(tamPasswordAttemptAllowed(session.tamPasswordSaved(), unclear()))
        assertTrue(session.tamPasswordSaved())
    }

    @Test fun aDeleteTheKeystoreRefusesLeavesThePasswordUnused() {
        val session = saved(graph())
        ConnectionSecrets.testKey = { throw java.security.KeyStoreException("refused") }
        assertFalse(session.forgetTamPassword("user"))
        assertEquals(TAM_PASSWORD_UNCLEAR_MAX, unclear())
        ConnectionSecrets.testKey = { key }
        // Still on disk, but never sent until the user signs in again.
        assertTrue(session.tamPasswordSaved())
        assertFalse(tamPasswordAttemptAllowed(session.tamPasswordSaved(), unclear()))
    }

    @Test fun aHandedOverPasswordIsTakenOnceAndDroppedWhenNobodyTakesIt() {
        val credential = TamCredential(user, password, save = true)
        SchulnetzLoginBridge.handOver(credential)
        assertSame(credential, SchulnetzLoginBridge.takeTamCredential())
        assertNull(SchulnetzLoginBridge.takeTamCredential())
        SchulnetzLoginBridge.handOver(credential)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(SchulnetzLoginBridge.TAM_CREDENTIAL_KEEP_MS + 1))
        assertNull(SchulnetzLoginBridge.takeTamCredential())
    }
}
