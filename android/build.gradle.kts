plugins {
    id("com.android.application") version "9.4.0" apply false
    id("org.jetbrains.kotlin.jvm") version "2.2.10" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10" apply false
    id("com.google.gms.google-services") version "4.4.2" apply false
}

// CI turns on Gradle's build cache (the CI gradle.properties in .github/workflows/android-*.yml). Test results are
// never taken from it: several tests read files Gradle does not track as inputs (the desktop fixtures, en.json,
// App.tsx, the sync server for CrossClientSyncTest), so a cached pass could hide a regression. Every test runs.
// Local runs only: FANOTES_TEST_NOSYNC names a small library that lets fsync and fdatasync return at once in the test
// process and the programs it starts. Never set it in a GitHub workflow or a release build. Before a release, the tests
// about saving, crash and recovery run once without it.
subprojects {
    val noSync = providers.environmentVariable("FANOTES_TEST_NOSYNC").orNull
        ?.takeIf { it.isNotBlank() }?.let { rootProject.file(it) }?.takeIf { it.isFile }
    tasks.withType<Test>().configureEach {
        if (noSync != null) {
            val preloaded = environment["LD_PRELOAD"]?.toString().orEmpty()
            environment("LD_PRELOAD", listOf(preloaded, noSync.absolutePath).filter { it.isNotEmpty() }.joinToString(":"))
            // With and without are not the same run: a later run without the library is never "up to date".
            inputs.property("testNoSync", noSync.absolutePath)
            doFirst { logger.quiet("$path: tests run WITHOUT waiting for the disk (FANOTES_TEST_NOSYNC)") }
        }
        outputs.doNotCacheIf("tests read files outside their declared inputs and must always run") { true }
        // The reason of a failure belongs in the CI log: some happen on a loaded runner only.
        testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
    }
}
