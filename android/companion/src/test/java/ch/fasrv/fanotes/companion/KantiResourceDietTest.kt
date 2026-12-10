package ch.fasrv.fanotes.companion

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The Kanti+ APK leaves out :core's tablet-only Java resources (spell dictionaries, the tablet's UI catalogs; see the
 * `packaging` excludes in companion/build.gradle.kts). That is only safe while nothing Kanti+ runs loads them: a load
 * would find no resource at run time. This fails when Kanti+ code, or :core code outside the loaders themselves, starts
 * calling a loader of those files; then drop the matching exclude.
 */
class KantiResourceDietTest {
    private val loaders = listOf("loadBundledSpelling", "SpellingDictionaries(", "loadCatalogResource", "loadEnglishCatalogResource", "\"templates.")

    /** The files that define the loaders (and call each other). */
    private val definitions = setOf("Spelling.kt", "UiLanguage.kt")

    private fun sources(dir: String) = File(dir).walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()

    @Test fun kantiNeverLoadsTabletOnlyResources() {
        val kanti = sources("src/main/java")
        val core = sources("../core/src/main/kotlin").filter { it.name !in definitions }
        assertTrue("Kanti+ sources found", kanti.size > 50)
        assertTrue("core sources found", core.size > 50)
        val hits = (kanti + core).flatMap { file ->
            file.readLines().withIndex().filter { (_, line) ->
                val code = line.substringBefore("//")
                loaders.any { it in code } && !code.trimStart().startsWith("*")
            }.map { (index, line) -> "${file.path}:${index + 1}: ${line.trim()}" }
        }
        assertTrue("Kanti+ excludes these resources from its APK, but code it ships loads them:\n" + hits.joinToString("\n"), hits.isEmpty())
    }

    @Test fun excludesAreStillDeclared() {
        val gradle = File("build.gradle.kts").readText()
        listOf("/spell/*.words", "/spell/*.bloom", "/en.json").forEach { assertTrue("exclude $it", it in gradle) }
    }
}
