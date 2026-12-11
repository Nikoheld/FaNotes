package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.gradeTargetId
import org.junit.Test
import org.robolectric.annotation.Config
import android.app.Application

/**
 * Screenshots of the redesigned school pages: Noten, Noten Fach, Absenzen, Mensa and Pendeln, light and dark, and the
 * small canvas at font scale 1.3. Run with android/scripts/redesign-shots.sh <out> --tests '*SchoolPagesShot*'.
 */
abstract class SchoolPagesShotBase(suffix: String) : RedesignShotBase(suffix) {
    /** The newest Mathematik mark counts as new, like after a push: it gets the "neu" tag and the hero chip. */
    private fun markNew(m: CompanionModel) { m.highlightIds = m.snapshot.grades.filter { it.id == "g-Ma-4" }.map(::gradeTargetId).toSet() }
    private val noten: (CompanionModel) -> Unit = { it.selectNav("school"); it.navigate(Page.Grades); markNew(it) }
    private val fach: (CompanionModel) -> Unit = { it.selectNav("school"); it.focusCourseId = "c-Ma"; it.navigate(Page.Course) }
    private val absenzen: (CompanionModel) -> Unit = { it.selectNav("school"); it.navigate(Page.Absences) }
    private val mensa: (CompanionModel) -> Unit = { it.selectNav("school"); it.navigate(Page.Mensa) }
    private val pendeln: (CompanionModel) -> Unit = { it.openCommuteDetail("r-home") }

    @Test fun notenLight() = shot("noten", dark = false, setup = noten)
    @Test fun notenDark() = shot("noten", dark = true, setup = noten)
    @Test fun notenLarge() = shot("noten", dark = false, fontScale = 1.3f, setup = noten)
    @Test fun fachLight() = shot("noten-fach", dark = false, setup = fach)
    @Test fun fachDark() = shot("noten-fach", dark = true, setup = fach)
    @Test fun fachLarge() = shot("noten-fach", dark = false, fontScale = 1.3f, setup = fach)
    @Test fun absenzenLight() = shot("absenzen", dark = false, setup = absenzen)
    @Test fun absenzenDark() = shot("absenzen", dark = true, setup = absenzen)
    @Test fun absenzenLarge() = shot("absenzen", dark = false, fontScale = 1.3f, setup = absenzen)
    @Test fun mensaLight() = shot("mensa", dark = false, setup = mensa)
    @Test fun mensaDark() = shot("mensa", dark = true, setup = mensa)
    @Test fun mensaLarge() = shot("mensa", dark = false, fontScale = 1.3f, setup = mensa)
    @Test fun pendelnLight() = shot("pendeln", dark = false, setup = pendeln)
    @Test fun pendelnDark() = shot("pendeln", dark = true, setup = pendeln)
    @Test fun pendelnLarge() = shot("pendeln", dark = false, fontScale = 1.3f, setup = pendeln)
}

@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h879dp-xhdpi")
class SchoolPagesShotTest : SchoolPagesShotBase("")

@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h2400dp-xhdpi")
class SchoolPagesShotFullTest : SchoolPagesShotBase("-full")

@Config(sdk = [34], application = Application::class, qualifiers = "w360dp-h780dp-xhdpi")
class SchoolPagesShotSmallTest : SchoolPagesShotBase("-small")
