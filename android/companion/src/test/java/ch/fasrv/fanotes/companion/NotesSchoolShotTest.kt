package ch.fasrv.fanotes.companion

import android.app.Application
import org.junit.Test
import org.robolectric.annotation.Config

/** Notizen (library) and Schule (overview) on the demo week; see [RedesignShotBase]. */
abstract class NotesSchoolShotBase(suffix: String) : RedesignShotBase(suffix) {
    @Test fun notes() = shot("notizen", dark = false) { it.selectNav("notes") }
    @Test fun notesDark() = shot("notizen", dark = true) { it.selectNav("notes") }
    @Test fun notesLarge() = shot("notizen", dark = false, fontScale = 1.3f) { it.selectNav("notes") }
    @Test fun school() = shot("schule", dark = false) { it.selectNav("school") }
    @Test fun schoolDark() = shot("schule", dark = true) { it.selectNav("school") }
    @Test fun schoolLarge() = shot("schule", dark = false, fontScale = 1.3f) { it.selectNav("school") }
}

@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h879dp-xhdpi")
class NotesSchoolShotTest : NotesSchoolShotBase("")

@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h2400dp-xhdpi")
class NotesSchoolShotFullTest : NotesSchoolShotBase("-full")

@Config(sdk = [34], application = Application::class, qualifiers = "w360dp-h780dp-xhdpi")
class NotesSchoolShotSmallTest : NotesSchoolShotBase("-small")
