plugins {
    id("com.android.application") version "9.4.0" apply false
    id("org.jetbrains.kotlin.jvm") version "2.2.10" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10" apply false
    id("com.google.gms.google-services") version "4.4.2" apply false
}

// CI turns on Gradle's build cache (the CI gradle.properties in .github/workflows/android-*.yml). Test results are
// never taken from it: several tests read files Gradle does not track as inputs (the desktop fixtures, en.json,
// App.tsx, the sync server for CrossClientSyncTest), so a cached pass could hide a regression. Every test runs.
subprojects {
    tasks.withType<Test>().configureEach {
        outputs.doNotCacheIf("tests read files outside their declared inputs and must always run") { true }
        // The reason of a failure belongs in the CI log: some happen on a loaded runner only.
        testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
    }
}
