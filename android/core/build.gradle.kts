import java.util.concurrent.TimeUnit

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

    // No test may wait for ever. The limit only has to catch a hang: the longest test takes a minute on GitHub. A thread
    // of its own, because an interrupt alone does not end a wait on a socket or a child process.
    val limitMinutes = 10L
    systemProperty("junit.jupiter.execution.timeout.default", "$limitMinutes m")
    systemProperty("junit.jupiter.execution.timeout.thread.mode.default", "SEPARATE_THREAD")
    addTestListener(RunningTests(limitMinutes * 60))
}

/**
 * Names the class that is running, how long a slow one took, and, 20 s before a test runs into its limit, prints the
 * stacks of all threads of the test process (`jcmd`, part of the JDK). JUnit's limit does not count for the tests a
 * @TestFactory makes: when one is still running 20 s after the limit, the test process is ended, and the run is red.
 */
class RunningTests(private val limitSeconds: Long) : TestListener {
    private fun say(text: String) = println("[core tests] $text")

    /** The tests a @TestFactory makes stand in suites of their own, which carry the name of the class as well. */
    private fun TestDescriptor.isClass() = className != null && parent?.className == null

    @Transient @Volatile private var running: Pair<String, Long>? = null
    @Transient private var watch: Thread? = null

    override fun beforeSuite(suite: TestDescriptor) {
        if (suite.isClass()) say("${suite.className} ...")
        if (suite.parent == null) watch = Thread(::watchTests).apply { isDaemon = true; start() }
    }

    override fun afterSuite(suite: TestDescriptor, result: TestResult) {
        val seconds = (result.endTime - result.startTime) / 1000
        if (suite.isClass()) {
            if (seconds >= 5) say("${suite.className} took $seconds s, ${result.testCount} tests")
        } else if (suite.parent == null) {
            watch?.interrupt()
            say("${result.testCount} tests, ${result.failedTestCount} failed, ${result.skippedTestCount} skipped")
        }
    }

    override fun beforeTest(test: TestDescriptor) {
        running = "${test.className}.${test.name}" to System.nanoTime()
    }

    override fun afterTest(test: TestDescriptor, result: TestResult) {
        running = null
    }

    private fun watchTests() {
        var dumped: Any? = null
        try {
            while (true) {
                Thread.sleep(1_000)
                val now = running ?: continue
                val seconds = TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - now.second)
                if (seconds >= limitSeconds + 20) {
                    say("${now.first} did not end within $limitSeconds s; the test process is stopped")
                    testProcesses().forEach(ProcessHandle::destroyForcibly)
                    return
                }
                if (now === dumped || seconds < limitSeconds - 20) continue
                dumped = now
                say("${now.first} has been running for $seconds s; all threads of the test process:")
                val jcmd = File(System.getProperty("java.home"), "bin/jcmd").path
                testProcesses().forEach {
                    val dump = ProcessBuilder(jcmd, it.pid().toString(), "Thread.print").redirectErrorStream(true).start()
                    say(dump.inputStream.bufferedReader().readText())
                }
            }
        } catch (_: InterruptedException) {
            // The run is over.
        }
    }

    private fun testProcesses() =
        ProcessHandle.current().descendants().filter { "GradleWorkerMain" in it.info().commandLine().orElse("") }.toList()
}
