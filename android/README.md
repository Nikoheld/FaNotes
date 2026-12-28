# FaNotes für Android-Tablets

Native tablet client (Kotlin, Jetpack Compose) for the FaNotes vault. The writing surface is an Android view, not a WebView. It speaks the same `.md` + `.famd` files and the same end-to-end sync protocol as the desktop and web apps. Format and protocol details are in [ARCHITECTURE.md](ARCHITECTURE.md).

## What this version does

- Pen, eraser, and selection on a paper page, with pressure, tilt, orientation, the stylus eraser, the barrel button, and hover. The eraser ring follows the nib. Typed Markdown is drawn on the page, under the ink, at the desktop column (72×78 padding on a 900-wide sheet) and is laid out at the current zoom so the glyphs stay sharp.
- The tool bar is a thin desktop-style strip. It can be collapsed, and it hides while the pen is down unless **Leiste fest** is on. Zooming stays inside the page frame.
- Palm rejection for 850 ms after the pen lifts, the same window as the desktop. A finger scrolls, pinches to zoom, long-presses to select, and swipes between notes. A finger does not lay ink unless **Finger zeichnet** is on.
- Notes and folders: create, open, rename, duplicate, and move to an on-device trash that can be restored. Markdown sits beside the page. PDF and image worksheets can be annotated. After a pen stroke the screen stays awake for three minutes. A command inserts the date and time.
- Autosave, undo/redo, paper styles, and the desktop brushes (fineliner, pencil, marker, highlighter, calligraphy).
- Local spellcheck, on by default. German, English and French are told apart per note and per passage (sentence, list item, table cell, side of a vocabulary pair, quotation), as on the desktop; Italian and other languages without a dictionary are left alone. German, English and French typos get the same red wavy underline as the desktop. Code, math, and the word under the cursor stay clear. A long-press or Ctrl+. offers corrections, Ignore, and Add to dictionary. Autocorrect replaces one clear typo when the word is finished, but only in a passage whose language is certain and for a word no dictionary knows; Backspace immediately afterwards restores what was typed. The dictionaries never leave the tablet.
- Text → Handschrift learns style and joining motions locally from ordinary handwritten pages, with automatic WorkManager updates. Confident local matches supply word/context trajectories; unknown letter shapes use the school script. GlyphenWerk imports are optional. Preview generation runs off the UI thread; insertion remains native editable ink in one undo step. See [the engine design and limitations](../fanotes/docs/PERSONAL_HANDWRITING.md).
- Account login and bidirectional sync with `https://fanotes.fasrv.ch`. Offline writes sync when the network returns. Conflicts keep both copies under the desktop name `Konflikt`.
- Updates follow the desktop channels. Stable, Beta, and Nightly use the same version order. A newer release can be downloaded from GitHub and handed to the Android installer (GitHub build; the Google Play build is updated by Play).

Handwriting recognition is a `HandwritingRecognizer` seam. The stroke JSON already matches the desktop, so a later NDK build of GlyphenWerk can plug in without a format change. Math editing and collapsible sections are preserved in the file and not edited here yet.

## Requirements

- JDK 17 or newer (the project compiles the core module to JVM 17 bytecode).
- Android SDK platform `android-37.0` and build-tools 36. `compileSdk` is 37, `targetSdk` is 36 for the tablet app and 37 for Kanti+, `minSdk` is 29 (Android 10), which covers current Galaxy Tabs.
- A tablet or a stylus-capable emulator. Fingers navigate; a mouse can ink, so a desktop emulator can still draw.

## Build

From `android/`:

```bash
# Either export the SDK or write android/local.properties (gitignored):
#   sdk.dir=/path/to/Android/sdk
export ANDROID_HOME="$HOME/Android/Sdk"

./gradlew :core:test
./gradlew :app:assembleGithubDebug
./gradlew :companion:assembleDebug
```

`:app:assembleGithubDebug` needs network access: the ONNX Runtime dependency (`onnxruntime-android`) is not in an offline Gradle cache, so `--offline` fails to resolve it. `:core:test` and `:app:compileDebugKotlin` (both flavors) do work with `--offline`. The writing mode bundle (`assets/writing/`) is built from `fanotes/` and needs Node plus `fanotes/node_modules` (and the git-ignored `fanotes/public/` assets); without them the build succeeds and the writing screen shows a "not included in this build" page.

The debug APK is `android/app/build/outputs/apk/github/debug/app-github-debug.apk`. The phone companion is `android/companion/build/outputs/apk/debug/companion-debug.apk`. Install either with `adb install -r`. Android Studio can open the `android/` directory directly; the Gradle wrapper is 9.6 and the Android Gradle Plugin is 9.4 (built-in Kotlin 2.2.10).

### Local tests without waiting for the disk

Many tests write small files and wait for the disk after each one. On Linux, a developer machine can skip that wait for the test processes:

```bash
printf 'int fsync(int fd){(void)fd;return 0;}\nint fdatasync(int fd){(void)fd;return 0;}\n' > /tmp/nosync.c
sudo cc -shared -fPIC -O2 -o /usr/local/lib/test-nosync.so /tmp/nosync.c
FANOTES_TEST_NOSYNC=/usr/local/lib/test-nosync.so ./gradlew :core:test
```

Every test task then prints `tests run WITHOUT waiting for the disk (FANOTES_TEST_NOSYNC)`, also with `-q`. Unset, or naming no file, nothing changes. Never set it in a GitHub workflow or a release build. No test looks at the wait itself (crashes and power cuts are simulated with damaged files and hooks), but before a release the tests about saving, crash and recovery run once without the variable.

