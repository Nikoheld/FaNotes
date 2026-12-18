package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.AKSA_SCHULNETZ_BASE
import ch.fasrv.fanotes.schulnetz.KnownSchool
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Onboarding: the school is chosen before signing in. AKSA stays the default. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
class OnboardingSchoolTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val app get() = ApplicationProvider.getApplicationContext<Application>()

    @Before fun language() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
    }

    private class Picker {
        var school by mutableStateOf(KnownSchool.DEFAULT.code)
        var provider by mutableStateOf(SchoolProvider.SCHULNETZ)
        var address by mutableStateOf("")
    }

    private fun show(p: Picker) = rule.setContent {
        CompanionTheme(themeId = "system", systemDark = false) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Column { SchoolPicker(p.school, { p.school = it }, p.provider, { p.provider = it }, p.address, { p.address = it }) }
            }
        }
    }

    @Test fun aksaIsChosenUntilAnotherSchoolIsPicked() {
        val p = Picker()
        show(p)
        rule.onNodeWithText("AKSA").assertIsSelected()
        rule.onNodeWithText("Alte Kantonsschule Aarau · Schulnetz").assertIsDisplayed()
        rule.onNodeWithText("TBZ").performClick()
        assertEquals("TBZ", p.school)
        rule.onNodeWithText("Technische Berufsschule Zürich · TAM intranet").assertIsDisplayed()
        rule.onNodeWithText("BMZ").performClick()
        rule.onNodeWithText("Berufsmaturitätsschule Zürich · TAM intranet").assertIsDisplayed()
    }

    @Test fun anotherSchoolIsEnteredByAddressOnEitherPlatform() {
        val p = Picker()
        show(p)
        rule.onNodeWithText(t(R.string.onboarding_school_other)).performClick()
        rule.onNodeWithText(t(R.string.connection_address_schulnetz_hint)).assertIsDisplayed()
        rule.onNodeWithText(t(R.string.connection_provider_tam)).performClick()
        assertEquals(SchoolProvider.TAM, p.provider)
        rule.onNodeWithText(t(R.string.connection_address_tam_hint)).assertIsDisplayed()
    }

    @Test fun aCancelledFirstTamSignInLeavesTheDefaultSchoolBehind() {
        androidx.work.testing.WorkManagerTestInitHelper.initializeTestWorkManager(app,
            androidx.work.Configuration.Builder().setExecutor(androidx.work.testing.SynchronousExecutor()).build())
        val graph = CompanionGraph(app).also { it.commuteRequestsAllowed = false }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(graph.connections.value.connections.isEmpty())
        val session = graph.beginConnection(KnownSchool.TBZ.provider, KnownSchool.TBZ.baseUrl)
        assertEquals(SchoolProvider.TAM, graph.current().connection.provider)
        // The sign-in was cancelled: the next one (AKSA, the default) must not go to the TAM school.
        graph.discardPending(session)
        assertEquals(SchoolProvider.SCHULNETZ, graph.current().connection.provider)
        assertEquals(AKSA_SCHULNETZ_BASE, graph.baseUrl())
        assertTrue(graph.connections.value.connections.isEmpty())
    }

    /** The real onboarding on a fresh install: the school page offers AKSA (chosen), BMZ, TBZ and other. PNG with KANTI_SHOT_DIR. */
    @Test fun aFreshInstallPicksTheSchoolOnTheSecondPage() {
        androidx.work.testing.WorkManagerTestInitHelper.initializeTestWorkManager(app,
            androidx.work.Configuration.Builder().setExecutor(androidx.work.testing.SynchronousExecutor()).build())
        val graph = CompanionGraph(app).also { it.commuteRequestsAllowed = false }
        val model = CompanionModel(graph)
        assertTrue(model.onboardingActive)
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { OnboardingScreen(model) }
            }
        }
        rule.onNodeWithText(t(R.string.onboarding_next)).performClick()
        rule.waitForIdle()
        rule.onNodeWithText(t(R.string.onboarding_school_title)).assertIsDisplayed()
        rule.onNodeWithText("AKSA").assertIsSelected()
        rule.onNodeWithText(t(R.string.onboarding_connect_school, "AKSA")).assertIsDisplayed()
        rule.onNodeWithText("TBZ").performClick()
        rule.onNodeWithText(t(R.string.onboarding_connect_school, "TBZ")).assertIsDisplayed()
        rule.onNodeWithText("AKSA").performClick()
        val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
        if (out.isNotBlank()) {
            val bitmap = rule.onRoot().captureToImage().asAndroidBitmap()
            java.io.File(out).mkdirs()
            java.io.File(out, "onboarding-school.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
