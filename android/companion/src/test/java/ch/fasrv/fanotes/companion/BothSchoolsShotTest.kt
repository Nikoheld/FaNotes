package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import org.junit.Before
import org.junit.Test
import org.robolectric.annotation.Config

/** Screenshots with two schools shown together. Run with android/scripts/redesign-shots.sh <out> --tests '*BothSchoolsShot*'. */
abstract class BothSchoolsShotBase(suffix: String) : RedesignShotBase(suffix) {
    @Before fun twoSchools() = SecondSchool.install(ApplicationProvider.getApplicationContext<Application>())

    @Test fun planer() = shot("both-planer", dark = false) { it.openPlanner() }
    @Test fun noten() = shot("both-noten", dark = true) { it.selectNav("school"); it.navigate(Page.Grades) }
    /** One average over both schools, the second one a Berufsmaturität. */
    @Test fun notenTogether() = shot("both-noten-one", dark = false) {
        it.choosePromotionRule("bbbbbb02", ch.fasrv.fanotes.schulnetz.PromotionRule.BM); it.chooseOneAverage(true)
        it.selectNav("school"); it.navigate(Page.Grades)
    }
    @Test fun notenBm() = shot("both-noten-bm", dark = false) {
        it.choosePromotionRule("bbbbbb02", ch.fasrv.fanotes.schulnetz.PromotionRule.BM)
        it.selectNav("school"); it.navigate(Page.Grades)
    }
    @Test fun schule() = shot("both-schule", dark = false) { it.selectNav("school") }
    @Test fun heute() = shot("both-heute", dark = false) { it.selectNav("today") }
    @Test fun verbindungen() = shot("both-verbindungen", dark = false) { it.navigate(Page.Connections) }
    @Test fun notenLarge() = shot("both-noten", dark = false, fontScale = 1.3f) { it.selectNav("school"); it.navigate(Page.Grades) }
}

@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h2000dp-xhdpi")
class BothSchoolsShotTest : BothSchoolsShotBase("")
