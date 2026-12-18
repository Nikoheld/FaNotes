plugins {
    id("org.jetbrains.kotlin.jvm")
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

sourceSets {
    main {
        resources.srcDir("../../fanotes/resources/i18n")
    }
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("org.jsoup:jsoup:1.18.3")
    // The sync transport of both apps lives here so it is tested on the JVM (OkHttpSyncTransportTest).
    // OkHttp's own Kotlin 1.8 stdlib requests are left out: the Kotlin plugin provides the stdlib, and every extra
    // POM fetched from Maven Central is one more chance of a 429 on CI.
    implementation("com.squareup.okhttp3:okhttp:4.12.0") { exclude(group = "org.jetbrains.kotlin") }
    testImplementation(kotlin("test"))
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0") { exclude(group = "org.jetbrains.kotlin") }
}

tasks.test {
    useJUnitPlatform()
    // The note-integrity tests build files past the 32 Mi-char famd cap on purpose; the default 512 MB test
    // heap left them at the edge and CI failed with OutOfMemoryError on some runs.
    maxHeapSize = "2g"
    // The tests create vaults and work folders with createTempDirectory and leave them behind (up to 51 MB each, some
    // 800 filled /tmp on the build host). They go into the build folder, emptied before and after every run.
    val testTmp = layout.buildDirectory.dir("tmp/test-files").get().asFile
    doFirst {
        testTmp.deleteRecursively()
        testTmp.mkdirs()
        systemProperty("java.io.tmpdir", testTmp.absolutePath)
    }
    doLast { testTmp.deleteRecursively() }
}
