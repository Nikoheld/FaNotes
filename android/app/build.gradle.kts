import java.time.Duration

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val fanotesVersion = providers.gradleProperty("fanotes.version").orElse("2026.12.2-beta.5")
// Release builds pass the code that fanotes/scripts/android-version-code.mjs derives from fanotes.version
// (formula in android/README.md, "Version codes"). Without it the build uses the committed versionCode below,
// which set-version.mjs writes from the same formula for the default version above.
val fanotesVersionCode = providers.gradleProperty("fanotes.versionCode").map { it.toInt() }
// The first published code of this app (2026.12.1-beta.1): Android and Play never accept a lower one.
val minimumVersionCode = 51100051

android {
    namespace = "ch.fasrv.fanotes"
    compileSdk = 37

    defaultConfig {
        applicationId = "ch.fasrv.fanotes"
        minSdk = 29
        targetSdk = 36
        versionCode = 51100155
        fanotesVersionCode.orNull?.let { versionCode = it }
        versionName = fanotesVersion.get()
        check(versionCode!! >= minimumVersionCode) { "versionCode $versionCode is below $minimumVersionCode, the first published FaNotes code." }
        // Handwriting recognition (ONNX Runtime) and the OneNote tools exist for arm64 only. Listing the other ABIs
        // would let Play install the app on 32-bit ARM and x86 devices where those features fail (B-23, A-87).
        ndk { abiFilters += "arm64-v8a" }
    }

    // Two builds of the same app (same applicationId, signing key and versionCode):
    // - github: the sideload APK on GitHub releases, with the in-app updater (src/github).
    // - play: the App Bundle for Google Play. Play updates it, so it has no updater, no APK download or
    //   install code and no REQUEST_INSTALL_PACKAGES (src/play).
    // Sync, storage and the editor live in src/main and are the same in both.
    flavorDimensions += "distribution"
    productFlavors {
        create("github") {
            dimension = "distribution"
            isDefault = true
        }
        create("play") {
            dimension = "distribution"
        }
    }

    val keystorePath = providers.environmentVariable("FANOTES_ANDROID_KEYSTORE")
    val keystorePassword = providers.environmentVariable("FANOTES_ANDROID_KEYSTORE_PASSWORD")
    val keyPassword = providers.environmentVariable("FANOTES_ANDROID_KEY_PASSWORD").orElse(keystorePassword)

    signingConfigs {
        create("release") {
            val path = keystorePath.orNull
            val password = keystorePassword.orNull
            if (!path.isNullOrBlank() && !password.isNullOrBlank()) {
                storeFile = file(path)
                storePassword = password
                keyAlias = "fanotes"
                this.keyPassword = keyPassword.get()
            }
        }
    }

    // R8 shrinks and optimizes the libraries (Compose, Material icons, OkHttp, coroutines) in the release APK:
    // a much smaller dex that loads and runs faster. App classes are kept as written (proguard-rules.pro, the
    // same rules Kanti+ ships with). -Pfanotes.minify=false builds the release without R8, as before.
    val minifyRelease = providers.gradleProperty("fanotes.minify").map { it != "false" }.orElse(true)

    buildTypes {
        release {
            isMinifyEnabled = minifyRelease.get()
            isShrinkResources = minifyRelease.get()
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            // Unsigned without the keystore (pull request CI, local checks): AGP refuses to bundle with an empty signing
            // config. The release workflow always has the keystore and verifies both signatures.
            if (!keystorePath.orNull.isNullOrBlank()) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
    }

    testOptions {
        unitTests {
            // The renderer pixel tests draw into real bitmaps under Robolectric (native graphics).
            isIncludeAndroidResources = true
            all { test ->
                // All classes in one JVM need more than Gradle's 512 MB: Robolectric keeps its Android sandboxes, and
                // the start-up tests ran out of memory. GitHub's runners have 16 GB, beside Gradle's own 6 GB.
                test.maxHeapSize = "1536m"
                // A hung test ends the task instead of holding a build slot or a CI job for an hour.
                test.timeout.set(Duration.ofMinutes(25))
                // -Pfanotes.testShard=2/4: only the second quarter of the test classes, by a hash of the class name, so
                // that every class (a new one too) is in exactly one shard. CI runs the shards in jobs of their own.
                providers.gradleProperty("fanotes.testShard").orNull?.let { shard ->
                    val (index, count) = shard.split('/').map(String::toInt)
                    require(index in 1..count) { "fanotes.testShard must be like 2/4, not $shard" }
                    test.exclude { element ->
                        val name = element.relativePath.pathString.removeSuffix(".class").substringBefore('$')
                        !element.isDirectory && Math.floorMod(name.hashCode(), count) != index - 1
                    }
                }
                // Robolectric runs offline: the android-all jar comes from Gradle (cached by CI), never from Maven at test time.
                test.dependsOn(syncRobolectricAndroidAll)
                test.systemProperty("robolectric.offline", "true")
                test.systemProperty("robolectric.dependency.dir", robolectricJarsDir.get().asFile.absolutePath)
            }
        }
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
        jniLibs {
            // Extract libone2html.so and lib7za.so so the importer can exec them.
            useLegacyPackaging = true
            // The importer binaries and ONNX Runtime (handwriting recognition) are arm64-v8a only, and defaultConfig
            // limits the ABIs to arm64-v8a. Libraries that bundle other ABIs are dropped here as well.
            excludes += listOf("**/armeabi-v7a/libonnxruntime*.so", "**/x86/libonnxruntime*.so", "**/x86_64/libonnxruntime*.so")
        }
    }
}

androidComponents {
    // The OneNote importer's arm64 executables (libone2html.so, lib7za.so) are linked for 4 KB pages; Play rejects
    // native code that is not 16 KB aligned for apps targeting Android 15+. The Play build leaves them out until they
    // are relinked with -z max-page-size=16384; its OneNote import then reports the missing tool, as for a broken install.
    onVariants(selector().withFlavor("distribution" to "play")) { variant ->
        variant.packaging.jniLibs.excludes.addAll("**/libone2html.so", "**/lib7za.so")
    }
}

// Flavor-free names that scripts and docs use (`:app:compileDebugKotlin` in scripts/request-worker) still compile
// both builds.
tasks.register("compileDebugKotlin") { dependsOn("compileGithubDebugKotlin", "compilePlayDebugKotlin") }

// android-all-instrumented jars the Robolectric tests need, as in :companion: 14 (@Config(sdk = [34])) and 15 (the
// target SDK, capped to 35, which Robolectric loads the app package with). One configuration per jar: all versions
// share one module, so a single configuration would keep only the newest.
val robolectricAndroidAllConfigs = listOf("14-robolectric-10818077-i7", "15-robolectric-12650502-i7").mapIndexed { i, version ->
    configurations.create("robolectricAndroidAll$i") {
        isCanBeConsumed = false
        isCanBeResolved = true
        dependencies.add(project.dependencies.create("org.robolectric:android-all-instrumented:$version"))
    }
}
val robolectricJarsDir = layout.buildDirectory.dir("robolectric-android-all")
val syncRobolectricAndroidAll by tasks.registering(Sync::class) {
    robolectricAndroidAllConfigs.forEach { from(it) }
    into(robolectricJarsDir)
}

dependencies {
    implementation(project(":core"))
    implementation("androidx.work:work-runtime:2.11.2")
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")
    // Installs src/main/baseline-prof.txt on sideloaded installs (the in-app updater), not only from a store.
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    implementation("androidx.documentfile:documentfile:1.1.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Runs the desktop's handwriting line model (fanotes-ink, ONNX) on the device. The model itself is an
    // on-demand download into app storage (InkModelStore), not part of the APK.
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.31.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // Plain JVM tests of the tablet's layout code (the shared ink frame fixture of core).
    testImplementation("junit:junit:4.13.2")
    // Renderer pixel tests (old vs new drawing of synthetic strokes into bitmaps).
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.test.ext:junit:1.2.1")
}

// The writing mode ("Schreiben") runs the shared web editor in a WebView, and handwriting recognition runs
// the desktop recognizer in a headless one (recognition.html). The bundle is built from fanotes/ into assets/writing/ (git-ignored). Without
// Node and fanotes/node_modules the build continues and the writing screen
// reports that it is missing from this build.
val writingBundle = tasks.register<Exec>("writingBundle") {
    description = "Builds the writing mode bundle for the WebView."
    val app = rootProject.file("../fanotes")
    workingDir = app
    commandLine("node", "scripts/build-android-writing.mjs")
    // Read here, not in onlyIf: a running task may not use `project` with Gradle's configuration cache.
    val pages = listOf("writing", "recognition").map { file("src/main/assets/writing/$it.html") }
    val rebuild = project.hasProperty("fanotesWritingBundle")
    val vite = File(app, "node_modules/vite")
    onlyIf {
        val missing = rebuild || pages.any { page -> !page.exists() }
        if (missing && !vite.exists()) logger.warn("FaNotes: writing mode bundle missing and fanotes/node_modules not installed; the writing screen will show a \"not included in this build\" page.")
        missing && vite.exists()
    }
}
tasks.named("preBuild") { dependsOn(writingBundle) }
