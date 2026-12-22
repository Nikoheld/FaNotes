package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowApplicationPackageManager

/**
 * Refuses what a phone refuses: switching a component the manifest does not declare throws. Robolectric itself takes
 * any name, which is how the crash of the icon choice went unseen. It also records how many launcher entries are left
 * after every switch.
 */
@Implements(className = "android.app.ApplicationPackageManager", isInAndroidSdk = false)
class StrictComponentShadow : ShadowApplicationPackageManager() {
    @Implementation
    override fun setComponentEnabledSetting(componentName: ComponentName, newState: Int, flags: Int) {
        val context = ApplicationProvider.getApplicationContext<Context>()
        require(componentName.className in declaredAliases(context)) { "Component class ${componentName.className} does not exist" }
        refuse?.let { if (it(componentName.className, newState)) throw SecurityException("refused") }
        super.setComponentEnabledSetting(componentName, newState, flags)
        launchersAfterEachSwitch += launcherEntries(context).size
    }

    companion object {
        val launchersAfterEachSwitch = mutableListOf<Int>()
        var refuse: ((String, Int) -> Boolean)? = null
    }
}

private fun declaredActivities(context: Context) = context.packageManager
    .getPackageInfo(context.packageName, PackageManager.GET_ACTIVITIES or PackageManager.MATCH_DISABLED_COMPONENTS)
    .activities.orEmpty()

/** The launcher aliases of the merged manifest. */
private fun declaredAliases(context: Context): List<String> =
    declaredActivities(context).filter { it.targetActivity == MainActivity::class.java.name }.map { it.name }

private fun launcherEntries(context: Context): List<String> = context.packageManager
    .queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(context.packageName), 0)
    .map { it.activityInfo.name }

/** The home screen icon choice switches the launcher aliases of the merged manifest. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, shadows = [StrictComponentShadow::class])
class LauncherIconTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()

    @Before
    fun clear() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        StrictComponentShadow.launchersAfterEachSwitch.clear()
        StrictComponentShadow.refuse = null
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    // A model's state writes leave work on the main looper. Left there, Robolectric drops it, and Compose's global
    // snapshot notifier then stays stuck: later screen tests no longer recompose.
    @After fun drain() = idle()

    private fun model(): CompanionModel {
        val graph = CompanionGraph(context)
        graph.commuteRequestsAllowed = false
        graph.markOnboardingSeen(); graph.setLocalAccess(true)
        val model = CompanionModel(graph)
        val start = System.currentTimeMillis()
        while ((!model.schoolReady || model.loading) && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        return model
    }

    /** The alias of an icon choice, found in the merged manifest by the icon it shows. */
    private fun alias(choice: String): String {
        val icon = when (choice) {
            "schule" -> R.mipmap.ic_launcher_schule
            "notiz" -> R.mipmap.ic_launcher_notiz
            else -> R.mipmap.ic_launcher
        }
        return declaredActivities(context).single { it.targetActivity != null && it.icon == icon }.name
    }

    @Test
    fun eachOfTheThreeIconsBecomesTheOneLauncherEntry() {
        assertEquals(3, declaredAliases(context).size)
        val model = model()
        for (choice in listOf("schule", "notiz", "standard", "notiz", "schule")) {
            model.chooseIcon(context, choice)
            assertEquals(listOf(alias(choice)), launcherEntries(context))
            assertEquals(choice, model.iconChoice)
            assertEquals(choice, model.graph.iconChoice())
        }
        assertTrue("a moment without a launcher entry", StrictComponentShadow.launchersAfterEachSwitch.none { it == 0 })
        assertEquals(null, model.message)
    }

    @Test
    fun aRefusedSwitchShowsAMessageAndKeepsTheOldChoice() {
        val model = model()
        model.chooseIcon(context, "schule")
        StrictComponentShadow.refuse = { name, state -> name == alias("notiz") && state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED }
        model.chooseIcon(context, "notiz")
        assertEquals(context.getString(R.string.could_not_change_icon), model.message)
        assertEquals("schule", model.iconChoice)
        assertEquals("schule", model.graph.iconChoice())
        assertEquals(listOf(alias("schule")), launcherEntries(context))
    }

    /** The crash saved the choice before the switch that never happened: the screen shows what the launcher shows. */
    @Test
    fun aSavedChoiceThatWasNeverAppliedIsNotShown() {
        CompanionGraph(context).setIconChoice("schule")
        val model = model()
        assertEquals("standard", model.iconChoice)
        assertEquals("standard", model.graph.iconChoice())
    }

    @Test
    fun theSwitchedIconIsShownAfterARestart() {
        model().chooseIcon(context, "notiz")
        assertEquals("notiz", model().iconChoice)
    }
}