`:core:test` does not need a device. It checks the FAMD codec, the ink JSON shape, palm rejection, vault round-trips, the WebCrypto sync vectors, and a two-device sync against an in-memory server.

### Core tests in groups

`./core-test-groups.sh` runs `:core:test` in four groups (`lists`, `sync`, `vault`, `rest`), each as its own Gradle run, and on a shared build machine as its own `heavy` job. GitHub runs the same groups as four jobs. `./core-test-groups.sh check` only checks that every test class is in exactly one group; it runs first every time and stops the run when a class is in none or in two. `verify <folder>` counts from the reports that every class ran exactly once.

Every test has a limit of 10 minutes (`core/build.gradle.kts`). The log names the class that is running and, shortly before a test reaches its limit, shows all threads of the test process.

## GitHub and Google Play builds

`:app` has two product flavors (dimension `distribution`) of the same app: applicationId `ch.fasrv.fanotes`, the same release key and the same versionCode.

| Flavor | Output | Updates | Differences |
| --- | --- | --- | --- |
| `github` (default) | `FaNotes-<version>-android.apk` on every GitHub release | The in-app updater (Settings → Updates) downloads the release APK and hands it to the Android installer. | Has `REQUEST_INSTALL_PACKAGES`, the updater (`src/github`), and the `updates/` FileProvider path. |
| `play` | `FaNotes-<version>-android.aab` on every GitHub release, uploaded to Google Play by hand | Google Play | `src/play`: no updater code, no Updates page, no update check, no `REQUEST_INSTALL_PACKAGES` (removed with `tools:node="remove"`), no `updates/` FileProvider path. The OneNote importer's two arm64 executables are left out until they are relinked for 16 KB pages (Play rejects 4 KB-aligned native code for Android 15+ targets), so OneNote import reports a missing tool there. |

**Backups (both flavors):** `android:allowBackup="false"`, so nothing goes to a cloud backup. On Android 12+ a device-to-device transfer moves only the tablet vault's notes, note recovery copies and the learned handwriting (`res/xml/data_extraction_rules.xml`; `backup_rules.xml` says the same for Android 11 and older). Settings (they hold the AI provider key and the homework secret), the sealed sync session and vault key, the sync state, diagnostics ids and caches never leave the device; after a transfer the user signs in again and the first sync keeps both copies where they differ.

Everything else (sync, vault, editor, reminders) is `src/main` and identical in both. Build them with `:app:assembleGithubRelease` and `:app:bundlePlayRelease`; the release workflow signs both with the FaNotes release keystore (`FANOTES_ANDROID_KEYSTORE*`), which is also the Play upload key under Play App Signing. Existing sideload installs keep updating from GitHub because the APK keeps its key, name and version codes. `node fanotes/scripts/check-android-play-bundle.mjs --aab <bundle> --manifest <merged play manifest>` checks a Play bundle: 64-bit and 16 KB aligned native libraries, the reviewed permission list, no installer or dynamic-code-loading code, targetSdk 35 or newer.

## Version codes

The versionCode follows the version name, so every release (beta or stable) has a higher code than every earlier one. For `YYYY.M.N` and `YYYY.M.N-beta.B`:

```text
stable = 50000000 + ((YYYY - 2026) * 12 + (M - 1)) * 100000 + N * 100
beta B = stable - 50 + B        (B = 1 … 49)
```

So `2026.12.1-beta.1` is 51100051 (the lowest code this app ever shipped), `2026.12.1-beta.2` is 51100052, `2026.12.1` is 51100100 and `2026.12.2-beta.1` is 51100151. The 49 betas of a stable sit just below it, the stable is above all of its betas, the next stable's first beta is above that stable, and each month adds 100000 (`N` up to 900). A 50th beta or a version outside the pattern fails the build instead of reusing a code. The highest code Play accepts (2100000000) is about 1700 years away.

The formula is `fanotes/scripts/android-version-code.mjs` (shared with Kanti+). The release workflow passes its result as `-Pfanotes.versionCode` together with `-Pfanotes.version`; without them Gradle uses the default version and the `versionCode` that `set-version.mjs` commits for it, and it refuses any code below 51100051. `node fanotes/scripts/check-android-version-code.mjs` is the unit test (CI: `.github/workflows/android-app.yml`).

## Use

The app starts in a private vault on the tablet and creates a welcome note. **Vault-Ordner öffnen** attaches a directory you choose; that permission is kept across restarts. **Tablet-Vault verwenden** switches back to the private vault.

**Anmelden** uses the same email and password as the desktop app. The password never leaves the device. The auth key is derived with PBKDF2, and note bytes are AES-256-GCM before upload. A forgotten password cannot be recovered; the dialog says so before an account is created. Sync runs when you edit (about 2.5 seconds after the last change), every minute, and when the network returns. The status button shows whether the vault is signed out, syncing, offline, or in sync.

## Project map

```text
android/core        Vault codec, ink model, palm policy, sync crypto and engine, Schulnetz parsers
android/app         Tablet UI, ink surface, storage, OkHttp, WorkManager sync
android/companion   Phone UI: notes, ink, calendar, homework, Schulnetz
```

The companion (`ch.fasrv.kantiplus`, namespace `ch.fasrv.fanotes.companion`) is a separate phone app. It reuses `:core` for the vault, ink format and sync, and provides a phone-first Today, Planner, Notes and School experience. The redesign and validation are documented in [companion/README.md](companion/README.md). Schulnetz login stays read-only. Server deploy steps are in `server-changes/schulnetz-companion/README.md`.
