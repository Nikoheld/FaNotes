'use strict'

// `FaNotes --mcp` is the stdio MCP server for AI clients. It must run before
// any app startup (windows, single-instance lock, profile migration).
if (process.argv.slice(1).includes('--mcp')) {
  // Without the launcher (tar.gz) this is a whole Electron with five or six processes per AI program: go on as plain Node.
  if (process.platform === 'linux' && typeof process.execve === 'function') {
    try { process.execve(process.execPath, [process.execPath, require('node:path').join(__dirname, 'fanotes-mcp.cjs'), ...process.argv.slice(1)], { ...process.env, ELECTRON_RUN_AS_NODE: '1' }) } catch { /* it answers from here */ }
  }
  const mcp = require('./fanotes-mcp.cjs')
  mcp.runCli(process.argv.slice(1)).then(() => mcp.exitAfterDrain(0), () => mcp.exitAfterDrain(1))
  return
}

// `FaNotes --background-update` (Scheduled Task, systemd user timer, XDG
// autostart) and `--fanotes-self-test` (install helpers) are headless runs:
// no window, no single-instance lock, no profile migration.
if (process.argv.slice(1).includes('--background-update')) {
  require('./background-update.cjs').runCli()
  return
}
// `FaNotes --search "<query>" [--json|--tsv] [--limit N]` answers from the system-search sidecars without a window.
if (process.argv.slice(1).some((arg) => arg === '--search' || arg.startsWith('--search='))) {
  const cli = require('./os-search-cli.cjs')
  cli.exitAfterDrain(cli.runSearch(process.argv.slice(1)))
  return
}
if (process.argv.slice(1).includes('--os-search-service')) {
  require('./os-search-service.cjs').runService().catch(() => process.exit(1))
  return
}
if (process.argv.slice(1).includes('--fanotes-self-test')) {
  require('./background-update.cjs').runSelfTest()
  return
}

const {
  cleanupStaleSingletonLocks,
  configureDesktopGpu,
  configureLeanChromiumStartup,
  configureLinuxGraphics,
  configureLinuxDisplay,
  configureLinuxInputPlatform,
  refreshHyprlandMonitorScale,
  relaunchArgsFor,
  linuxWindowFrameOptions,
  readStartupResourceLimits,
} = require('./startup-preflight.cjs')
const displayMode = require('./display-mode.cjs')
const { relaunchSelf } = require('./self-relaunch.cjs')

const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, protocol, safeStorage, session, shell } = require('electron')
// QA only (never in a packaged build): lets an e2e run pretend to be another version, e.g. to test the "Was ist neu" card after an upgrade.
if (!app.isPackaged && /^\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(process.env.FANOTES_QA_VERSION ?? '')) app.getVersion = () => process.env.FANOTES_QA_VERSION
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { fileURLToPath, pathToFileURL } = require('node:url')
// V8 bytecode of main.cjs and the modules it loads is cached on disk, so the next start skips
// compiling roughly 700 KB of main-process JavaScript before the window can be created.
// Everything below this line is loaded through the cache; any failure just means no cache.
try {
  const userDataSwitch = app.commandLine.getSwitchValue('user-data-dir')
  const cacheBase = userDataSwitch && path.isAbsolute(userDataSwitch) ? userDataSwitch : path.join(app.getPath('appData'), 'FaNotes')
  require('node:module').enableCompileCache?.(path.join(cacheBase, 'node-compile-cache'))
} catch { /* a read-only profile or an old runtime starts without the cache */ }
const { disableUnsafeAccelerators } = require('./shell-accelerators.cjs')
const { decodeHtmlBytes, decodeImportedText } = require('./text-decode.cjs')
const htmlFile = require('./html-file.cjs')
const remoteUrlGuard = require('./remote-url-guard.cjs')
const folderLocations = require('./folder-locations.cjs')
const { writeFileAtomic, writeFileAtomicSync } = require('./atomic-file.cjs')
const worksheetDocument = require('./worksheet-document.cjs')
const { createFileWriteCoordinator } = require('./file-write-coordinator.cjs')
const { createKeyedQueue } = require('./keyed-queue.cjs')
const { relocatePath } = require('./relocate-path.cjs')
const { isListedTreeFile, openFileOutside, treeExtension } = require('./tree-files.cjs')
const { STORY_FOLDER, compareEntries, createTreeReader, entryFromStat } = require('./tree-reader.cjs')
const { ocrKeepAliveMs, ocrThreadCount } = require('./ocr-limits.cjs')
const { singleFlight } = require('./single-flight.cjs')
const fanoteLayout = require('./fanote-layout.cjs')
const fanoteStore = require('./fanote-store.cjs')
const fanoteZipPool = require('./fanote-zip-pool.cjs')
const { lookUpShareSource, savingSeenFile } = require('./share-source.cjs')
const { FanoteVault, mapTreeEntries: mapFanoteTreeEntries } = require('./fanote-mount.cjs')
const { PREVIEW_IS_DOCUMENT } = require('./fanote-sessions.cjs')
const { applyFormerPaths, isFormerPath, readFormerPaths } = require('./note-aliases.cjs')
const { createImporterFiles } = require('./importer-files.cjs')
const { isTransientConfigReadError, preserveUnreadableConfig } = require('./config-recovery.cjs')
const { createWorksheetJournal } = require('./worksheet-journal.cjs')
const { createTreeScanCache, mergeTreeEntries } = require('./tree-scan.cjs')
const vaultWatch = require('./vault-watch.cjs')
const { watchFolders } = require('./folder-watch.cjs')
const { awayError, forgetRootsInside, guardRoot, makeFolders, rootIsThere } = require('./folder-guard.cjs')
const { createMountMemory, folderIdentity, isStillFolder, sameFolder, showsEntries } = require('./entry-presence.cjs')
const { coerceWorksheetBytes } = require('./worksheet-bytes.cjs')
const { encodeWindowCapture } = require('./window-capture.cjs')
const { publishNewFile } = require('./exclusive-publish.cjs')
const { openWithRetry, renameWithRetry, retryWhileBusy } = require('./fs-retry.cjs')
const { replaceRead } = require('./replace-read.cjs')
const { changedName, hiddenEntry, isWindowsAlias, originalName, originalPath, OriginalPathMap, windowsPath } = require('./windowsNames.mjs')
const windowsEntry = { windows: process.platform === 'win32' || (process.env.FANOTES_TEST_WINDOWS_NAMES === '1' && Boolean(process.env.FANOTES_TEST_DIALOGS)) }
const { exceedsWindowsPathBudget, isWindowsShortAlias, isWindowsUnsafePath, safeEntryName, samePhysicalPath } = require('./entry-names.cjs')
const { registerLinuxUrlHandler, shareIdFromArgv } = require('./protocol-handler.cjs')
const { refreshLinuxLauncherIcon, refreshWindowsLauncherIcons } = require('./launcher-icons.cjs')
const { defaultPenOnlyForPlatform } = require('./ink-defaults.cjs')
const officeConvert = require('./office-convert.cjs')
const officeEngines = require('./office-engines.cjs')
const shellState = require('./shell-state.cjs')
const { createNotePopouts } = require('./note-popouts.cjs')
const hyprlandTheme = require('./hyprland-theme.cjs')
const trashUndo = require('./trash-undo.cjs')
const vaultExclusionLists = require('./vault-exclusions.cjs')
const vaultRecovery = require('./vault-recovery.cjs')
const unsavedWork = require('./unsaved-work.cjs')
const { createRememberedState } = require('./remembered-state.cjs')
const { printOfficeHtmlToPdf } = require('./office-print.cjs')
const { parseOfficeSource, officeSourceMatches, officeSourceNeedsHash, retargetOfficeSource, isImageSourcePath } = require('./officeSource.mjs')
const { mergeAnnotations, payloadHoldsPlacedText } = require('./noteAnnotation.mjs')
const { LINK_PLACE_FIELDS, mergeListById } = require('./listMerge.mjs')
const { DEFAULT_TABLET_BUTTON_ACTIONS } = require('./tablet-buttons.cjs')
const { sanitizeSettings: sanitizeStoredSettings } = require('./settings-sanitize.cjs')
const diagnostics = require('./diagnostics.cjs')
const { createAuditHost, memoryFigures } = require('./audit/host.cjs')
const { createAccessHost } = require('./audit/access-host.cjs')
const { keptFolder } = require('./audit/kept.cjs')
const { createLive } = require('./audit/live.cjs')
const { createTitles } = require('./audit/titles.cjs')
const { createAccessibilityGuard, createKeyringGuard } = require('./linux-bus-guard.cjs')
const shareList = require('./share-list.cjs')
const { scrubConfigLeftovers } = require('./config-leftovers.cjs')
const { channelForPackagedVersion } = require('./releaseVersion.cjs')
const { migrateBetaToStable, keepChannelMarker } = require('./channel-migration.cjs')
const { localizeDialogOptions, localizeText, resolveLanguage } = require('./i18n.cjs')
const { installSecurityHeaders } = require('./content-security-policy.cjs')
const {
  onboardingRequiredFromConfig,
  onboardingRequiredFromVaultStatus,
  parseOnboardingStatus,
  requiredStarterFoldersForLanguage,
  starterFoldersForLanguage,
  starterSubjectsForLanguage,
  validateStarterSubjectSelection,
} = require('./onboarding.cjs')
const {
  companionNotePath,
  emptyFamdPayload,
  isNoteExtension,
  isPaperStyle,
  isPdfNoteExtension,
  FAMD_ASYNC_CHARS,
  composeFamdCompanion,
  payloadIsStatsOnly,
  inkHasMarks,
  convertFamdDirectory,
  famdEncodingForSave,
  famdLooksStored,
  parseFamd,
  placeGrownMarks,
  readFamdCompanion,
  rewriteFamdText,
  parseNoteBackups,
  parseNoteLinks,
  parseNoteTextFields,
  parseNoteTextFieldOps,
  parseAnnotations: parseNoteAnnotations,
  serializeFamd,
  stripFamdPayload,
  worksheetIdsFromMarkdown,
} = require('./famd.cjs')
const { createLocalPageStats } = require('./page-stats-local.cjs')
const { createExcerpt } = require('./search-ink.cjs')
const { toLf, stripBom } = require('./line-endings.cjs')
const { ANOTHER_NOTE, anotherNoteError, editOf, fileFacts, inkMarkOf, pdfFacts, proseFacts, sameNote, unsureNoteError } = require('./ink-identity.cjs')
const { assertHeldVersion, expectedVersions, heldVersion, rewriteAsRead, sameFileIdentity, staleNoteError, unchangedFile } = require('./note-save-guard.cjs')
const { noteTextFingerprint } = require('./noteTextMark.mjs')
const { composeInkSave, strokesOnOneSpot } = require('./ink-arrival.cjs')
const { createInkVersions } = require('./ink-versions.cjs')
const { assertReplaceable, composeSidePages } = require('./side-pages-save.cjs')
const { companionInkNeedsRecord, isUnexplainedEmptyPage, pageOnlyInRecords, refusesEmptyInkSave } = require('./ink-save-guard.cjs')
const { applyNoteTextFieldOps } = require('./noteTextFieldMerge.mjs')
const { listLmStudioModels, transformWithLmStudio } = require('./lm-studio.cjs')
const {
  companionNameTaken,
  entryNameBlocked,
  companionPaths,
  famdSiblingPaths,
  firstFreeName,
  lowerName,
  nameTaken,
  numberedName,
  stemGroupTaken,
  withOriginalNames,
} = require('./note-companions.cjs')
const goneFiles = require('./gone-files.cjs')
const { createFamdOwners, famdRefusal } = require('./famd-owner.cjs')
const { famdIsDamaged } = require('./famdDamage.mjs')
const { newerFamd } = require('./famdOwner.mjs')
const officePdfNames = require('./office-pdf-names.cjs')
const { packInk: packDrawingInk } = require('./famdPack.mjs')
// Only the PDF OCR / page-text IPC paths use these two stores: load them on first use.
const lazyModule = (load) => {
  let loaded = null
  return new Proxy({}, { get: (_target, key) => (loaded ??= load())[key] })
}
const pdfOcrStore = lazyModule(() => require('./pdf-ocr.cjs'))
const pageTextStore = lazyModule(() => require('./page-text.cjs'))
const dataFileWrite = lazyModule(() => require('./data-file-write.cjs'))
const { composeMarkdownSave, incomingPayload } = require('./markdown-save.cjs')
const { createKeepBeforeSync } = require('./keep-before-sync.cjs')
const {
  composeFile: composeFamdOffThread,
  composeInk: composeInkOffThread,
  composeMarkdown: composeMarkdownOffThread,
  dropsBlock: dropsBlockOffThread,
  inspectDrawing: inspectDrawingOffThread,
  openFile: openFamdOffThread,
  ownerFacts: famdFactsOffThread,
  rewriteText: rewriteFamdTextOffThread,
} = require('./famdOpenPool.cjs')
const { parseSubjectBooks } = require('./subject-book.cjs')
const { createAddonStore, registerAddonIpc } = require('./addons.cjs')
const { createSyncHost, knownSyncPaths, makeFoldersInside, registerSyncIpc, SYNC_CHANNELS, syncedNoteDates, vaultHasSyncHistory, vaultIdOf } = require('./sync.cjs')
const { createCoalescedWriter } = require('./coalesced-write.cjs')
const { installProfileSwitch } = require('./cpu-profile.cjs')
const { spawnCompaction } = require('./sync-state-gc-worker.cjs')
const { createSchoolBridge } = require('./school-notify.cjs')
const { newNoteAsArchiveFor, newNotePolicyFor, registerFanoteConversionIpc } = require('./fanote-convert.cjs')
const { createForeignInk } = require('./fanote-foreign-ink.cjs')
const { createLocator, importCandidateFolders, registerFanoteImportIpc, scanImportCandidates } = require('./fanote-import.cjs')

protocol.registerSchemesAsPrivileged([{
  scheme: 'fanotes-model',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
  },
}])

app.setName('FaNotes')

// X11 or native Wayland (electron/display-mode.cjs). Chromium picks its platform in native code before this file runs,
// so a start without the launcher that landed on the other one restarts once with the right flags.
const linuxDisplay = configureLinuxDisplay(app)
if (linuxDisplay.relaunch) {
  console.info(`FaNotes: restarting on ${linuxDisplay.platform} (${linuxDisplay.reason}).`)
  process.env.FANOTES_DISPLAY_APPLIED = '1'
  app.relaunch({ args: linuxDisplay.relaunchArgs })
  app.exit(0)
  return
}

const APP_DATA_RESET_MARKER = '.fanotes-reset-pending.json'
const APP_DATA_RESET_COMPLETE = '.fanotes-reset-complete'
const LEGACY_MIGRATION_COMPLETE = '.fanotes-legacy-migration-v1-complete'
const INTERNAL_VAULT_DIRECTORY = '.fanotes'
const LEGACY_INTERNAL_VAULT_DIRECTORY = '.lernwerk'
const PROTECTED_INTERNAL_VAULT_DIRECTORIES = new Set([
  INTERNAL_VAULT_DIRECTORY,
  LEGACY_INTERNAL_VAULT_DIRECTORY,
])

function pendingAppDataResetPath() {
  return path.join(path.dirname(app.getPath('userData')), APP_DATA_RESET_MARKER)
}

function completePendingAppDataReset() {
  const userDataPath = path.resolve(app.getPath('userData'))
  const markerPath = pendingAppDataResetPath()
  try {
    require('./app-data-reset.cjs').restoreKeptAppData(userDataPath)
  } catch (error) {
    console.warn('FaNotes: behaltene App-Daten konnten nicht zurückgelegt werden:', error?.message ?? error)
  }
  try {
    const markerInfo = fs.lstatSync(markerPath)
    if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 4096) {
      fs.rmSync(markerPath, { force: true })
      return
    }
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    if (
      marker?.version !== 1 ||
      path.resolve(marker?.userDataPath ?? '') !== userDataPath ||
      !Number.isFinite(Date.parse(marker?.createdAt ?? '')) ||
      Date.now() - Date.parse(marker.createdAt) > 24 * 60 * 60 * 1000
    ) {
      fs.rmSync(markerPath, { force: true })
      return
    }

    // This runs in the relaunched process before Chromium opens its profile.
    // The vault lives outside userData and is deliberately never touched. The sync account (device key) and the
    // linked folder paths are kept (QA D-6).
    require('./app-data-reset.cjs').resetAppDataKeeping(userDataPath)
    fs.writeFileSync(path.join(userDataPath, APP_DATA_RESET_COMPLETE), `${new Date().toISOString()}\n`, { mode: 0o600 })
    fs.rmSync(markerPath, { force: true })
    console.info('FaNotes: App-Daten wurden vollständig zurückgesetzt; der Vault blieb erhalten.')
  } catch (error) {
    if (error?.code !== 'ENOENT') console.warn('FaNotes-App-Daten konnten nicht vollständig zurückgesetzt werden:', error?.message ?? error)
  }
}

completePendingAppDataReset()
const startupResourceLimits = readStartupResourceLimits(app.getPath('userData'))
configureLeanChromiumStartup(app, startupResourceLimits)
configureDesktopGpu(app)
const linuxInputStartup = configureLinuxInputPlatform(app, process.env, undefined, { displayPlatform: linuxDisplay.effective })
const graphicsStartup = configureLinuxGraphics(app)
if (process.platform === 'linux') {
  if (linuxDisplay.effective !== 'wayland' && linuxDisplay.dir) displayMode.reconcileFailure(linuxDisplay.dir, process.versions.electron)
  console.info(
    linuxInputStartup.ozone === 'wayland'
      ? `FaNotes: Linux Ozone Wayland (${linuxDisplay.reason || linuxDisplay.source}): Chromium skaliert über fractional-scale selbst.`
      : linuxInputStartup.hyprlandZeroScaling
        ? `FaNotes: Linux Ozone X11 plus HiDPI-Skalierung ${linuxInputStartup.scaleFactor} aus ${linuxInputStartup.scaleSource} (Hyprland force_zero_scaling).`
        : `FaNotes: Linux Ozone X11 (${linuxDisplay.reason || linuxDisplay.source}).`,
  )
}
/**
 * A native Wayland start is a trial until its first window has been painted: a start that dies, never shows a window or
 * loses its GPU process is remembered (display-failed) and restarts on X11 by itself. electron/display-mode.cjs.
 */
let waylandTrialOpen = false
let waylandTrialTimer = null
// Only the instance that holds the single-instance lock settles a trial, and only its own file (display-mode.cjs).
function startWaylandTrial() {
  if (linuxInputStartup.ozone !== 'wayland' || !linuxDisplay.dir || waylandTrialOpen) return
  // The launcher (AppRun, /usr/bin/fanotes) has written the trial file and waits for this process; a bare start writes its own.
  if (!process.env.FANOTES_TRIAL_FILE) displayMode.beginTrial(linuxDisplay.dir)
  waylandTrialOpen = true
  // Test runs only (FANOTES_TEST_RUN): FANOTES_TEST_WAYLAND_TRIAL=timeout acts as if no window showed within 25 seconds,
  // =gpu as if the GPU process was lost, so a packaged build can prove the fall back to X11.
  const forced = testRun ? process.env.FANOTES_TEST_WAYLAND_TRIAL : ''
  if (forced === 'gpu') setTimeout(() => failWaylandTrial('GPU process crashed (forced by a test)'), 3_000).unref?.()
  waylandTrialTimer = setTimeout(() => {
    if (forced === 'timeout') { failWaylandTrial('no window after 25 seconds (forced by a test)'); return }
    // A window that exists works, even when the compositor has not mapped it (a hidden special workspace, a locked
    // session, a monitor that is off): never restart under a person who can already be using the app.
    if (BrowserWindow.getAllWindows().length > 0) confirmWaylandStart('window exists, not shown yet')
    else failWaylandTrial('no window after 25 seconds')
  }, forced === 'timeout' ? 3_000 : 25_000)
  waylandTrialTimer.unref?.()
  app.on('child-process-gone', (_event, details) => {
    // A clean exit is the GPU process leaving on purpose (--disable-gpu); only a dead one means Wayland rendering failed.
    if (details?.type === 'GPU' && ['crashed', 'abnormal-exit', 'launch-failed', 'integrity-failure', 'killed', 'oom'].includes(details.reason)) failWaylandTrial(`GPU process ${details.reason}`)
  })
}
function confirmWaylandStart(why = '') {
  if (!waylandTrialOpen || (testRun && process.env.FANOTES_TEST_WAYLAND_TRIAL)) return
  waylandTrialOpen = false
  clearTimeout(waylandTrialTimer)
  displayMode.confirmTrial(linuxDisplay.dir)
  if (why) console.info(`FaNotes: native Wayland start confirmed (${why}).`)
}
/**
 * app.exit is not enough once the GPU process is gone: in a real AppImage the main thread hung in shutdown and the process
 * kept a broken window. A detached helper ends it for certain if it is still there after a few seconds.
 */
function leaveForCertain(code) {
  try {
    require('node:child_process').spawn('sh', ['-c', `sleep 4; kill -KILL ${process.pid} 2>/dev/null`], { detached: true, stdio: 'ignore' }).unref()
  } catch { /* the helper is a safety net only */ }
  app.exit(code)
}
function failWaylandTrial(reason) {
  if (!waylandTrialOpen) return
  waylandTrialOpen = false
  clearTimeout(waylandTrialTimer)
  console.error(`FaNotes: native Wayland did not work (${reason}); restarting on X11. Choose Wayland again in the settings to retry.`)
  if (process.env.FANOTES_TRIAL_FILE) {
    // The launcher is still waiting for this process and still has the trial file: it notes the failure and starts X11 itself
    // (from the AppImage's own mount, which this process's execPath may no longer be once the launcher is gone).
    displayMode.markTrialGaveUp(linuxDisplay.dir)
    leaveForCertain(displayMode.WAYLAND_GAVE_UP_EXIT)
    return
  }
  displayMode.markWaylandFailed(linuxDisplay.dir, process.versions.electron)
  process.env.FANOTES_DISPLAY_APPLIED = '1'
  relaunchSelf(app, { args: relaunchArgsFor('x11') })
  leaveForCertain(0)
}
/**
 * Asks Hyprland for the focused monitor's scale without blocking startup (async, after `ready`),
 * keeps the cached scale for the next launch and logs the blur / stale-scale hints.
 */
const refreshLinuxMonitorScale = async () => {
  if (linuxInputStartup.ozone !== 'x11') return
  const { monitorScale, stale, zeroScalingChanged } = await refreshHyprlandMonitorScale(linuxInputStartup).catch(() => ({ monitorScale: null, stale: false }))
  if (!monitorScale) return
  linuxInputStartup.monitorScale = monitorScale
  if (zeroScalingChanged !== undefined) {
    console.info(currentUiLanguage() === 'en'
      ? `FaNotes: Hyprland force_zero_scaling is now ${zeroScalingChanged ? 'on' : 'off'}; the window scale follows at the next start.`
      : `FaNotes: Hyprland force_zero_scaling ist jetzt ${zeroScalingChanged ? 'an' : 'aus'}; die Fensterskalierung folgt beim nächsten Start.`)
  }
  if (!linuxInputStartup.hyprlandZeroScaling && monitorScale !== 1) {
    console.info(
      currentUiLanguage() === 'en'
        ? `FaNotes: The Hyprland monitor scales by ${monitorScale}; the XWayland window is upscaled and looks blurry. `
          + 'Choose Wayland in the settings (Display system) for a sharp window, or set `xwayland { force_zero_scaling = true }` in Hyprland.'
        : `FaNotes: Der Hyprland-Monitor skaliert mit ${monitorScale}; das XWayland-Fenster wird hochskaliert und wirkt unscharf. `
          + 'Scharf wird es mit Wayland (Einstellungen, Anzeigesystem) oder mit `xwayland { force_zero_scaling = true }` in Hyprland.',
    )
  }
  if (stale) {
    console.info(currentUiLanguage() === 'en'
      ? `FaNotes: The monitor scale changed to ${monitorScale} (started with ${linuxInputStartup.scaleFactor}); it applies from the next start.`
      : `FaNotes: Die Monitor-Skalierung hat sich auf ${monitorScale} geändert (Start mit ${linuxInputStartup.scaleFactor}); sie gilt ab dem nächsten Start.`)
  }
}
const singletonCleanup = cleanupStaleSingletonLocks(app.getPath('userData'))
if (graphicsStartup.mode === 'wayland-vulkan-disabled') {
  console.info('FaNotes: Wayland-Vulkan-Schutz aktiv; Chromium wählt den kompatiblen GL/EGL-Pfad.')
}
if (singletonCleanup.removed.length) {
  console.info(`FaNotes: verwaiste Start-Locks entfernt (${singletonCleanup.removed.join(', ')}).`)
}

// The local journal (electron/audit): what happened, on this device only and without names. Nothing it does can throw.
const audit = createAuditHost({
  userData: () => app.getPath('userData'),
  appRoots: [app.getAppPath(), __dirname],
  version: app.getVersion(),
  getSettings: () => currentSettings,
  gauges: () => memoryFigures(app.getAppMetrics()),
  onExit: (quit) => process.once('exit', quit),
  onSwitch: (on) => diagnosticsService()?.watchFreezes(on),
})
// What the running app tells the tools while the access is on (docs/AUDIT.md). It only looks, and nothing of it exists before.
const auditLive = createLive({
  userData: () => app.getPath('userData'),
  version: app.getVersion(),
  startedAt: Date.now() - Math.round(process.uptime() * 1000),
  roots: [app.getAppPath()],
  journal: audit.live,
  window: () => mainWindow,
  ask: (contents, question) => contents.send(IPC.auditAsk, question),
  openNote: () => currentSettings.lastOpenNotePath,
  windows: () => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()).map((win) => ({
    kind: win === mainWindow ? 'main' : win === subjectBookWindow ? 'book' : /#note-popout=/u.test(win.webContents.getURL()) ? 'note' : 'other',
    visible: win.isVisible(), minimized: win.isMinimized(), focused: win.isFocused(), fullscreen: win.isFullScreen(), loading: win.webContents.isLoading(), crashed: win.webContents.isCrashed(),
  })),
  processes: () => app.getAppMetrics().map((item) => ({ kind: { Browser: 'main', Tab: 'window', GPU: 'gpu' }[item.type] ?? 'helper', megabytes: Math.round((item.memory?.workingSetSize ?? 0) / 1024), cpuPercent: Math.round((item.cpu?.percentCPUUsage ?? 0) * 10) / 10 })),
})
// The access for an agent (docs/AUDIT.md). Only a yes in this dialog begins it: no page, setting, link, add-on or command.
const auditAccess = createAccessHost({
  userData: () => app.getPath('userData'),
  version: app.getVersion(),
  launch: { packaged: app.isPackaged, appImage: process.env.APPIMAGE || '', portable: process.platform === 'win32' && Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR), execPath: process.execPath, platform: process.platform },
  confirm: async ({ minutes, until }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    const language = currentUiLanguage()
    const say = (text) => localizeText(text, language)
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: say('Prüfzugriff'),
      message: say({ 15: 'Prüfzugriff für 15 Minuten einschalten?', 60: 'Prüfzugriff für 1 Stunde einschalten?', 240: 'Prüfzugriff für 4 Stunden einschalten?', 480: 'Prüfzugriff für 8 Stunden einschalten?' }[minutes]),
      detail: [
        say('Ein AI-Programm auf diesem Computer kann dann das Protokoll, die Einstellungen, den Sync-Stand und alle Notizen lesen, mit Namen und Text, und das Fenster von FaNotes ansehen. An Notizen und Einstellungen ändert es nichts.'),
        say('Die in FaNotes gespeicherten Passwörter und Schlüssel sieht es nicht. Was du in Notizen geschrieben hast, sieht es.'),
        say('Was es liest, kann es an seinen Anbieter senden.'),
        say('Berichte ohne Notiztext bleiben auch nach dem Zugriff auf diesem Gerät, etwa 90 Tage.'),
        say('Er endet um {time}, oder wenn du FaNotes schließt.').replace('{time}', clockTime(until, language)),
      ].join('\n\n'),
      buttons: [say('Abbrechen'), say('Einschalten')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    return response === 1
  },
  begun: ({ until }) => {
    if (!Notification.isSupported()) return
    const language = currentUiLanguage()
    new Notification({ title: localizeText('Prüfzugriff eingeschaltet', language), body: localizeText('Aktiv bis {time}. Beenden kannst du ihn in jedem Fenster von FaNotes.', language).replace('{time}', clockTime(until, language)), silent: true }).show()
  },
  changed: (state) => {
    auditTitles.refresh()
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.auditAccessChanged, state)
  },
  record: (event, details) => audit.access(event, details),
  live: auditLive,
})
const clockTime = (time, language) => new Date(time).toLocaleTimeString({ de: 'de-CH', fr: 'fr-CH', it: 'it-CH' }[language] ?? 'en-GB', { hour: '2-digit', minute: '2-digit' })
const auditTitles = createTitles(() => (auditAccess.state().on ? `${localizeText('Prüfzugriff', currentUiLanguage())} · ` : ''))
process.on('unhandledRejection', (reason) => {
  console.error('FaNotes: unbehandelte Promise:', reason instanceof Error ? reason.stack ?? reason.message : reason)
  diagnosticsService()?.recordMainException('unhandledRejection', reason)
  audit.crashed('rejection', reason)
})
process.on('uncaughtException', (error) => {
  console.error('FaNotes: unbehandelte Ausnahme:', error?.stack ?? error)
  diagnosticsService()?.recordMainException('uncaughtException', error)
  audit.crashed('exception', error)
})
let appQuitting = false
// An automated run (checks, CI, remote control) never sends anything, whatever the settings say.
const testRun = diagnostics.isTestRun({ packaged: app.isPackaged })
// Milliseconds since the program began; they travel with the start time, so a slow start shows where it waited.
const startPhases = {}
const markStartPhase = (phase) => {
  if (startPhases[phase] !== undefined) return
  startPhases[phase] = process.uptime() * 1000
  audit.startPhase(phase, startPhases[phase])
  if (startupMeasured) diagnosticsServiceInstance?.startPhase(phase, startPhases[phase])
}
// Chromium asks the accessibility bus and the keyring with blocking calls; a service that hangs would freeze the app.
const accessibilityGuard = process.platform === 'linux'
  ? createAccessibilityGuard({ enableAccessibility: () => app.setAccessibilitySupportEnabled(true), warn: (message) => console.warn(message) })
  : null
accessibilityGuard?.start()
const keyringGuard = createKeyringGuard({ safeStorage, warn: (message) => console.warn(message) })
/** Before any safeStorage call: false when the keyring does not answer (it then counts as not available). */
const keyringReady = async () => {
  const ready = await keyringGuard.ready()
  diagnosticsServiceInstance?.enter('keyring')
  return ready
}
// FANOTES_TEST_DIAG (test harness only) makes every process loss and window close visible on stderr.
const testDiag = (...parts) => { if (process.env.FANOTES_TEST_DIAG) console.error('[test-diag]', ...parts) }
app.on('child-process-gone', (_event, details) => {
  testDiag('child-process-gone', JSON.stringify(details ?? {}))
  diagnosticsService()?.recordProcessGone('child-process-gone', details)
  audit.processGone('helper', details, appQuitting)
  if (!details || details.type === 'Utility') return
  console.warn(`FaNotes: Hilfsprozess beendet (${details.type}, ${details.reason}).`)
})

// Send data: created lazily so a crash during early startup can still be recorded (once settings load).
let diagnosticsServiceInstance = null
let startupMeasured = false
function diagnosticsService() {
  if (diagnosticsServiceInstance) return diagnosticsServiceInstance
  try {
    diagnosticsServiceInstance = diagnostics.createDiagnosticsService({
      dir: app.getPath('userData'),
      getSettings: () => currentSettings,
      appInfo: () => ({ version: app.getVersion(), platform: process.platform === 'win32' ? 'windows' : process.platform, arch: process.arch, language: String(currentSettings.uiLanguage === 'system' ? app.getLocale() : currentSettings.uiLanguage).slice(0, 2) }),
      appRoots: [app.getAppPath(), __dirname],
      // Helpers are killed (SIGTERM, exit 15) on every quit; that is not a crash.
      isQuitting: () => appQuitting,
      testRun,
      onFreeze: (ms, op) => audit.frozen(ms, op),
      onNoFreeze: (events) => audit.notFrozen(events),
      isVisible: () => BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && window.isVisible() && !window.isMinimized()),
      isOnline: () => net.isOnline(),
      isIdle: () => {
        try {
          if (powerMonitor.getSystemIdleTime() >= diagnostics.IDLE_SECONDS) return true
        } catch { /* not available before ready */ }
        return !BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused())
      },
      memory: () => {
        const metrics = app.getAppMetrics()
        const mb = (kb) => Math.round(kb / 1024 / 10) * 10
        // Per process kind, so a 1.6 GB total can be traced to the renderer, the GPU or a helper.
        const byType = { main: 0, renderer: 0, gpu: 0, utility: 0, other: 0 }
        for (const item of metrics) {
          const kind = item.type === 'Browser' ? 'main' : item.type === 'Tab' ? 'renderer' : item.type === 'GPU' ? 'gpu' : item.type === 'Utility' ? 'utility' : 'other'
          byType[kind] += item.memory?.workingSetSize ?? 0
        }
        // Software canvas on a blocklisted driver turns a repaint of 500 ms into seconds: say how the graphics run.
        let gpu = null
        try { gpu = require('./gpu-status.cjs').gpuSummary(app.getGPUFeatureStatus(), process.argv) } catch { /* not available */ }
        return {
          ...(gpu ? { gpu } : {}),
          byType: Object.fromEntries(Object.entries(byType).map(([kind, kb]) => [kind, mb(kb)])),
          processes: metrics.length,
          totalMb: mb(metrics.reduce((sum, item) => sum + (item.memory?.workingSetSize ?? 0), 0)),
          mainRssMb: mb(process.memoryUsage().rss / 1024),
        }
      },
      post: (url, body, headers, signal) => net.fetch(url, { method: 'POST', headers, body, signal, redirect: 'error', cache: 'no-store', credentials: 'omit' }),
    })
  } catch (error) {
    console.warn('FaNotes: Diagnose konnte nicht gestartet werden:', error?.message ?? error)
  }
  return diagnosticsServiceInstance
}

const IPC = Object.freeze({
  diagnosticsRecord: 'fanotes:diagnostics-record',
  diagnosticsStatus: 'fanotes:diagnostics-status',
  diagnosticsPreview: 'fanotes:diagnostics-preview',
  diagnosticsResetId: 'fanotes:diagnostics-reset-id',
  diagnosticsDeleteRemote: 'fanotes:diagnostics-delete-remote',
  auditRecord: 'fanotes:audit-record',
  auditJournal: 'fanotes:audit-journal',
  auditAccess: 'fanotes:audit-access',
  auditAccessChanged: 'fanotes:audit-access-changed',
  auditAsk: 'fanotes:audit-ask',
  auditAnswer: 'fanotes:audit-answer',
  handwritingLearning: 'fanotes:handwriting-learning',
  bootstrap: 'fanotes:bootstrap',
  rendererReady: 'fanotes:renderer-ready',
  completeOnboarding: 'fanotes:complete-onboarding',
  getCachedTree: 'fanotes:get-cached-tree',
  getFastTree: 'fanotes:get-fast-tree',
  selectVault: 'fanotes:select-vault',
  getTree: 'fanotes:get-tree',
  readFile: 'fanotes:read-file',
  readNoteTagSources: 'fanotes:read-note-tag-sources',
  rememberNoteTags: 'fanotes:remember-note-tags',
  shareSource: 'fanotes:share-source',
  writeFile: 'fanotes:write-file',
  readRecognitionModel: 'fanotes:read-recognition-model',
  writeRecognitionModel: 'fanotes:write-recognition-model',
  readPdfOcr: 'fanotes:read-pdf-ocr',
  writePdfOcr: 'fanotes:write-pdf-ocr',
  readPageText: 'fanotes:read-page-text',
  writePageText: 'fanotes:write-page-text',
  recognizeIndexLine: 'fanotes:recognize-index-line',
  getOcrIndexInfo: 'fanotes:get-ocr-index-info',
  createNote: 'fanotes:create-note',
  convertFamdNotes: 'fanotes:convert-famd-notes',
  createFolder: 'fanotes:create-folder',
  setFolderColor: 'fanotes:set-folder-color',
  storyRead: 'fanotes:story-read',
  storyWrite: 'fanotes:story-write',
  storyList: 'fanotes:story-list',
  storyCreate: 'fanotes:story-create',
  setFileColor: 'fanotes:set-file-color',
  getFolderLocations: 'fanotes:get-folder-locations',
  pickFolderLocation: 'fanotes:pick-folder-location',
  setFolderLocations: 'fanotes:set-folder-locations',
  renameEntry: 'fanotes:rename-entry',
  duplicateFolder: 'fanotes:duplicate-folder',
  moveEntry: 'fanotes:move-entry',
  trashEntry: 'fanotes:trash-entry',
  filesGoneWith: 'fanotes:files-gone-with',
  famdOwner: 'fanotes:whose-famd',
  pdfOwnName: 'fanotes:pdf-own-name',
  entryMissing: 'fanotes:entry-missing',
  restoreTrashed: 'fanotes:restore-trashed',
  search: 'fanotes:search',
  saveDrawing: 'fanotes:save-drawing',
  listDrawings: 'fanotes:list-drawings',
  readDrawing: 'fanotes:read-drawing',
  readFamdInk: 'fanotes:read-famd-ink',
  readBareInk: 'fanotes:read-bare-ink',
  readInkJudgement: 'fanotes:read-ink-judgement',
  inkNoteTaken: 'fanotes:ink-note-taken',
  hasInkReading: 'fanotes:has-ink-reading',
  nextUnreadInk: 'fanotes:next-unread-ink',
  saveInkReading: 'fanotes:save-ink-reading',
  readPdfSidePages: 'fanotes:read-pdf-side-pages',
  writePdfSidePages: 'fanotes:write-pdf-side-pages',
  resolvePdfFrame: 'fanotes:resolve-pdf-frame',
  readNotePageStats: 'fanotes:read-note-page-stats',
  notePdfFile: 'fanotes:note-pdf-file',
  readAccountStats: 'fanotes:read-account-stats',
  writeAccountStats: 'fanotes:write-account-stats',
  readNotePaperStyle: 'fanotes:read-note-paper-style',
  setNotePaperStyle: 'fanotes:set-note-paper-style',
  readNoteLinks: 'fanotes:read-note-links',
  writeNoteLinks: 'fanotes:write-note-links',
  readNoteBackups: 'fanotes:read-note-backups',
  readNoteBackupSummary: 'fanotes:read-note-backup-summary',
  writeNoteBackups: 'fanotes:write-note-backups',
  writeNoteTextFields: 'fanotes:write-note-text-fields',
  mergeNoteTextFields: 'fanotes:merge-note-text-fields',
  writeNoteAnnotations: 'fanotes:write-note-annotations',
  readNoteCompanion: 'fanotes:read-note-companion',
  readSubjectBooks: 'fanotes:read-subject-books',
  writeSubjectBooks: 'fanotes:write-subject-books',
  readToolbarProfiles: 'fanotes:read-toolbar-profiles',
  readSchoolSubjects: 'fanotes:read-school-subjects',
  writeSchoolSubjects: 'fanotes:write-school-subjects',
  writeToolbarProfiles: 'fanotes:write-toolbar-profiles',
  importSubjectBook: 'fanotes:import-subject-book',
  openSubjectBookPopout: 'fanotes:open-subject-book-popout',
  closeSubjectBookPopout: 'fanotes:close-subject-book-popout',
  importWorksheet: 'fanotes:import-worksheet',
  importWorksheetFromData: 'fanotes:import-worksheet-from-data',
  importPdfNote: 'fanotes:import-pdf-note',
  importFiles: 'fanotes:import-files',
  importOfficeDocument: 'fanotes:import-office-document',
  readOfficeSource: 'fanotes:read-office-source',
  createPdfNoteFromBytes: 'fanotes:create-pdf-note-from-bytes',
  pickPdfToInsert: 'fanotes:pick-pdf-to-insert',
  appendPdfNoteBytes: 'fanotes:append-pdf-note-bytes',
  restorePdfNoteBytes: 'fanotes:restore-pdf-note-bytes',
  importDroppedFile: 'fanotes:import-dropped-file',
  importOneNote: 'fanotes:import-onenote',
  importOneNotePages: 'fanotes:import-onenote-pages',
  cancelOneNoteImport: 'fanotes:cancel-onenote-import',
  closeOneNote: 'fanotes:close-onenote',
  oneNoteProgress: 'fanotes:onenote-progress',
  readWorksheet: 'fanotes:read-worksheet',
  readWorksheetHtml: 'fanotes:read-worksheet-html',
  saveWorksheet: 'fanotes:save-worksheet',
  deleteWorksheet: 'fanotes:delete-worksheet',
  worksheetJournal: 'fanotes:worksheet-journal',
  listNoteHistory: 'fanotes:list-note-history',
  readNoteHistory: 'fanotes:read-note-history',
  managedNoteVersions: 'fanotes:managed-note-versions',
  keepNoteHistoryPoint: 'fanotes:keep-note-history-point',
  listOtherNoteHistories: 'fanotes:list-other-note-histories',
  copyNoteHistory: 'fanotes:copy-note-history',
  storageUse: 'fanotes:storage-use',
  freeStorage: 'fanotes:free-storage',
  restoreNoteHistoryFiles: 'fanotes:restore-note-history-files',
  exportNotePdf: 'fanotes:export-note-pdf',
  renderNoteHtmlPdf: 'fanotes:render-note-html-pdf',
  cancelNoteHtmlPdf: 'fanotes:render-note-html-pdf-cancel',
  readAssetDataUrl: 'fanotes:read-asset-data-url',
  readAssetBytes: 'fanotes:read-asset-bytes',
  readHtmlFile: 'fanotes:read-html-file',
  externalFile: 'fanotes:external-file',
  markdownDefault: 'fanotes:markdown-default',
  storeHtmlImage: 'fanotes:store-html-image',
  loadSpellingResources: 'fanotes:load-spelling-resources',
  loadSpellingWordCandidates: 'fanotes:load-spelling-word-candidates',
  loadHandwritingRecognitionResources: 'fanotes:load-handwriting-recognition-resources',
  recognizeNativeHandwritingLine: 'fanotes:recognize-native-handwriting-line',
  recognizeInkLine: 'fanotes:recognize-ink-line',
  inkPersonalModel: 'fanotes:ink-personal-model',
  enhancedMathGetState: 'fanotes:enhanced-math-get-state',
  enhancedMathInstall: 'fanotes:enhanced-math-install',
  enhancedMathRecognize: 'fanotes:enhanced-math-recognize',
  qwenVisionGetState: 'fanotes:qwen-vision-get-state',
  qwenVisionInstall: 'fanotes:qwen-vision-install',
  qwenVisionRecognize: 'fanotes:qwen-vision-recognize',
  lmStudioListModels: 'fanotes:lm-studio-list-models',
  lmStudioTransform: 'fanotes:lm-studio-transform',
  aiListModels: 'fanotes:ai-list-models',
  aiTransform: 'fanotes:ai-transform',
  aiAsk: 'fanotes:ai-ask',
  aiTest: 'fanotes:ai-test',
  aiChat: 'fanotes:ai-chat',
  aiCancel: 'fanotes:ai-cancel',
  aiStream: 'fanotes:ai-stream',
  aiCapabilities: 'fanotes:ai-capabilities',
  aiCli: 'fanotes:ai-cli',
  grokBuild: 'fanotes:grok-build',
  mcpLocal: 'fanotes:mcp-local',
  loadSecureSettings: 'fanotes:load-secure-settings',
  secretsEncrypted: 'fanotes:secrets-encrypted',
  saveSettings: 'fanotes:save-settings',
  resetAppData: 'fanotes:reset-app-data',
  updateGetState: 'fanotes:update-get-state',
  updateCheck: 'fanotes:update-check',
  updateDownload: 'fanotes:update-download',
  updateInstall: 'fanotes:update-install',
  updateInstallLater: 'fanotes:update-install-later',
  revealInFolder: 'fanotes:reveal-in-folder',
  openOutside: 'fanotes:open-outside',
  showFanoteContents: 'fanotes:fanote-show-contents',
  fanoteFlushArchive: 'fanotes:fanote-flush-archive',
  windowNotes: 'fanotes:read-window-notes',
  noteReplaced: 'fanotes:note-replaced',
  takeReplacedNote: 'fanotes:take-replaced-note',
  showsReplacedNote: 'fanotes:read-replaced-note-shown',
  openExternal: 'fanotes:open-external',
  schoolFetch: 'fanotes:school-fetch',
  schoolNotify: 'fanotes:school-notify',
  schoolOpen: 'fanotes:school-open',
  beforeClose: 'fanotes:before-close',
  shareOpen: 'fanotes:share-open',
  shareOpenPending: 'fanotes:share-open-pending',
  noteOpen: 'fanotes:note-open',
  noteOpenPending: 'fanotes:note-open-pending',
  pickFanoteFiles: 'fanotes:pick-fanote-files',
  openFanotePaths: 'fanotes:open-fanote-paths',
  osSearchSync: 'fanotes:os-search-sync',
  osSearchSetup: 'fanotes:os-search-setup',
  getOsSearchStatus: 'fanotes:get-os-search-status',
  vaultChanged: 'fanotes:vault-changed',
  confirmClose: 'fanotes:confirm-close',
  cancelClose: 'fanotes:cancel-close',
  requestClose: 'fanotes:request-close',
  rememberedWritten: 'fanotes:remembered-written',
  closeCheck: 'fanotes:close-check',
  unsavedReport: 'fanotes:unsaved-report',
  unsavedKeep: 'fanotes:unsaved-keep',
  unsavedExport: 'fanotes:unsaved-export',
  unsavedList: 'fanotes:unsaved-list',
  unsavedRestore: 'fanotes:unsaved-restore',
  unsavedDiscard: 'fanotes:unsaved-discard',
  editCommand: 'fanotes:edit-command',
  captureWindow: 'fanotes:capture-window',
  captureRect: 'fanotes:capture-rect',
  desktopThemeGet: 'fanotes:desktop-theme-get',
  desktopThemeChanged: 'fanotes:desktop-theme-changed',
  setFullscreen: 'fanotes:window-fullscreen',
  uiZoom: 'fanotes:ui-zoom',
  tabletDetect: 'fanotes:tablet-detect',
  displayModeGet: 'fanotes:display-mode-get',
  displayModeSet: 'fanotes:display-mode-set',
  fullscreenChanged: 'fanotes:window-fullscreen-changed',
  renderPdfPage: 'fanotes:render-pdf-page',
  fanoteArchiveWritten: 'fanotes:fanote-archive-written',
  noteLayerSaved: 'fanotes:note-layer-saved',
  fanotePreviewRequest: 'fanotes:fanote-preview-request',
  fanotePreviewAck: 'fanotes:fanote-preview-ack',
  fanotePreviewResult: 'fanotes:fanote-preview-result',
})

const DEFAULT_SETTINGS = Object.freeze({
  uiLanguage: 'system',
  theme: 'light',
  workspaceBackground: 'clean',
  accent: '#2a6f97',
  accentSecondary: '#6b7280',
  uiFont: 'Inter, ui-sans-serif, system-ui',
  editorFont: 'JetBrains Mono, ui-monospace, monospace',
  editorFontSize: 16,
  previewFontSize: 17,
  lineHeight: 1.72,
  readableLineLength: true,
  contentWidth: 820,
  storiesEnabled: false,
  showLineNumbers: false,
  spellcheck: true,
  autocorrect: true,
  autosaveDelay: 750,
  sidebarWidth: 286,
  rightPanelWidth: 286,
  compactMode: false,
  glassEffects: false,
  reduceMotion: false,
  viewZoomSpeed: 5,
  viewZoomMax: 800,
  viewZoomMaxMigrated: true,
  addonSource: 'Nikoheld/FaNotes-Addons#main',
  addonsAutoUpdate: true,
  syncAutomatic: true,
  syncVaultEnabled: true,
  syncDeviceName: '',
  syncExcludedFolders: '',
  mcpEnabled: false,
  mcpWriteAccess: false,
  mcpHttpEnabled: false,
  mcpExcludedFolders: '',
  osSearchEnabled: true,
  syncHandwritingModel: false,
  syncNoteHistory: false,
  schoolNotify: true,
  schoolNotifyGrades: true,
  schoolNotifyTimetable: true,
  schoolNotifyExams: true,
  schoolNotifyShowGrade: false,
  syncAttachments: true,
  shareMode: 'copy',
  shareRecent: '',
  deviceUsername: '',
  profileOwnerId: '',
  profileUsername: '',
  profilePublic: false,
  marginTranscript: true,
  showWordCount: true,
  hideMarkdownKeyButtons: false,
  showFormattingMarks: false,
  pdfFormFields: true,
  pdfFormFieldsMigrated: true,
  toolbarPosition: 'top',
  showOutline: true,
  defaultFolder: 'Eingang',
  dateFormat: 'YYYY-MM-DD',
  paperStyle: 'dots',
  paperSquareMm: 0,
  penColor: '#202333',
  penWidth: 3.5,
  pressureEnabled: true,
  penOnly: defaultPenOnlyForPlatform(process.platform),
  tabletButtons: { ...DEFAULT_TABLET_BUTTON_ACTIONS },
  penBindings: { device: 'auto', profiles: {} },
  smoothing: 0.68,
  beautifyHandwriting: false,
  beautifyStrength: 'subtle',
  scribbleEraseSensitivity: 50,
  shapeSnapSensitivity: 50,
  turnSnapDegrees: 1,
  recognitionMode: 'auto',
  lastRecognitionMode: 'text',
  recognitionLanguage: 'de',
  keepDrawingAfterInsert: true,
  autoCheckUpdates: true,
  autoDownloadUpdates: true,
  installUpdatesOnQuit: true,
  backgroundUpdates: true,
  updateChannel: channelForPackagedVersion(app.getVersion()),
  channelAutoStableDoneAt: '',
  memoryBudgetMb: 0,
  ocrThreadLimit: 0,
  desktopOcrModel: 'extended',
  enhancedMathRecognition: false,
  enhancedMathLicenseAccepted: false,
  qwenVisionRecognition: false,
  qwenVisionLicenseAccepted: false,
  experimentalHandwritingToText: false,
  experimentalHandwritingToTextSeenVersion: '',
  whatsNewSeenVersion: '',
  experimentalHomeworkApi: false,
  experimentalRemoteSupport: false,
  experimentalNoteBackup: false,
  experimentalFanoteFormat: true,
  experimentalSendData: false,
  ...diagnostics.DIAGNOSTICS_SETTING_DEFAULTS,
  lastOpenNotePath: '',
  homeworkApiChannelId: '',
  homeworkApiSecret: '',
  ocrModelKeepAliveSeconds: 120,
  backgroundTaskLimit: 0,
  lmStudioBaseUrl: 'http://127.0.0.1:1234',
  lmStudioModel: '',
  lmStudioApiToken: '',
  aiProvider: 'lmstudio',
  aiProviderOrder: '',
  aiCliProviders: '',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: '',
  ollamaApiToken: '',
  openAiModel: '',
  openAiApiKey: '',
  geminiModel: '',
  geminiApiKey: '',
  anthropicModel: '',
  anthropicApiKey: '',
  grokModel: '',
  grokApiKey: '',
  grokUsage: 'api',
  grokBuildAccessToken: '',
  grokBuildRefreshToken: '',
  grokBuildExpiresAt: 0,
  openCodeBaseUrl: 'http://127.0.0.1:4096',
  openCodeModel: '',
  openCodeUsername: 'opencode',
  openCodePassword: '',
  customCss: '',
})

// The share list (links and their owner keys) is stored like the secrets; share-list.cjs says how it is merged.
const SECRET_LIST_SETTING_KEYS = Object.freeze(['shareRecent'])
const SECRET_SETTING_KEYS = Object.freeze([
  'lmStudioApiToken',
  'ollamaApiToken',
  'openAiApiKey',
  'geminiApiKey',
  'anthropicApiKey',
  'grokApiKey',
  'grokBuildAccessToken',
  'grokBuildRefreshToken',
  'openCodePassword',
  'homeworkApiSecret',
  ...SECRET_LIST_SETTING_KEYS,
])
// API keys survive restarts, updates and a settings reset: system keyring first, a private-file fallback otherwise
// (secret-settings.cjs). The AI provider setup is what a full reset keeps.
const AI_SECRET_SETTING_KEYS = Object.freeze(['lmStudioApiToken', 'ollamaApiToken', 'openAiApiKey', 'geminiApiKey', 'anthropicApiKey', 'grokApiKey', 'grokBuildAccessToken', 'grokBuildRefreshToken', 'openCodePassword'])
const AI_KEPT_SETTING_KEYS = Object.freeze([
  ...AI_SECRET_SETTING_KEYS, 'aiProvider', 'aiProviderOrder', 'aiCliProviders', 'lmStudioBaseUrl', 'lmStudioModel', 'ollamaBaseUrl', 'ollamaModel',
  'openAiModel', 'geminiModel', 'anthropicModel', 'grokModel', 'grokUsage', 'grokBuildExpiresAt', 'openCodeBaseUrl', 'openCodeModel', 'openCodeUsername',
])
let secretSettingsInstance = null
function secretSettings() {
  secretSettingsInstance ??= require('./secret-settings.cjs').createSecretSettings({ safeStorage, blocked: () => keyringGuard.blocked(), keys: SECRET_SETTING_KEYS, lists: { shareRecent: shareList.SHARE_LIST_SETTING }, warn: (message) => console.warn(message) })
  return secretSettingsInstance
}

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.famd'])
const MAX_FAMD_BYTES = 40 * 1024 * 1024
const IMAGE_MIME_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
])
// Scanned school books easily pass 100 MB. 512 MB crosses IPC as one buffer; sync, sharing, document
// text extraction and the PDFium sidecar keep their own lower limits.
const MAX_PDF_FILE_BYTES = 512 * 1024 * 1024
// A data URL is a single string: base64 of a larger file would exceed what V8 can hold.
const MAX_DATA_URL_SOURCE_BYTES = 128 * 1024 * 1024
const WORKSHEET_FORMATS = new Map([
  ['.png', { kind: 'image', mimeType: 'image/png', maxBytes: 32 * 1024 * 1024 }],
  ['.jpg', { kind: 'image', mimeType: 'image/jpeg', maxBytes: 32 * 1024 * 1024 }],
  ['.jpeg', { kind: 'image', mimeType: 'image/jpeg', maxBytes: 32 * 1024 * 1024 }],
  ['.webp', { kind: 'image', mimeType: 'image/webp', maxBytes: 32 * 1024 * 1024 }],
  ['.gif', { kind: 'image', mimeType: 'image/gif', maxBytes: 32 * 1024 * 1024 }],
  ['.pdf', { kind: 'pdf', mimeType: 'application/pdf', maxBytes: MAX_PDF_FILE_BYTES }],
  ['.html', { kind: 'html', mimeType: 'text/html', maxBytes: 128 * 1024 * 1024 }],
])
const HTML_FILE_EXTENSIONS = new Set(['.html', '.htm'])
const MAX_HTML_FILE_BYTES = 16 * 1024 * 1024
const TREE_ASSET_EXTENSIONS = new Set([
  ...IMAGE_MIME_TYPES.keys(),
  '.pdf',
  // Word, PowerPoint and spreadsheet files are listed; opening one converts it to a PDF note (see importOfficeDocument).
  ...Object.keys(officeEngines.OFFICE_KINDS),
  // Web pages: listed as files and shown read-only in a sandboxed view (src/components/HtmlFileView.tsx), never as a note.
  ...HTML_FILE_EXTENSIONS,
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.mp4',
  '.webm',
])
const TREE_EXTENSIONS = new Set([...MARKDOWN_EXTENSIONS, ...TREE_ASSET_EXTENSIONS])
// Writing-mode projects: `Name.story/` folders with JSON files inside.
const STORY_FILE = /^(.+\.story)\/((?:[A-Za-z0-9_-]{1,64}\/){0,3}[A-Za-z0-9_.-]{1,96}\.(?:json|md))$/iu
const MAX_STORY_FILE_BYTES = 16 * 1024 * 1024
const MAX_TEXT_BYTES = 16 * 1024 * 1024
const IMPORT_PICTURE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const IMPORT_ONENOTE_EXTENSIONS = new Set(['.one', '.onepkg', '.onetoc2'])
const MAX_IMAGE_BYTES = 32 * 1024 * 1024
const { assertWorksheetId } = worksheetDocument
const { validateWorksheetBytes, validateWorksheetDocument } = worksheetDocument.createWorksheetValidation({
  formats: WORKSHEET_FORMATS,
  internalDirectory: INTERNAL_VAULT_DIRECTORY,
  legacyInternalDirectory: LEGACY_INTERNAL_VAULT_DIRECTORY,
})
const decodePngDataUrl = (imageData) => worksheetDocument.decodePngDataUrl(imageData, MAX_IMAGE_BYTES)
// The most a handwriting page may weigh as JSON, in the renderer's save and in the records. A note file holds at most
// 32 Mi chars of packed samples (about 700,000 points); the same page as plain JSON is twice that or more, so the
// old 24 MiB refused every save of a page past 250,000 points that the note file would take.
const MAX_DRAWING_JSON_BYTES = 128 * 1024 * 1024
const MAX_WORKSHEET_JSON_BYTES = 4 * 1024 * 1024
const MAX_SEARCH_RESULTS = 250
const MAX_TREE_DEPTH = 80
const MAX_FOLDER_COLOR_BYTES = 512 * 1024
const MAX_FOLDER_COLOR_ENTRIES = 5000
const MAX_SUBJECT_BOOK_BYTES = 512 * 1024
const MAX_TOOLBAR_PROFILE_BYTES = 512 * 1024
const MAX_ONBOARDING_STATE_BYTES = 4096
const MAX_TREE_CACHE_BYTES = 24 * 1024 * 1024
const MAX_TREE_CACHE_ENTRIES = 100_000
const MAX_PARALLEL_TREE_IO = 24
const VAULT_REVALIDATION_INTERVAL_MS = 5_000
const ROOT_VALIDATION_LEASE_MS = 250
const CLOSE_WARNING_DELAY_MS = 12_000
// Logging off or shutting down never waits for a person: saving gets this long, then packing .fanote notes, then the app ends.
const SESSION_END_SAVE_MS = 3_000
const SESSION_END_PACK_MS = 3_000
const SESSION_END_EXIT_MS = 7_500
// How long a pop-out window may take to save before the main window's own close goes on without it.
const POPOUT_FLUSH_MS = 4_000
const { readFastTreeDirectory, readTreeDirectory } = createTreeReader({
  folderLocations,
  folderLocationMap: (vault) => folderLocationMap(vault),
  withTreeIoSlot: (operation) => withTreeIoSlot(operation),
  isListedTreeFile,
  isInsideRoot: (root, candidate) => isInsideRoot(root, candidate),
  mergeTreeEntries,
  mapFanoteTreeEntries,
  maxDepth: MAX_TREE_DEPTH,
  onLinkedListing: (place, entries) => rememberLinkedPlace(place, entries),
  standsAlone: (famd, note, archiveBeside) => looseInkStandsAlone(famd, note, archiveBeside),
})
const LEGACY_WELCOME_NOTE = `# Willkommen bei FaNotes

Deine Notizen liegen als normale Markdown-Dateien in diesem Ordner. Du kannst sie jederzeit auch mit anderen Editoren öffnen.

## Schnellstart

- Wähle links einen Bereich oder erstelle einen eigenen Ordner.
- Schreibe mit Tastatur oder Grafiktablett direkt auf derselben Notizseite.
- Importiere Bilder oder PDFs als Arbeitsblätter und fülle sie mit Textfeldern oder dem Stift aus.
- Konvertierte Mathematik wird als LaTeX gespeichert und sauber gesetzt dargestellt.
- Mit \`[[Notizname]]\` kannst du später Wissensseiten miteinander verbinden.

Viel Freude beim Lernen!
`
const WELCOME_NOTE = `# Willkommen bei FaNotes

Hier treffen **Markdown**, freie Handschrift und schön gesetzte Mathematik auf derselben ruhigen Notizseite zusammen. Jede Notiz ist eine eigene Datei in deinem Vault und lässt sich jederzeit als PDF, Word oder Markdown ausgeben.

## Schnellstart

- Wähle links einen Bereich oder erstelle einen eigenen Ordner.
- Schreibe mit Tastatur oder Grafiktablett direkt auf derselben Notizseite.
- Importiere Bilder oder PDFs als Arbeitsblätter und fülle sie mit Textfeldern oder dem Stift aus.
- Konvertierte Mathematik wird als LaTeX gespeichert und sauber gesetzt dargestellt.
- Mit \`[[Notizname]]\` kannst du später Wissensseiten miteinander verbinden.

## Handschrift: schreiben wie auf Papier

1. Öffne eine Notiz und aktiviere oben den **Stift**.
2. Schreibe mit Grafiktablett, Touch-Stift oder Maus direkt auf die sichtbare Seite. Tastaturtext und Tinte bleiben dabei in derselben Ansicht.
3. Stiftfarbe, Breite, Druckempfindlichkeit, Glättung und Papierart findest du unter **Einstellungen → Stift & Erkennung**.

Deine Striche werden als editierbare Tinte automatisch im Vault gespeichert. Eine Seite darf vollständig handschriftlich bleiben – eine Umwandlung in Text ist niemals Pflicht.

### Natürlich löschen

- Kritzele ein geschriebenes Wort oder einen Zeichenbereich mehrfach hin und her durch, um ihn direkt zu löschen.
- Unter **Durchkritzel-Empfindlichkeit** stellst du von 0 bis 100 Prozent ein, wie gründlich du dafür kritzeln musst.
- Für einzelne Striche gibt es weiterhin den Radierer. Mit **Strg+Z** holst du eine versehentliche Löschung sofort zurück.

### Handschrift erkennen und konvertieren

- FaNotes erstellt im Hintergrund eine lokale, unsichtbare Transkription. Dadurch findet die Vault-Suche auch noch nicht konvertierte Handschrift, ohne das Aussehen der Seite zu verändern.
- Mit **Bereich konvertieren** rahmst du nur die gewünschte Stelle ein; **Seite konvertieren** verarbeitet die gesamte Seite.
- **Automatisch** unterscheidet normale Sätze von Mathematik. Brüche, Wurzeln, Hoch- und Tiefstellungen sowie Grenzen an Summen und Integralen werden anhand ihrer räumlichen Anordnung gelesen.
- Die Standarderkennung funktioniert sofort ohne Training. In **GlyphenWerk** kannst du zusätzliche Beispiele deiner eigenen Schrift erfassen, testen und damit die Erkennung personalisieren.

### Mathematik mit dem Stift

- Der Mathematik-Löser kann einen handschriftlichen Term nach einem Doppeltipp vereinfachen oder eine Gleichung lösen.
- Der Mathematik-Korrigierer prüft einen eingerahmten Rechenweg Schritt für Schritt und markiert nur sicher nachweisbare Fehler.
- Nach persönlichem GlyphenWerk-Training kann **Text → Handschrift** getippten Text oder berechnete Lösungen als variierende, verbundene Tinte einfügen.

> Alles bleibt lokal: sichtbare Tinte, Suchtranskription und persönliches Training verlassen dein Gerät nicht durch FaNotes.

## Kleine Handschrift-Übung

- [ ] Schreibe ein Wort mit dem Stift und lösche es durch Durchkritzeln.
- [ ] Schreibe einen kurzen Satz und finde ihn anschließend über die Suche.
- [ ] Schreibe einen Bruch oder eine Wurzel und probiere **Bereich konvertieren** aus.

Viel Freude beim Festhalten deiner Gedanken!
`
const WELCOME_NOTE_EN = `# Welcome to FaNotes

This calm note page brings **Markdown**, free handwriting, and beautifully typeset mathematics together. Every note is a file of its own in your vault and can be exported as PDF, Word or Markdown at any time.

## Quick start

- Choose an area on the left or create your own folder.
- Write with the keyboard or a drawing tablet directly on the same note page.
- Import images or PDFs as worksheets and fill them in with text boxes or your pen.
- Converted mathematics is stored as LaTeX and displayed with clean typesetting.
- Use \`[[Note name]]\` to connect knowledge pages later.

## Handwriting: write as you would on paper

1. Open a note and enable the **Pen** at the top.
2. Write directly on the visible page with a drawing tablet, touch pen, or mouse. Typed text and ink stay in the same view.
3. Pen color, width, pressure sensitivity, smoothing, and paper style are available under **Settings → Pen & Recognition**.

Your strokes are saved automatically as editable ink in the vault. A page can remain entirely handwritten—converting it to text is always optional.

### Erase naturally

- Scribble back and forth over a written word or area several times to erase it directly.
- Use **Scribble erase sensitivity** from 0 to 100 percent to control how thoroughly you need to scribble.
- The eraser remains available for individual strokes. Press **Ctrl+Z** to restore something you erased by accident.

### Recognize and convert handwriting

- FaNotes creates a local, invisible transcript in the background. Vault search can therefore find handwriting that has not been converted yet without changing how the page looks.
- Use **Convert selection** to frame only the area you want; **Convert page** processes the complete page.
- **Automatic** distinguishes ordinary sentences from mathematics. Fractions, roots, superscripts, subscripts, and limits on sums and integrals are read from their spatial arrangement.
- Standard recognition works immediately without training. In **GlyphenWerk**, you can capture and test examples of your own writing to personalize recognition.

### Mathematics with the pen

- After a double-tap, the math solver can simplify a handwritten expression or solve an equation.
- The math checker reviews a selected calculation step by step and marks only errors that can be proven reliably.
- After personal GlyphenWerk training, **Text → Handwriting** can insert typed text or calculated solutions as naturally varying, connected ink.

> Everything stays local: visible ink, search transcripts, and personal training never leave your device through FaNotes.

## A short handwriting exercise

- [ ] Write a word with the pen and erase it by scribbling over it.
- [ ] Write a short sentence, then find it through search.
- [ ] Write a fraction or root and try **Convert selection**.

Enjoy capturing your thoughts!
`

let mainWindow = null
let subjectBookWindow = null
let allowWindowClose = false
let closeFallbackTimer = null
let closeWarningDialogOpen = false
let closeWarningDialogAbortController = null
let closeWarningCycle = 0
let sessionShutdownHandlerInstalled = false
let currentVaultPath = null
let currentVaultGeneration = 0
let historyPrunedGeneration = -1
let validatedVaultGeneration = -1
let validatedVaultAt = 0
// Device and inode of the vault root, read when the vault was opened: a mount point that is empty because its drive went away has another one.
let vaultRootIdentity = null
let vaultRootRecording = Promise.resolve()
// The identity of every linked folder place, taken from a listing that showed something there (entryCertainlyMissing).
const linkedPlaceIdentities = new Map()
const GONE_SECOND_LOOK_MS = 300
// Drives seen mounted inside the vault (entry-presence.cjs).
const innerMounts = createMountMemory()
let welcomeNoteUpgradeGeneration = -1
let currentSettings = { ...DEFAULT_SETTINGS }

const currentUiLanguage = () => resolveLanguage(currentSettings.uiLanguage, app.isReady() ? app.getLocale() : '')
const localizedDialog = (options) => localizeDialogOptions(options, currentUiLanguage())
let currentOnboardingRequired = false
let configLoadPromise = null
// The vault config.json named (or the one in use since): persistConfig never writes null over it (QA D-1).
let lastKnownVaultPath = null
// config.json existed at startup (a profile that was used before), so a missing vault path is a lost one.
let configFileFound = false
let rememberedVaultPath = null
let startupPreparationError = null
let startupPreparationPromise = Promise.resolve()
let configWriteQueue = Promise.resolve()
let configMutationQueue = Promise.resolve()
let updateManager = null
/**
 * Set when the app itself asks to close in order to restart into a staged
 * update. The close goes through the normal renderer flush (notes, ink,
 * settings); only after the renderer confirmed it is the install helper
 * started. A request older than a minute is stale (the flush failed and the
 * user kept working), so a later manual quit does not relaunch by surprise.
 */
let updateRestartRequestedAt = 0
/** The "could not save" dialog is open in the window: the content is stored, and the window decides. */
let closeDialogOpen = false
/** A restart into an update was asked for before that dialog opened; it stays valid however long the dialog is open. */
let closeDialogRestart = false
/** The OS session ends (logoff, shutdown, SIGTERM): no dialog, no waiting. */
let sessionEnding = false
/** The app ends because the owner wants it to, not because its start failed: then an access for an agent ends with it. */
let closedByOwner = false
/** The user quit the app (not only closed the window): it ends once the window is gone, whatever else is open. */
let quitRequested = false
/** Unsaved text the window handed over before it was asked or while its saves were still running (see unsavedReport). */
let closeSnapshot = null
/** What the window reported last: the source of a copy when the profile could not store anything. */
let lastUnsavedReport = null
let updateManagerPromise = null
let updateLocks = null
let backgroundSchedulerSync = null
let aiProviderModule = null
let grokBuildLogin = null
let postStartupWorkStarted = false
let appDataResetInProgress = false
let protectedSettingsLoadPromise = null
const { beginFileMutationBarrier, pendingWrites: pendingVaultFileWrites, queueFileWrite, queueLogicalFileWrite, queueLogicalFileWrites } = createFileWriteCoordinator()
const folderColorMutationQueues = createKeyedQueue()
let activeTreeIo = 0
const treeIoWaiters = []
let nativeOcrHost = null
let nativeOcrIdleTimer = null
let nativeOcrModelPromise = null
let inkOcr = null
let enhancedMathService = null
let qwenVisionService = null

function enhancedMathRuntimePath() {
  const developmentOverride = process.env.FANOTES_CRISPEMBED_PATH?.trim()
  if (!app.isPackaged && developmentOverride) return path.resolve(developmentOverride)
  const executable = process.platform === 'win32' ? 'crispembed.exe' : 'crispembed'
  const optimized = process.platform === 'win32' ? 'crispembed-avx2.exe' : 'crispembed-avx2'
  const directory = app.isPackaged
    ? path.join(process.resourcesPath, 'native-math')
    : path.join(app.getAppPath(), 'native-math', `${process.platform}-${process.arch}`)
  return [path.join(directory, optimized), path.join(directory, executable)]
}

function getEnhancedMathService() {
  if (!enhancedMathService) {
    const { createEnhancedMathService } = require('./enhanced-math.cjs')
    enhancedMathService = createEnhancedMathService({
      userDataPath: app.getPath('userData'),
      runtimePath: enhancedMathRuntimePath,
    })
  }
  return enhancedMathService
}

function getQwenVisionService() {
  if (!qwenVisionService) {
    const { createQwenVisionService } = require('./qwen-vision.cjs')
    qwenVisionService = createQwenVisionService({
      userDataPath: app.getPath('userData'),
      workerPath: path.join(__dirname, 'qwen-vision-worker.py'),
    })
  }
  return qwenVisionService
}

function stopNativeOcr(reason) {
  if (nativeOcrIdleTimer) clearTimeout(nativeOcrIdleTimer)
  nativeOcrIdleTimer = null
  nativeOcrHost?.stop(reason)
}

function scheduleNativeOcrShutdown() {
  if (nativeOcrIdleTimer) clearTimeout(nativeOcrIdleTimer)
  const milliseconds = ocrKeepAliveMs(currentSettings.ocrModelKeepAliveSeconds)
  nativeOcrIdleTimer = setTimeout(() => {
    nativeOcrIdleTimer = null
    if (!nativeOcrHost?.pending) nativeOcrHost?.stop()
  }, milliseconds)
  nativeOcrIdleTimer.unref?.()
}

function ensureNativeOcrHost(model) {
  if (nativeOcrHost) return nativeOcrHost
  const { createNativeOcrHost, nativeOcrExecutable, nativeOcrRuntime } = require('./native-ocr.cjs')
  const location = { packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }
  nativeOcrHost = createNativeOcrHost({
    executable: nativeOcrExecutable(location),
    runtime: nativeOcrRuntime(location),
    model,
  })
  return nativeOcrHost
}

async function verifiedNativeOcrModel() {
  nativeOcrModelPromise ??= (async () => {
    const directory = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public', 'ocr')
    const manifestPath = path.join(directory, 'manifest.json')
    const manifestInfo = await fsp.lstat(manifestPath)
    if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink() || manifestInfo.size <= 0 || manifestInfo.size > 16 * 1024) {
      throw new Error('Ungültiges Handschriftmodell-Manifest.')
    }
    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
    const descriptor = manifest?.models?.desktop
    const charactersDescriptor = manifest?.characters
    if (
      manifest?.format !== 'fanotes-neural-handwriting-v3'
      || descriptor?.name !== 'PyLaia_IAM_CTC'
      || descriptor?.precision !== 'fp32'
      || typeof descriptor.file !== 'string'
      || !/^[a-z0-9][a-z0-9._-]*$/u.test(descriptor.file)
      || !Number.isSafeInteger(descriptor.size)
      || descriptor.size <= 0
      || descriptor.size > 32 * 1024 * 1024
      || !/^[a-f0-9]{64}$/u.test(descriptor.sha256)
      || typeof charactersDescriptor?.file !== 'string'
      || !/^[a-z0-9][a-z0-9._-]*$/u.test(charactersDescriptor.file)
      || !Number.isSafeInteger(charactersDescriptor.size)
      || charactersDescriptor.size <= 0
      || charactersDescriptor.size > 256 * 1024
      || !Number.isSafeInteger(charactersDescriptor.count)
      || !/^[a-f0-9]{64}$/u.test(charactersDescriptor.sha256)
    ) throw new Error('Unbekanntes natives Handschriftmodell.')
    // fanotes-ocr reads a filesystem path and cannot resolve an Electron app.asar
    // virtual path. electron-builder unpacks only this FP32 model; manifest,
    // characters and all browser models remain in app.asar, so the size and
    // SHA-256 the sidecar checks before building its session come from there.
    const nativeModelDirectory = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'dist', 'ocr')
      : directory
    const model = {
      path: path.join(nativeModelDirectory, descriptor.file),
      size: descriptor.size,
      sha256: descriptor.sha256,
    }
    const characterBytes = await fsp.readFile(path.join(directory, charactersDescriptor.file))
    if (
      characterBytes.length !== charactersDescriptor.size
      || crypto.createHash('sha256').update(characterBytes).digest('hex') !== charactersDescriptor.sha256
    ) throw new Error('Der native OCR-Zeichensatz ist beschädigt.')
    const characters = JSON.parse(characterBytes.toString('utf8'))
    if (
      !Array.isArray(characters)
      || characters.length !== charactersDescriptor.count
      || characters.some((character) => typeof character !== 'string' || Array.from(character).length !== 1)
    ) throw new Error('Der native OCR-Zeichensatz ist ungültig.')
    return { model, characters }
  })().catch((error) => {
    nativeOcrModelPromise = null
    throw error
  })
  return nativeOcrModelPromise
}

function inkOcrThreads(requested) {
  return ocrThreadCount({ cores: os.cpus().length, configuredLimit: currentSettings.ocrThreadLimit, requested })
}

function getInkOcr() {
  if (inkOcr) return inkOcr
  const { createInkOcr } = require('./ink-ocr.cjs')
  inkOcr = createInkOcr({
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    packaged: app.isPackaged,
    userDataPath: app.getPath('userData'),
    threadsFor: inkOcrThreads,
    keepAliveMs: () => ocrKeepAliveMs(currentSettings.ocrModelKeepAliveSeconds),
  })
  return inkOcr
}

function otherWindowInUse(sender) {
  const focused = BrowserWindow.getFocusedWindow()
  return Boolean(focused) && focused.webContents !== sender
}

async function recognizeInkLine(request) {
  if (!isPlainObject(request)) throw new Error('Die native OCR-Eingabe ist ungültig.')
  const source = request.input
  const input = source instanceof Float32Array
    ? source
    : source instanceof ArrayBuffer ? new Float32Array(source)
      : ArrayBuffer.isView(source) ? new Float32Array(source.buffer, source.byteOffset, Math.floor(source.byteLength / 4)) : null
  if (!input) throw new Error('Die native OCR-Eingabe ist ungültig.')
  const result = await getInkOcr().recognizeLine({
    input,
    width: request.width,
    height: request.height,
    threads: request.threads,
    model: request.model === 'personal' ? 'personal' : 'base',
  })
  return { logits: result.logits, dims: result.dims, engine: result.engine }
}

const OCR_INDEX_HOST_KEEP_ALIVE_SECONDS = 30
let ocrIndexHost = null
function getOcrIndexHost() {
  if (ocrIndexHost) return ocrIndexHost
  const { createOcrHost } = require('./ocr-host.cjs')
  ocrIndexHost = createOcrHost({
    BrowserWindow,
    ipcMain,
    pagePath: () => path.join(__dirname, '..', 'dist', 'ocr-host.html'),
    devUrl: () => trustedDevUrl(),
    preload: path.join(__dirname, 'ocr-host-preload.cjs'),
    configuredWorkers: () => Number(currentSettings.ocrThreadLimit),
    onBattery: () => { try { return powerMonitor.isOnBatteryPower() } catch { return false } },
    // Background indexing comes in bursts a few seconds apart: the model does not need to stay loaded for the
    // interactive keep-alive (up to 10 minutes) after the last line. Never longer than the user's setting.
    keepAliveMs: () => {
      return Math.min(ocrKeepAliveMs(currentSettings.ocrModelKeepAliveSeconds), OCR_INDEX_HOST_KEEP_ALIVE_SECONDS * 1_000)
    },
  })
  return ocrIndexHost
}

async function recognizeNativeOcrLine(request) {
  if (
    !isPlainObject(request)
    || !(request.input instanceof Float32Array)
    || !Number.isSafeInteger(request.width)
    || !Number.isSafeInteger(request.height)
    || request.width < 32
    || request.width > 4096
    || request.height !== 128
    || request.input.length !== request.width * request.height
  ) throw new Error('Die native OCR-Eingabe ist ungültig.')
  const threads = ocrThreadCount({
    cores: os.cpus().length,
    configuredLimit: currentSettings.ocrThreadLimit,
    requested: Number(request.threads),
  })
  const { model, characters } = await verifiedNativeOcrModel()
  if (nativeOcrIdleTimer) clearTimeout(nativeOcrIdleTimer)
  nativeOcrIdleTimer = null
  try {
    const result = await ensureNativeOcrHost(model).recognize({
      input: request.input,
      width: request.width,
      height: request.height,
      threads,
    })
    return { ...result, characters }
  } finally {
    scheduleNativeOcrShutdown()
  }
}

async function withTreeIoSlot(operation) {
  await new Promise((resolve) => {
    const enter = () => {
      activeTreeIo += 1
      resolve()
    }
    const configuredLimit = Number(currentSettings.backgroundTaskLimit)
    const parallelLimit = Number.isSafeInteger(configuredLimit) && configuredLimit >= 1
      ? Math.min(MAX_PARALLEL_TREE_IO, configuredLimit)
      : MAX_PARALLEL_TREE_IO
    if (activeTreeIo < parallelLimit) enter()
    else treeIoWaiters.push(enter)
  })
  try {
    return await operation()
  } finally {
    activeTreeIo -= 1
    treeIoWaiters.shift()?.()
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeSettings(candidate, base = DEFAULT_SETTINGS) {
  return sanitizeStoredSettings(candidate, base, DEFAULT_SETTINGS)
}

function applyExperimentalHandwritingGate(settings) {
  const version = app.getVersion()
  if (settings.experimentalHandwritingToTextSeenVersion === version) return settings
  return {
    ...settings,
    experimentalHandwritingToText: false,
    experimentalHandwritingToTextSeenVersion: version,
  }
}

function settingsForDisk(settings, { preserveProtectedSecrets = true } = {}) {
  return secretSettings().forDisk(settings, { preserve: preserveProtectedSecrets })
}

function settingsFromDisk(candidate) {
  return isPlainObject(candidate) ? secretSettings().fromDisk(candidate) : candidate
}

function secureSettingsSnapshot() {
  return Object.fromEntries(SECRET_SETTING_KEYS.map((key) => [key, currentSettings[key] ?? '']))
}

// Linux safeStorage may wake the desktop keyring and D-Bus service, so the stored secrets are read on demand (the AI
// settings, the AI actions) and not during ordinary note startup. A save before that keeps the stored values.
async function loadSecureSettings() {
  await readConfig()
  // In the config queue: a save or a vault switch that is writing must not put its older, blank copy over what is read here.
  protectedSettingsLoadPromise ??= (secretSettings().needsKeyring() ? keyringReady() : Promise.resolve()).then(() => queueConfigMutation(async () => {
    const { secrets } = secretSettings().load()
    // A value typed or saved in this session wins over the stored one.
    const fresh = Object.fromEntries(Object.entries(secrets).filter(([key]) => !currentSettings[key]))
    currentSettings = { ...currentSettings, ...fresh }
    // A share published before the stored list was read joins it.
    if (secrets.shareRecent) currentSettings.shareRecent = shareList.mergeShareLists(secrets.shareRecent, currentSettings.shareRecent)
    protectedSettingsLoadPromise = null
    // `protectedShares`: the list handed out is only a part, the rest cannot be read yet.
    return { ...secureSettingsSnapshot(), ...(secretSettings().partial('shareRecent') ? { protectedShares: true } : {}) }
  })).catch((error) => {
    protectedSettingsLoadPromise = null
    throw error
  })
  return protectedSettingsLoadPromise
}

let localMcpHostInstance = null
/** Local MCP server (loopback HTTP transport + settings info). See local-mcp-host.cjs. */
function localMcpHost() {
  localMcpHostInstance ??= require('./local-mcp-host.cjs').createLocalMcpHost({
    userData: app.getPath('userData'),
    getState: () => ({ settings: currentSettings, vaultPath: currentVaultPath, folders: !currentVaultPath ? {} : folderLocations.isUnreadableStore(folderLocationStoreNow()) ? null : folderLocationMap(currentVaultPath), newNotes: async () => (fanoteFormatEnabled() && currentVaultPath ? newNotePolicyFor(currentVaultPath) : null) }),
    // The AI access never reads or writes half of an inserted note.
    ready: async () => { await repairInterruptedInserts(); await pendingInserts.idle(3000) },
    packaged: app.isPackaged,
    execPath: process.execPath,
    appImage: process.env.APPIMAGE || '',
    version: app.getVersion(),
  })
  return localMcpHostInstance
}

let osSearchInstance = null
/** System search (OS search sidecars, launcher files, registry entries). See os-search-main.cjs. */
function osSearch() {
  osSearchInstance ??= require('./os-search-main.cjs').createOsSearch({
    userData: app.getPath('userData'),
    documentsDir: (() => { try { return app.getPath('documents') } catch { return path.join(os.homedir(), 'Documents') } })(),
    home: os.homedir(),
    // Notes in linked folders live outside the vault root (N1-ES2).
    locate: (vault, logical) => folderLocations.resolveLocated({ vault, logical, map: folderLocationMap(vault), expected: 'file' }).catch(() => null),
    dataHome: process.env.XDG_DATA_HOME,
    command: process.env.APPIMAGE || process.execPath,
    // The Arch package starts the app through a wrapper that sets the display flags.
    opener: !process.env.APPIMAGE && process.platform === 'linux' && process.execPath.startsWith('/opt/') && fs.existsSync('/usr/bin/fanotes') ? '/usr/bin/fanotes' : undefined,
  })
  return osSearchInstance
}
let osSearchApplyQueue = Promise.resolve()
/** Brings sidecars and registrations in line with the setting and the open vault. Serialised, never throws. */
function applyOsSearch() {
  osSearchApplyQueue = osSearchApplyQueue.catch(() => {}).then(() => osSearch().apply(currentSettings, currentVaultPath)).catch((error) => {
    console.warn('FaNotes-Systemsuche:', error?.message ?? error)
  })
  return osSearchApplyQueue
}

function configPath() {
  return path.join(app.getPath('userData'), 'config.json')
}

async function migrateLegacyUserData() {
  const destination = app.getPath('userData')
  const migrationCompletePath = path.join(destination, LEGACY_MIGRATION_COMPLETE)
  const resetCompletePath = path.join(destination, APP_DATA_RESET_COMPLETE)
  try {
    const resetMarker = await fsp.lstat(resetCompletePath)
    if (resetMarker.isFile() && !resetMarker.isSymbolicLink()) {
      await fsp.rm(resetCompletePath, { force: true })
      await atomicWrite(migrationCompletePath, `${new Date().toISOString()}\n`, { encoding: 'utf8', mode: 0o600 })
      return
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  // Legacy profile discovery used to stat several directories on every
  // launch. Remember the completed one-time migration locally so warm starts
  // need only one tiny profile lookup and never wait on obsolete locations.
  try {
    const migrationMarker = await fsp.lstat(migrationCompletePath)
    if (migrationMarker.isFile() && !migrationMarker.isSymbolicLink()) return
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  const parent = path.dirname(destination)
  const candidates = ['Lernwerk Notes', 'lernwerk-notes']
    .map((name) => path.join(parent, name))
    .filter((candidate) => path.resolve(candidate) !== path.resolve(destination))
  const entries = ['config.json', 'IndexedDB', 'Local Storage']

  for (const source of candidates) {
    let sourceInfo
    try {
      sourceInfo = await fsp.lstat(source)
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) continue

    let migrated = false
    await fsp.mkdir(destination, { recursive: true, mode: 0o700 })
    for (const entry of entries) {
      const sourceEntry = path.join(source, entry)
      const destinationEntry = path.join(destination, entry)
      try {
        await fsp.lstat(destinationEntry)
        continue
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      let sourceEntryInfo
      try {
        sourceEntryInfo = await fsp.lstat(sourceEntry)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        throw error
      }
      if (sourceEntryInfo.isSymbolicLink()) continue
      await fsp.cp(sourceEntry, destinationEntry, {
        recursive: sourceEntryInfo.isDirectory(),
        errorOnExist: true,
        force: false,
        preserveTimestamps: true,
      })
      migrated = true
    }
    if (migrated) {
      console.info(`FaNotes hat bestehende App-Daten aus ${source} übernommen.`)
      break
    }
  }

  await fsp.mkdir(destination, { recursive: true, mode: 0o700 })
  await atomicWrite(migrationCompletePath, `${new Date().toISOString()}\n`, { encoding: 'utf8', mode: 0o600 })
}

function setCurrentVaultPath(nextVaultPath, { reopened = false } = {}) {
  // The routine revalidation calls this with the same path every few seconds: what was recorded when the vault was
  // opened stays. Read again then, it would be whatever is at the path by now, an empty mount point included.
  const opening = reopened || currentVaultPath !== nextVaultPath
  if (currentVaultPath !== nextVaultPath) {
    // The old vault's open .fanote notes are packed; the new vault's leftover working copies are recovered.
    if (currentVaultPath && fanoteVaultInstance) {
      void fanoteVaultInstance.packAll({ reason: 'vault-switch' }).catch((error) => console.warn('FaNotes: Notizen konnten beim Tresorwechsel nicht gepackt werden:', error?.message ?? error))
    }
    if (nextVaultPath) scheduleFanoteRecovery(nextVaultPath)
    require('./handwriting-learning.cjs').stop()
    currentVaultGeneration += 1
    validatedVaultGeneration = -1
    validatedVaultAt = 0
    // The sidecars follow the open vault (after the caller finished switching the settings too).
    if (app.isReady()) setImmediate(() => { void applyOsSearch() })
    // The access for an agent was given for the other vault.
    setTimeout(() => auditAccess.check(), 1000).unref()
  }
  currentVaultPath = nextVaultPath
  if (opening && nextVaultPath) forgetRootsInside(nextVaultPath)
  if (nextVaultPath) guardRoot(nextVaultPath, () => (nextVaultPath === currentVaultPath ? vaultRootIdentity : null))
  // A vault the user opens (also the same folder again) is recorded anew, and only from a folder that holds something:
  // an empty mount point records nothing, so nothing is ever called "certainly missing" there.
  if (opening) {
    vaultRootIdentity = null
    linkedPlaceIdentities.clear()
    innerMounts.clear()
    vaultRootRecording = nextVaultPath ? recordVaultRootIdentity() : Promise.resolve()
  }
  if (nextVaultPath) lastKnownVaultPath = nextVaultPath
  if (['linux', 'win32'].includes(process.platform)) {
    const timer = setTimeout(() => { void assertCurrentVaultRoot().then(root => require('./handwriting-learning.cjs').request(root, app.getPath('userData'), 'scan')).catch(() => {}) }, 12000)
    timer.unref()
  }
}

function markCurrentVaultValidated() {
  validatedVaultGeneration = currentVaultGeneration
  validatedVaultAt = Date.now()
}

function queueConfigMutation(operation) {
  const next = configMutationQueue.catch(() => {}).then(operation)
  configMutationQueue = next
  return next
}

/**
 * Replaces `targetPath` through a synced temporary file. With `keepAttributes` (user files in the vault) an existing
 * file keeps its permission bits and, where possible, its owner (QA D-35). Every save is an atomic replace, also for
 * a file with hard links: writing through the link would silently change hard-link backup snapshots (rsync
 * --link-dest, Back In Time), so another link keeps pointing at the previous version instead.
 */
async function atomicWrite(targetPath, data, options = {}) {
  // A write into a .fanote working copy runs under the session lock, so a pack never reads half of an edit.
  if (fanoteVaultInstance?.isWorkPath(targetPath)) {
    return fanoteVaultInstance.guardWrite(targetPath, () => atomicWriteFile(targetPath, data, options), { statisticsOnly: options.statisticsOnly === true }).then((result) => {
      noteFanoteWorkWrite(targetPath)
      return result
    })
  }
  return atomicWriteFile(targetPath, data, options)
}

async function atomicWriteFile(targetPath, data, options = {}) {
  const directory = path.dirname(targetPath)
  const temporaryPath = path.join(
    directory,
    `.fanotes-${process.pid}.${crypto.randomBytes(10).toString('hex')}.tmp`,
  )
  const keep = options.keepAttributes && !options.exclusive && process.platform !== 'win32'
    ? await fsp.lstat(targetPath).then((info) => (info.isFile() && !info.isSymbolicLink() ? info : null), () => null)
    : null
  let handle
  try {
    handle = await fsp.open(
      temporaryPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
      options.mode ?? 0o600,
    )
    await handle.writeFile(data, options.encoding ? { encoding: options.encoding } : undefined)
    if (keep) {
      // chmod is not reduced by the umask, unlike the mode given to open().
      await handle.chmod(keep.mode & 0o777).catch(() => {})
      if (typeof process.getuid === 'function' && (keep.uid !== process.getuid() || keep.gid !== process.getgid())) {
        await handle.chown(keep.uid, keep.gid).catch(() => {})
      }
    }
    await handle.sync()
    // A rename keeps size, time and inode: this names the file now in place, never one another program puts there next.
    const written = await handle.stat()
    await handle.close()
    handle = null
    // A save that expects the file as it was read (null: none): nothing may have replaced it since (a working copy reloaded
    // with another device's version waits for this write's lock, but may have run just before it).
    const look = async () => {
      const now = await fsp.lstat(targetPath).catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
      if (options.unchangedSince ? !await unchangedFile(now, options.unchangedSince, () => fsp.readFile(targetPath)) : now) throw staleNoteError(targetPath)
      return now
    }
    // A working copy is FaNotes' own, no other program writes there. In a vault one can, right after that look.
    const alone = options.unchangedSince !== undefined && Boolean(fanoteVaultInstance?.isWorkPath(targetPath))
    if (alone) await look()
    if (options.exclusive) await publishNewFile(temporaryPath, targetPath)
    else if (options.unchangedSince !== undefined && !alone) await replaceRead(temporaryPath, targetPath, look)
    else await renameWithRetry(temporaryPath, targetPath)

    // Windows cannot open a directory with fs.open (EISDIR/EPERM), so the attempt
    // is only an extra Defender-scanned syscall per save there.
    if (process.platform !== 'win32') {
      try {
        const directoryHandle = await fsp.open(directory, fs.constants.O_RDONLY)
        await directoryHandle.sync()
        await directoryHandle.close()
      } catch {
        // Some filesystems do not support syncing directory handles.
      }
    }
    return written
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await fsp.rm(temporaryPath, { force: true }).catch(() => {})
    throw error
  }
}

async function ensureInternalVaultDirectory(root) {
  const internalDirectory = path.join(root, INTERNAL_VAULT_DIRECTORY)
  const legacyInternalDirectory = path.join(root, LEGACY_INTERNAL_VAULT_DIRECTORY)
  try {
    const info = await fsp.lstat(internalDirectory)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('Der interne FaNotes-Ordner ist unsicher.')
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    let migrated = false
    try {
      const legacyInfo = await fsp.lstat(legacyInternalDirectory)
      if (!legacyInfo.isDirectory() || legacyInfo.isSymbolicLink()) {
        throw new Error('Der bisherige interne FaNotes-Ordner ist unsicher.')
      }
      const realLegacyDirectory = await fsp.realpath(legacyInternalDirectory)
      if (!isInsideRoot(root, realLegacyDirectory)) {
        throw new Error('Der bisherige interne FaNotes-Ordner verlässt den Vault.')
      }
      await fsp.rename(legacyInternalDirectory, internalDirectory)
      migrated = true
    } catch (legacyError) {
      if (legacyError?.code !== 'ENOENT' && legacyError?.code !== 'EEXIST') throw legacyError
    }
    if (!migrated) {
      // Not into the empty folder a drive leaves behind.
      await makeFolders(internalDirectory, { mode: 0o700 })
    }
  }
  const realInternalDirectory = await fsp.realpath(internalDirectory)
  if (!isInsideRoot(root, realInternalDirectory)) {
    throw new Error('Der interne FaNotes-Ordner verlässt den Vault.')
  }
  return realInternalDirectory
}

// Shared documents under `.fanotes/` name notes and folders as every device does. Only the renderer gets local names.
const localEntryPath = (value) => windowsEntry.windows && typeof value === 'string' ? windowsPath(value) : value
const sharedEntryPath = (value) => typeof value === 'string' ? originalPath(value) : value
const booksWithPaths = (books, name) => books.map((book) => ({ ...book, subjectPath: name(book.subjectPath), bookPath: name(book.bookPath) }))
const toolbarWithPaths = (doc, name) => isPlainObject(doc?.folders)
  ? { ...doc, folders: Object.fromEntries(Object.entries(doc.folders).map(([folder, assignment]) => [name(folder), assignment])) } : doc
const subjectsWithPaths = (doc, name) => isPlainObject(doc?.subjects)
  ? { ...doc, subjects: Object.fromEntries(Object.entries(doc.subjects).map(([key, entry]) => [key, isPlainObject(entry) ? { ...entry, folder: name(entry.folder) } : entry])) } : doc

/** The key of a colour: checked in the form this device can hold, kept under the original name. */
const colorPath = (rawPath) => {
  normalizeRelativePath(localEntryPath(rawPath))
  return originalPath(rawPath.replace(/^\.\//u, '').replace(/\/$/u, ''))
}

function cleanFolderColorEntries(candidate) {
  const colors = new OriginalPathMap()
  if (!isPlainObject(candidate)) return colors
  for (const [rawPath, rawColor] of Object.entries(candidate).slice(0, MAX_FOLDER_COLOR_ENTRIES)) {
    if (typeof rawColor !== 'string' || !/^#[\da-f]{6}$/i.test(rawColor)) continue
    try {
      colors.set(colorPath(rawPath), rawColor.toLowerCase())
    } catch {
      // Invalid or internal paths are ignored without affecting the vault tree.
    }
  }
  return colors
}

// Folder colours live in `folder-colors.json`; note and PDF colours use the same
// format in `file-colors.json`, so clients that only know folder colours never
// mistake a document for a folder.
async function readFolderColors(root, fileName = 'folder-colors.json') {
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const metadataPath = path.join(internalDirectory, fileName)
  try {
    const parentInfo = await fsp.lstat(path.dirname(metadataPath))
    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) {
      throw new Error('Der interne FaNotes-Ordner ist unsicher.')
    }
    const info = await fsp.lstat(metadataPath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FOLDER_COLOR_BYTES) {
      throw new Error('Die Ordnerfarben sind ungültig oder zu groß.')
    }
    const raw = (await readRegularFileNoFollow(metadataPath, MAX_FOLDER_COLOR_BYTES)).toString('utf8')
    const parsed = JSON.parse(raw)
    return cleanFolderColorEntries(isPlainObject(parsed) && isPlainObject(parsed.colors) ? parsed.colors : parsed)
  } catch (error) {
    if (error?.code === 'ENOENT') return new OriginalPathMap()
    if (error instanceof SyntaxError) {
      console.warn('Ordnerfarben konnten nicht gelesen werden:', error?.message ?? error)
      return new OriginalPathMap()
    }
    throw error
  }
}

async function writeFolderColors(root, colors, fileName = 'folder-colors.json') {
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const entries = [...colors.entries()]
    .filter(([relativePath, color]) => {
      if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) return false
      try {
        return colorPath(relativePath) === relativePath
      } catch {
        return false
      }
    })
    .slice(0, MAX_FOLDER_COLOR_ENTRIES)
    .sort(([left], [right]) => left.localeCompare(right, 'de'))
  const snapshot = `${JSON.stringify({ version: 1, colors: Object.fromEntries(entries) }, null, 2)}\n`
  if (Buffer.byteLength(snapshot, 'utf8') > MAX_FOLDER_COLOR_BYTES) {
    throw new Error('Zu viele Ordnerfarben für diesen Vault.')
  }
  await writeDataFileIfChanged(path.join(internalDirectory, fileName), snapshot)
}

/**
 * `atomicWrite` for a `.fanotes/` data file, skipped when the file already holds the same data (data-file-write.cjs).
 * True when it wrote.
 */
function writeDataFileIfChanged(targetPath, text, { ignored = null, maxBytes = 32 * 1024 * 1024 } = {}) {
  return dataFileWrite.writeDataFileIfChanged(targetPath, text, {
    ignored,
    read: async (target) => (await readRegularFileNoFollow(target, maxBytes)).toString('utf8'),
    write: (target, data) => atomicWrite(target, data, { encoding: 'utf8', mode: 0o600 }),
  })
}

// Toolbar profiles: `.fanotes/toolbar.json` (src/lib/toolbar/profiles.ts). Synced like the other `.fanotes/` data
// files; renames and moves of folders rewrite its folder assignments.
const toolbarProfiles = require('./toolbar-profiles.cjs')
const toolbarMutationQueues = createKeyedQueue()

async function readToolbarProfilesText(root) {
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const metadataPath = path.join(internalDirectory, 'toolbar.json')
  try {
    const info = await fsp.lstat(metadataPath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_TOOLBAR_PROFILE_BYTES) throw new Error('Die Werkzeugleisten-Profile sind ungültig oder zu groß.')
    return (await readRegularFileNoFollow(metadataPath, MAX_TOOLBAR_PROFILE_BYTES)).toString('utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function readToolbarProfilesFromVault(root) {
  const text = await readToolbarProfilesText(root)
  return text === null ? { version: 1 } : toolbarProfiles.parseToolbarDocument(text)
}

function mutateToolbarProfiles(root, vaultGeneration, mutation) {
  return toolbarMutationQueues.run(`${vaultGeneration}\0${root}`, async () => {
    assertVaultWriteContext(root, vaultGeneration)
    const current = await readToolbarProfilesFromVault(root)
    const updated = mutation(current)
    if (updated === current || updated === null || updated === undefined) return current
    const snapshot = toolbarProfiles.serializeToolbarDocument(updated)
    if (Buffer.byteLength(snapshot, 'utf8') > MAX_TOOLBAR_PROFILE_BYTES) throw new Error('Zu viele Werkzeugleisten-Profile für diesen Vault.')
    const internalDirectory = await ensureInternalVaultDirectory(root)
    await writeDataFileIfChanged(path.join(internalDirectory, 'toolbar.json'), snapshot)
    assertVaultWriteContext(root, vaultGeneration)
    return updated
  })
}

// School subjects ↔ note folders: `.fanotes/schulnetz/subjects.json` (school-subjects.cjs), shared with Kanti+.
// Folder renames, moves and deletes rewrite it, like the toolbar profiles.
const schoolSubjects = require('./school-subjects.cjs')
const MAX_SCHOOL_SUBJECTS_BYTES = 256 * 1024
const schoolSubjectQueues = createKeyedQueue()

/** The document and, when the file is there but not a JSON object, its text (to back up before a write). */
async function readSchoolSubjectsFile(root) {
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const metadataPath = path.join(internalDirectory, 'schulnetz', schoolSubjects.SUBJECTS_FILE)
  try {
    const info = await fsp.lstat(metadataPath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SCHOOL_SUBJECTS_BYTES) throw new Error('Die Fächerzuordnung ist ungültig oder zu groß.')
    const text = (await readRegularFileNoFollow(metadataPath, MAX_SCHOOL_SUBJECTS_BYTES)).toString('utf8')
    return { doc: schoolSubjects.parseSubjects(text), corrupt: schoolSubjects.isCorruptSubjectsText(text) ? text : null }
  } catch (error) {
    if (error?.code === 'ENOENT') return { doc: schoolSubjects.normalizeSubjects(null), corrupt: null }
    throw error
  }
}

async function readSchoolSubjectsFromVault(root) {
  return (await readSchoolSubjectsFile(root)).doc
}

/** `mutation(current)` returns the next document, or null to leave the file as it is. */
function mutateSchoolSubjects(root, vaultGeneration, mutation) {
  return schoolSubjectQueues.run(`${vaultGeneration}\0${root}`, async () => {
    assertVaultWriteContext(root, vaultGeneration)
    const { doc: current, corrupt } = await readSchoolSubjectsFile(root)
    const updated = mutation(current)
    if (!updated) return current
    const snapshot = schoolSubjects.serializeSubjects(updated)
    if (Buffer.byteLength(snapshot, 'utf8') > MAX_SCHOOL_SUBJECTS_BYTES) throw new Error('Zu viele Fächer für diesen Vault.')
    const directory = path.join(await ensureInternalVaultDirectory(root), 'schulnetz')
    await makeFolders(directory)
    // A file that does not parse is someone's data: keep it beside the new one instead of overwriting it.
    if (corrupt !== null) await fsp.writeFile(path.join(directory, schoolSubjects.corruptBackupName()), corrupt, { encoding: 'utf8', flag: 'wx' })
    await writeDataFileIfChanged(path.join(directory, schoolSubjects.SUBJECTS_FILE), snapshot)
    assertVaultWriteContext(root, vaultGeneration)
    return schoolSubjects.normalizeSubjects(updated)
  })
}

async function readSubjectBooksFromVault(root) {
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const metadataPath = path.join(internalDirectory, 'subject-books.json')
  try {
    const info = await fsp.lstat(metadataPath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SUBJECT_BOOK_BYTES) {
      throw new Error('Die Fachbuch-Liste ist ungültig oder zu groß.')
    }
    const raw = (await readRegularFileNoFollow(metadataPath, MAX_SUBJECT_BOOK_BYTES)).toString('utf8')
    const parsed = JSON.parse(raw)
    return parseSubjectBooks(parsed?.books ?? parsed)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    if (error instanceof SyntaxError) {
      console.warn('Fachbücher konnten nicht gelesen werden:', error?.message ?? error)
      return []
    }
    throw error
  }
}

async function writeSubjectBooksToVault(root, books) {
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const list = booksWithPaths(parseSubjectBooks(books), sharedEntryPath)
  const snapshot = `${JSON.stringify({ version: 1, books: list }, null, 2)}\n`
  if (Buffer.byteLength(snapshot, 'utf8') > MAX_SUBJECT_BOOK_BYTES) {
    throw new Error('Zu viele Fachbücher für diesen Vault.')
  }
  await writeDataFileIfChanged(path.join(internalDirectory, 'subject-books.json'), snapshot)
  return list
}

/** Windows that have saved (or given up saving) and may close without being asked again. */
const closeAllowedWindows = new WeakSet()
/** Set while the main window waits for the pop-out to save; called when it answered. */
let popoutFlushed = null
let popoutCloseTimer = null
const POPOUT_CLOSE_TIMEOUT_MS = 8_000

function closeWindowAllowed(win) {
  closeAllowedWindows.add(win)
  win.close()
}

/** `saved`: the main window is gone and the pop-out was flushed before it, so it just closes. */
function closeSubjectBookPopoutWindow({ saved = false } = {}) {
  if (!subjectBookWindow || subjectBookWindow.isDestroyed()) {
    subjectBookWindow = null
    return
  }
  if (saved) closeWindowAllowed(subjectBookWindow)
  else subjectBookWindow.close()
}

function queueFolderColorMutation(root, vaultGeneration, operation) {
  return folderColorMutationQueues.run(`${vaultGeneration}\0${root}`, operation)
}

function mutateFolderColors(root, vaultGeneration, mutation, fileName = 'folder-colors.json') {
  return queueFolderColorMutation(root, vaultGeneration, async () => {
    assertVaultWriteContext(root, vaultGeneration)
    const colors = await readFolderColors(root, fileName)
    assertVaultWriteContext(root, vaultGeneration)
    const changed = mutation(colors)
    if (changed === false) return
    await writeFolderColors(root, colors, fileName)
    assertVaultWriteContext(root, vaultGeneration)
  })
}

const FILE_COLORS_FILE = 'file-colors.json'

function readFileColors(root) {
  return readFolderColors(root, FILE_COLORS_FILE)
}

function mutateFileColors(root, vaultGeneration, mutation) {
  return mutateFolderColors(root, vaultGeneration, mutation, FILE_COLORS_FILE)
}

/** Moves (or with `to === null` drops) the colour of a path and everything below it. */
function retargetColorEntries(colors, fromPath, toPath) {
  const from = originalPath(fromPath)
  const to = toPath === null ? null : originalPath(toPath)
  let changed = false
  for (const [candidate, candidateColor] of [...colors.entries()]) {
    if (candidate !== from && !candidate.startsWith(`${from}/`)) continue
    colors.delete(candidate)
    if (to !== null) colors.set(candidate === from ? to : `${to}${candidate.slice(from.length)}`, candidateColor)
    changed = true
  }
  return changed
}

/** Adds `color` to the note and PDF entries of a tree that have one. */
function applyFileColors(entries, colors) {
  if (!colors.size) return entries
  for (const entry of entries) {
    if (entry.kind === 'folder') applyFileColors(entry.children ?? [], colors)
    else {
      const color = colors.get(entry.relativePath)
      if (color) entry.color = color
    }
  }
  return entries
}

async function readFileColorsForTree(root) {
  try {
    return await readFileColors(root)
  } catch (error) {
    // The tree must still load when only the colour list is unreadable.
    console.warn('Dokumentfarben konnten nicht gelesen werden:', error?.message ?? error)
    return new Map()
  }
}

// Per-vault folder exclusion lists (sync / AI): { <vault key>: { syncExcludedFolders, mcpExcludedFolders } }.
let vaultExclusions = {}

async function persistConfig({
  vaultPath = currentVaultPath,
  settings = currentSettings,
  onboardingCompleted = !currentOnboardingRequired,
  preserveProtectedSecrets = true,
} = {}) {
  // A caller without a vault (a migration before the path was read, a rollback) must not erase the known one: an
  // unclean exit would then start the next session in a new empty vault (QA D-1).
  // Record the lists under the vault the settings belong to, not under the fallback written to disk: a caller without
  // a vault holds blanked lists, and recording them for the last known vault would erase that vault's entry.
  vaultExclusions = vaultExclusionLists.recordFor(vaultExclusions, vaultPath, settings)
  vaultPath = vaultRecovery.vaultPathForDisk(vaultPath, lastKnownVaultPath)
  const snapshot = JSON.stringify(
    {
      version: 3,
      vaultPath,
      vaultExclusions,
      settings: settingsForDisk(settings, { preserveProtectedSecrets }),
      onboarding: {
        version: 1,
        completed: Boolean(onboardingCompleted),
      },
    },
    null,
    2,
  )
  // Claim the queue slot before any await: a call that awaited the directory first could be overtaken by a later
  // call, and its older snapshot would be the one left on disk.
  configWriteQueue = configWriteQueue
    .catch(() => {})
    .then(async () => {
      if (configOverwriteBlocked) {
        throw new Error('Die Konfiguration konnte nicht gelesen und nicht gesichert werden. Sie wird nicht überschrieben.')
      }
      await fsp.mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 })
      await atomicWrite(configPath(), `${snapshot}\n`, { encoding: 'utf8' })
      if (vaultPath && vaultPath !== rememberedVaultPath) {
        await vaultRecovery.rememberLastVault(app.getPath('userData'), vaultPath, (file, text) => atomicWrite(file, text, { encoding: 'utf8' }))
          .then(() => { rememberedVaultPath = vaultPath })
          .catch((error) => console.warn('FaNotes: letzter Vault konnte nicht gemerkt werden:', error?.message ?? error))
      }
    })
  return configWriteQueue
}

/** Set when config.json exists but cannot be read and no backup copy could be made: nothing may replace it. */
let configOverwriteBlocked = false

function announceUnreadableConfig(backupPath) {
  const show = () => {
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
    void dialog.showMessageBox(...[parent, localizedDialog({
      type: 'warning',
      title: 'Einstellungen nicht lesbar',
      message: backupPath
        ? 'Die FaNotes-Einstellungen konnten nicht gelesen werden und wurden zurückgesetzt. Die beschädigte Datei liegt als Kopie vor:'
        : 'Die FaNotes-Einstellungen konnten nicht gelesen werden. Die Datei konnte nicht gesichert werden und bleibt unverändert.',
      detail: backupPath || undefined,
      buttons: ['OK'],
      noLink: true,
    })].filter(Boolean)).catch(() => {})
  }
  if (app.isReady()) show()
  else void app.whenReady().then(show)
}

function readConfig() {
  if (!configLoadPromise) {
    configLoadPromise = (async () => {
      let configUnreadable = false
      try {
        // Windows: a virus scanner or a backup tool can hold the file for a moment right after it was written.
        const raw = await retryWhileBusy(() => fsp.readFile(configPath(), 'utf8'))
        configFileFound = true
        if (Buffer.byteLength(raw, 'utf8') > 2 * 1024 * 1024) throw new Error('Konfiguration ist zu groß.')
        const parsed = JSON.parse(raw)
        if (!isPlainObject(parsed)) throw new Error('Konfiguration hat ein ungültiges Format.')
        if (isPlainObject(parsed)) {
          const decodedSettings = settingsFromDisk(parsed.settings)
          const previousMode = decodedSettings?.recognitionMode === 'math' ? 'math' : 'text'
          const settingsCandidate = Number(parsed.version) >= 2
            ? decodedSettings
            : { ...decodedSettings, recognitionMode: 'auto', lastRecognitionMode: previousMode }
          let sanitized = sanitizeSettings(settingsCandidate)
          // The zoom limit default went from 325 % to 800 %: a profile still on the old default moves once.
          // Anyone who picked another limit keeps it; the flag makes sure the move happens only once.
          if (decodedSettings?.viewZoomMaxMigrated !== true) {
            sanitized = { ...sanitized, viewZoomMax: sanitized.viewZoomMax === 325 ? 800 : sanitized.viewZoomMax, viewZoomMaxMigrated: true }
          }
          // Older profiles persisted false even when the user never touched the toggle.
          if (decodedSettings?.pdfFormFieldsMigrated !== true) {
            sanitized = { ...sanitized, pdfFormFields: true, pdfFormFieldsMigrated: true }
          }
          currentSettings = migrateBetaToStable(
            diagnostics.migrateDiagnosticsSettings(applyExperimentalHandwritingGate(sanitized)),
            app.getVersion(),
          )
          applyThemeToShell(currentSettings.theme)
          const configVaultPath = vaultRecovery.vaultPathFromConfig(parsed)
          if (configVaultPath) {
            // Loading the small local config must not wait for a NAS mount.
            // Every operation that reads or writes vault content still goes
            // through ensureBootstrap() and validates the root before I/O.
            setCurrentVaultPath(configVaultPath)
            // Configurations from FaNotes 2.19 and earlier already belong to
            // existing users and must never trigger a retroactive setup.
            currentOnboardingRequired = onboardingRequiredFromConfig(parsed)
          }
          // The exclusion lists are per vault. A config without the map holds one global value: it moves to the vault
          // that is current now and no other vault inherits it.
          if (parsed.vaultExclusions === undefined) {
            vaultExclusions = vaultExclusionLists.recordFor({}, currentVaultPath, currentSettings)
          } else {
            vaultExclusions = vaultExclusionLists.sanitizeMap(parsed.vaultExclusions)
            currentSettings = vaultExclusionLists.applyFor(vaultExclusions, currentVaultPath, currentSettings)
          }
          // Migrations are written back only now: persistConfig() snapshots the vault path, the onboarding state and
          // the exclusion lists synchronously, so an earlier call wrote `"vaultPath": null` for the whole session (QA D-1).
          const migrated = decodedSettings?.viewZoomMaxMigrated !== true
            || decodedSettings?.pdfFormFieldsMigrated !== true
            || currentSettings.experimentalHandwritingToTextSeenVersion !== sanitized.experimentalHandwritingToTextSeenVersion
            || currentSettings.diagnosticsSettingsVersion !== sanitized.diagnosticsSettingsVersion
            || currentSettings.channelAutoStableDoneAt !== sanitized.channelAutoStableDoneAt
          const plaintext = secretSettings().takeNeedsRewrite()
          if (plaintext || migrated) {
            // Values an earlier version stored in the clear are encrypted by this write: ask the keyring first.
            void (plaintext ? keyringReady() : Promise.resolve()).then(() => persistConfig()).catch((error) => console.warn('FaNotes-Konfiguration konnte nicht geschrieben werden:', error?.message ?? error))
          }
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          configFileFound = true
          configUnreadable = true
          console.warn('FaNotes-Konfiguration konnte nicht gelesen werden:', error?.message ?? error)
          if (isTransientConfigReadError(error)) {
            // Locked or unreachable, not damaged: the file stays as it is and nothing replaces it in this session.
            configOverwriteBlocked = true
            announceUnreadableConfig(null)
          } else {
            // Defaults are written over config.json later; keep what could not be read first.
            const backupPath = await preserveUnreadableConfig(configPath())
            if (!backupPath) configOverwriteBlocked = true
            announceUnreadableConfig(backupPath)
          }
        }
      }
      // A fresh install has no config yet: the same one-time migration gives it the "on" default.
      currentSettings = migrateBetaToStable(
        // An unreadable config hides the user's choice: keep sending off instead of running the force-on migration.
        configUnreadable ? diagnostics.diagnosticsAfterUnreadableConfig(currentSettings) : diagnostics.migrateDiagnosticsSettings(currentSettings),
        app.getVersion(),
      )
      diagnosticsService()?.applySettings(currentSettings)
      audit.open()
      auditAccess.open()
      void sweepTrashUndo()
      void scrubConfigLeftovers({
        directory: app.getPath('userData'),
        keys: SECRET_SETTING_KEYS,
        seal: async (value) => { await keyringReady(); return secretSettings().seal(value) },
        isSecret: (key, value) => key !== 'shareRecent' || shareList.SHARE_LIST_SETTING.isSecret(value),
        before: Date.now() - process.uptime() * 1000,
        warn: (message) => console.warn(message),
      })
    })()
  }
  return configLoadPromise
}

async function validateVaultRoot(candidatePath) {
  const absolutePath = path.resolve(candidatePath)
  const realPath = await fsp.realpath(absolutePath)
  const info = await fsp.lstat(realPath)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Der gewählte Vault ist kein sicherer Ordner.')
  await fsp.access(realPath, fs.constants.R_OK | fs.constants.W_OK)
  return realPath
}

async function readOnboardingStatus(root) {
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const statePath = path.join(internalDirectory, 'onboarding.json')
  try {
    const parent = await fsp.lstat(path.dirname(statePath))
    if (!parent.isDirectory() || parent.isSymbolicLink()) return null
    const info = await fsp.lstat(statePath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_ONBOARDING_STATE_BYTES) return null
    const raw = (await readRegularFileNoFollow(statePath, MAX_ONBOARDING_STATE_BYTES)).toString('utf8')
    const parsed = JSON.parse(raw)
    return parseOnboardingStatus(parsed)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('FaNotes-Einrichtungsstatus konnte nicht gelesen werden:', error?.message ?? error)
    }
    return null
  }
}

async function writeOnboardingStatus(root, status) {
  if (!['pending', 'complete'].includes(status)) throw new Error('Ungültiger Einrichtungsstatus.')
  const internalDirectory = await ensureInternalVaultDirectory(root)
  const snapshot = `${JSON.stringify({ version: 1, status, updatedAt: new Date().toISOString() }, null, 2)}\n`
  await atomicWrite(path.join(internalDirectory, 'onboarding.json'), snapshot, { encoding: 'utf8', mode: 0o600 })
}

async function ensureStarterFolder(root, folderName) {
  const target = path.join(root, folderName)
  try {
    await fsp.mkdir(target, { mode: 0o700 })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const existing = await fsp.lstat(target)
    if (!existing.isDirectory() || existing.isSymbolicLink()) {
      throw new Error(`Der vorbereitete Ordner „${folderName}“ kann nicht sicher angelegt werden.`)
    }
  }
  const realTarget = await fsp.realpath(target)
  if (!isInsideRoot(root, realTarget)) throw new Error(`Der Ordner „${folderName}“ verlässt den Vault.`)
}

let defaultVaultChoicePromise = null

/**
 * A profile without config.json must not silently bind to an existing
 * Documents/FaNotes folder (QA-006): ask first. Concurrent bootstrap calls
 * on a first launch share one prompt. Resolves to a folder path to use, or
 * null to continue with the default folder.
 */
async function folderHasEntries(directory) {
  try {
    return (await fsp.readdir(directory)).length > 0
  } catch {
    return false
  }
}

function askExistingDefaultVault(defaultPath) {
  if (!defaultVaultChoicePromise) {
    defaultVaultChoicePromise = (async () => {
      for (;;) {
        const { response } = await dialog.showMessageBox(localizedDialog({
          type: 'question',
          title: 'Vorhandenen Ordner verwenden?',
          message: 'Der Ordner „FaNotes“ in Dokumente existiert bereits und enthält Dateien. Möchtest du ihn als Vault verwenden oder einen anderen Ordner wählen?',
          detail: defaultPath,
          buttons: ['Diesen Ordner verwenden', 'Anderen Ordner wählen …', 'FaNotes beenden'],
          defaultId: 1,
          // Closing the question must not trap the user in a loop: it quits, only the folder picker returns here.
          cancelId: 2,
          noLink: true,
        }))
        if (response === 0) return defaultPath
        if (response === 2) {
          app.quit()
          throw new Error('Die Vault-Auswahl wurde abgebrochen.')
        }
        const picked = await dialog.showOpenDialog(localizedDialog({
          title: 'FaNotes-Vault auswählen',
          defaultPath: app.getPath('documents'),
          buttonLabel: 'Als Vault verwenden',
          properties: ['openDirectory', 'createDirectory'],
        }))
        if (!picked.canceled && picked.filePaths.length === 1) return picked.filePaths[0]
      }
    })().finally(() => { defaultVaultChoicePromise = null })
  }
  return defaultVaultChoicePromise
}

let previousVaultRecoveryPromise = null

/**
 * config.json exists but names no vault (an earlier build wrote null, or the file was unreadable): look for the vault
 * that was in use instead of starting a new empty one (QA D-1). The path this app remembered itself is reopened
 * directly; any other candidate is only offered. Resolves to { vaultPath, onboardingRequired } or null (default flow).
 */
function recoverPreviousVault() {
  if (!previousVaultRecoveryPromise) {
    previousVaultRecoveryPromise = (async () => {
      const home = app.getPath('home')
      const places = [home, app.getPath('documents'), path.join(home, 'Desktop'), path.join(home, 'OneDrive')]
      const candidates = await vaultRecovery.recoveryCandidates({ userData: app.getPath('userData'), searchPlaces: places })
        .catch(() => [])
      if (!candidates.length) return null
      let chosen = candidates[0].certain ? candidates[0].vaultPath : null
      if (!chosen) {
        const { response } = await dialog.showMessageBox(localizedDialog({
          type: 'question',
          title: 'Vault wiederfinden',
          message: 'FaNotes hat nicht gespeichert, welcher Ordner dein Vault ist. Dieser Ordner enthält FaNotes-Notizen. Möchtest du ihn wieder öffnen?',
          detail: candidates[0].vaultPath,
          buttons: ['Diesen Ordner öffnen', 'Anderen Ordner wählen …', 'Neuen Vault anlegen'],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
        }))
        if (response === 0) chosen = candidates[0].vaultPath
        else if (response === 1) {
          const picked = await dialog.showOpenDialog(localizedDialog({
            title: 'FaNotes-Vault auswählen',
            defaultPath: path.dirname(candidates[0].vaultPath),
            buttonLabel: 'Als Vault verwenden',
            properties: ['openDirectory', 'createDirectory'],
          }))
          if (!picked.canceled && picked.filePaths.length === 1) chosen = picked.filePaths[0]
        }
      }
      if (!chosen) return null
      try {
        const vaultPath = await validateVaultRoot(chosen)
        console.info(`FaNotes hat den bisherigen Vault wiedergefunden: ${vaultPath}`)
        return { vaultPath, onboardingRequired: onboardingRequiredFromVaultStatus(await readOnboardingStatus(vaultPath)) }
      } catch (error) {
        console.warn('FaNotes: der bisherige Vault ist nicht nutzbar:', error?.message ?? error)
        return null
      }
    })().finally(() => { previousVaultRecoveryPromise = null })
  }
  return previousVaultRecoveryPromise
}

async function ensureDefaultVault() {
  let defaultPath = path.join(app.getPath('documents'), 'FaNotes')
  let isNew = false

  if (await folderHasEntries(defaultPath)) {
    defaultPath = await askExistingDefaultVault(defaultPath)
  }

  try {
    const existing = await fsp.lstat(defaultPath)
    if (!existing.isDirectory() || existing.isSymbolicLink()) {
      throw new Error(`Der Standard-Vault kann nicht unter ${defaultPath} angelegt werden.`)
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    await fsp.mkdir(defaultPath, { recursive: true, mode: 0o700 })
    isNew = true
  }

  const validatedPath = await validateVaultRoot(defaultPath)
  if (isNew) {
    const english = currentUiLanguage() === 'en'
    await atomicWrite(path.join(validatedPath, english ? 'Welcome.md' : 'Willkommen.md'), english ? WELCOME_NOTE_EN : WELCOME_NOTE, { encoding: 'utf8', mode: 0o600 })
    await writeOnboardingStatus(validatedPath, 'pending')
  }
  return {
    vaultPath: validatedPath,
    onboardingRequired: onboardingRequiredFromVaultStatus(await readOnboardingStatus(validatedPath)),
  }
}

function assertOnboardingComplete(allowOnboarding) {
  if (currentOnboardingRequired && !allowOnboarding) {
    throw new Error('Bitte schließe zuerst die FaNotes-Ersteinrichtung ab.')
  }
}

// Several first IPC calls arrive together on a start without a vault. They must share one preparation: each running
// it would ask the user about the same vault once per call.
const selectInitialVault = singleFlight(async () => {
  if (currentVaultPath) return
  const preparedVault = (configFileFound ? await recoverPreviousVault() : null) ?? await ensureDefaultVault()
  await queueConfigMutation(async () => {
    // Another bootstrap/config transaction may have selected a vault while
    // the default directory was being prepared.
    if (currentVaultPath) return
    // Without a vault the lists were blanked on read; the chosen vault gets back the ones stored for it.
    const settingsSnapshot = vaultExclusionLists.applyFor(vaultExclusions, preparedVault.vaultPath, currentSettings)
    await persistConfig({
      vaultPath: preparedVault.vaultPath,
      settings: settingsSnapshot,
      onboardingCompleted: !preparedVault.onboardingRequired,
    })
    setCurrentVaultPath(preparedVault.vaultPath)
    markCurrentVaultValidated()
    currentSettings = settingsSnapshot
    currentOnboardingRequired = preparedVault.onboardingRequired
  })
})

async function ensureBootstrap({ allowOnboarding = false } = {}) {
  await startupPreparationPromise
  if (startupPreparationError) throw startupPreparationError
  await readConfig()
  if (!currentVaultPath) await selectInitialVault()

  if (
    validatedVaultGeneration === currentVaultGeneration &&
    Date.now() - validatedVaultAt < VAULT_REVALIDATION_INTERVAL_MS
  ) {
    assertOnboardingComplete(allowOnboarding)
    await repairInterruptedInserts()
    await pruneHistoryOnce()
    return bootstrapData()
  }

  // Revalidate the root before every logical session in case it was replaced
  // externally. Never let an older validation continuation overwrite a vault
  // which selectVault committed while the realpath checks were pending.
  const vaultPathAtValidation = currentVaultPath
  const vaultGenerationAtValidation = currentVaultGeneration
  const validatedVaultPath = await validateVaultRoot(vaultPathAtValidation)
  // The empty folder an unplugged drive left behind gets no lease: assertCurrentVaultRoot looks at it again and refuses it.
  const present = await rootIsThere(validatedVaultPath, vaultRootIdentity)
  if (
    currentVaultPath === vaultPathAtValidation &&
    currentVaultGeneration === vaultGenerationAtValidation
  ) {
    setCurrentVaultPath(validatedVaultPath)
    if (present) markCurrentVaultValidated()
  }
  assertOnboardingComplete(allowOnboarding)
  await repairInterruptedInserts()
  await pruneHistoryOnce()
  return bootstrapData()
}

/** A "note into this note" the app died in (electron/note-insert/pending.cjs). Before anything opens, packs or syncs a note. */
const pendingInserts = require('./note-insert/pending.cjs').createPendingInserts({
  directory: () => path.join(app.getPath('userData'), 'pending-note-inserts'),
  write: (target, bytes) => atomicWrite(target, bytes, { mode: 0o600, keepAttributes: true }),
  remove: (target) => (fanoteVaultInstance?.isWorkPath(target) ? fanoteVaultInstance.guardRemove(target, () => fsp.rm(target, { force: true })) : fsp.rm(target, { force: true })),
  log: (message, error) => console.warn(`FaNotes: ${message}:`, error?.code ?? error?.message ?? error),
})
let insertRepair = { generation: -1, done: null }
function repairInterruptedInserts() {
  if (!currentVaultPath) return null
  if (insertRepair.generation !== currentVaultGeneration) insertRepair = { generation: currentVaultGeneration, done: pendingInserts.repair(currentVaultPath) }
  return insertRepair.done
}

/**
 * The note at a path, for its text versions: `there` only when one is certainly there, `noteCreated` for a `.fanote`. An
 * open one is what its working copy was made from: that is whose text is saved.
 */
async function textNoteAt(root, notePath) {
  const loose = (relative) => resolveVaultPathPhysical(relative, { expected: 'file' }).then((found) => found.root === root, () => false)
  if (await loose(notePath)) return { there: true }
  for (const candidate of fanoteLayout.archiveCandidates(notePath)) {
    const file = await fanoteArchiveAbsolute(root, candidate.archive)
    const summary = await fanoteStore.peekFanote(file)
    if (summary.error || !summary.kind || !fanoteLayout.candidateMatches(candidate, summary.kind, summary.legacyExtension)) continue
    return { there: true, noteCreated: fanoteVault().sessions(root).get(file)?.manifest?.created ?? summary.created ?? undefined }
  }
  return { there: path.extname(notePath).toLocaleLowerCase('en-US') === '.famd' && await loose(companionNotePath(notePath, '.pdf')) }
}

async function pruneHistoryOnce() {
  if (!currentVaultPath || historyPrunedGeneration === currentVaultGeneration) return
  const generation = currentVaultGeneration
  const vaultPath = currentVaultPath
  historyPrunedGeneration = generation
  try {
    const { pruneVaultHistory } = require('./note-history.cjs')
    await pruneVaultHistory(vaultPath, Date.now(), (notePath) => textNoteAt(vaultPath, notePath))
  } catch (error) {
    if (historyPrunedGeneration === generation) historyPrunedGeneration = -1
    console.warn('FaNotes: Verlauf konnte nicht aufgeräumt werden:', error?.message ?? error)
  }
}

async function ensureQuickBootstrap() {
  await startupPreparationPromise
  if (startupPreparationError) throw startupPreparationError
  await readConfig()
  // Only a first launch has to create a vault before the shell can be shown.
  if (!currentVaultPath) return ensureBootstrap({ allowOnboarding: true })
  return bootstrapData()
}

function bootstrapData() {
  if (!currentVaultPath) throw new Error('Der Vault ist noch nicht initialisiert.')
  return {
    vaultPath: currentVaultPath,
    vaultName: path.basename(currentVaultPath),
    settings: { ...currentSettings },
    // The share list is stored like the API keys: the window loads it when there is one.
    protectedShares: secretSettings().sealed('shareRecent'),
    onboardingRequired: currentOnboardingRequired,
    starterSubjects: starterSubjectsForLanguage(currentUiLanguage()).map((subject) => ({ ...subject })),
    linuxRuntime: {
      platform: process.platform,
      ozone: linuxInputStartup.ozone || (process.platform === 'linux' ? 'x11' : ''),
      displayReason: linuxDisplay.reason || '',
      sessionType: process.env.XDG_SESSION_TYPE || '',
      desktop: process.env.XDG_CURRENT_DESKTOP || '',
      hyprland: Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE) || /hyprland/i.test(process.env.XDG_CURRENT_DESKTOP || ''),
      hyprlandInstance: Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE),
      display: process.env.DISPLAY || '',
      waylandDisplay: process.env.WAYLAND_DISPLAY || '',
      hyprlandZeroScaling: Boolean(linuxInputStartup.hyprlandZeroScaling),
      deviceScaleFactor: linuxInputStartup.scaleFactor ?? null,
      deviceScaleSource: linuxInputStartup.scaleSource ?? null,
      monitorScale: linuxInputStartup.monitorScale ?? null,
    },
  }
}

function normalizeRelativePath(value, { allowRoot = false, allowInternal = false } = {}) {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) {
    throw new Error('Ungültiger Vault-Pfad.')
  }
  if (value.includes('\\') || path.isAbsolute(value) || path.win32.isAbsolute(value)) {
    throw new Error('Nur relative Vault-Pfade sind erlaubt.')
  }

  const trimmed = value.replace(/^\.\//, '').replace(/\/$/, '')
  if (!trimmed) {
    if (allowRoot) return ''
    throw new Error('Der Vault selbst ist für diese Aktion nicht erlaubt.')
  }

  const segments = trimmed.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('Pfad-Traversal ist nicht erlaubt.')
  }
  if (process.platform === 'win32' && isWindowsUnsafePath(trimmed)) throw new Error('Dieser Name ist unter Windows nicht erlaubt.')
  // An 8.3 short name (FANOTE~1) can reach the internal folder without naming it (QA D-39).
  if (!allowInternal && (PROTECTED_INTERNAL_VAULT_DIRECTORIES.has(segments[0].toLocaleLowerCase('en-US'))
    || (process.platform === 'win32' && isWindowsShortAlias(segments[0])))) {
    throw new Error('Interne FaNotes-Dateien sind geschützt.')
  }
  return segments.join(path.sep)
}

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

let folderLocationStore = null
// Folders the user chose in the native folder picker for a vault folder's locations (QA D-33).
const pickedFolderLocations = new Set()

function folderLocationStoreNow() {
  if (folderLocationStore) return folderLocationStore
  const store = folderLocations.loadStore(app.getPath('userData'))
  // A store that could not be read is not kept: the next call reads the file again.
  if (!folderLocations.isUnreadableStore(store)) folderLocationStore = store
  return store
}

// Notices files added, changed or removed from outside FaNotes (Explorer, other
// programs, other sync tools) in the vault and its linked folder locations.
let vaultWatcher = null
let importWatcher = null
const importerFiles = createImporterFiles()
/** Latest watcher walk (with colors). Reusable once, for the getTree call that follows a change event,
 * and never across one of our own vault mutations (structure generation). */
const treeScanCache = createTreeScanCache()
let vaultWatcherRoot = null
function ensureVaultWatch(root) {
  if (vaultWatcher && vaultWatcherRoot === root) return
  vaultWatcher?.stop()
  importWatcher?.stop()
  importWatcher = null
  vaultWatcherRoot = root
  // The scan is the same walk getTree does. Keep the latest one so the renderer's
  // refresh after a change event can reuse it once instead of walking the vault again.
  const scanRoot = async () => {
    if (currentVaultPath !== root) throw new Error('vault changed')
    if (!await rootIsThere(root, vaultRootIdentity)) throw awayError(root)
    const generation = treeScanCache.begin()
    const entries = applyFormerPaths(applyFileColors(await readTreeDirectory(root, root, 0, await readFolderColors(root)), await readFileColorsForTree(root)), await readFormerPaths(root))
    treeScanCache.finish(generation, root, entries)
    treeScanCache.setLive(generation, root, entries)
    return entries
  }
  // A save names one folder: list just that folder (same entries as the full walk gives for it).
  const scanFolders = async (folders) => {
    if (currentVaultPath !== root) throw new Error('vault changed')
    if (!await rootIsThere(root, vaultRootIdentity)) throw awayError(root)
    const colors = await readFolderColors(root)
    const fileColors = await readFileColorsForTree(root)
    const formerPaths = await readFormerPaths(root)
    const listed = new Map()
    for (const folder of folders) {
      const absolute = folder ? path.join(root, ...folder.split('/')) : root
      // Plain folders inside the vault only, as in the full walk (no link anywhere on the way).
      const real = await fsp.realpath(absolute).catch(() => null)
      if (real !== absolute) return null
      if (folderLocations.exactPaths(folderLocationMap(root), folder)) return null
      listed.set(folder, applyFormerPaths(applyFileColors(await readTreeDirectory(root, absolute, folder ? folder.split('/').length : 0, colors, folder, root, true), fileColors), formerPaths))
    }
    // The live tree follows what the watcher just read (see tree-scan.cjs).
    treeScanCache.patchLive(root, listed)
    return listed
  }
  const getRoots = () => {
    const roots = [root]
    const map = folderLocationMap(root)
    for (const list of Object.values(map || {})) {
      if (Array.isArray(list)) for (const location of list) if (typeof location === 'string') roots.push(location)
    }
    return roots
  }
  vaultWatcher = vaultWatch.createVaultWatcher({
    getRoots,
    scan: scanRoot,
    scanFolders,
    watch: watchFolders,
    onChange: (diff) => {
      vaultSearchIndex?.markDirty()
      const visible = (list) => list.filter((entry) => !vaultWatch.isIgnoredWatchPath(entry))
      const cap = (list) => list.slice(0, 500)
      const lists = [visible(diff.added), visible(diff.removed), visible(diff.changed)]
      // Back again (a drive plugged in): nobody knows what happened meanwhile, so every open note is looked at.
      const truncated = diff.returned === true || lists.some((list) => list.length > 500)
      const payload = { added: cap(lists[0]), removed: cap(lists[1]), changed: cap(lists[2]), ...(truncated ? { truncated: true } : {}) }
      if (!truncated && !payload.added.length && !payload.removed.length && !payload.changed.length) return
      treeScanCache.markReusable(root)
      // An archive changed on disk (sync, another program): its working copy reloads (or merges at the next pack)
      // before the renderer re-reads the note.
      void (fanoteVaultInstance ? fanoteVaultInstance.checkArchives(root) : Promise.resolve()).catch(() => {})
        .then(() => fanoteLogicalChange(root, payload))
        .then((logical) => {
          // New files the import of old notes wrote are not "from outside"; the sidebar must not announce them.
          const imported = importerFiles.among(root, truncated ? null : logical.added)
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.vaultChanged, imported.length ? { ...logical, imported } : logical)
        })
    },
  })
  vaultWatcher.start()

  // Physical added-only view for companions/PDF side pages hidden by the UI tree. Changes to an existing file and
  // ordinary autosaves never hint; a first creation can hint once. No adopt() from UI/own-write trees: that could hide
  // a real arrival. Fs.watch or the periodic/full scan covers own mutations; stamp-based retries bound any own hints.
  const scanImports = async (folders = null) => {
    if (currentVaultPath !== root) throw new Error('vault changed')
    if (!fanoteFormatEnabled()) return []
    if (folderLocations.isUnreadableStore(folderLocationStoreNow())) throw new Error('folder locations unavailable')
    return scanImportCandidates(root, await createLocator(root, folderLocationMap(root)), folders)
  }
  importWatcher = vaultWatch.createVaultWatcher({
    getRoots,
    scan: () => scanImports(),
    scanFolders: async (folders) => importCandidateFolders(await scanImports(folders), folders),
    watch: watchFolders,
    isIgnoredPath: vaultWatch.isIgnoredImportWatchPath,
    fileChangesOnly: true,
    onChange: (diff) => {
      if (!diff.added.length || !fanoteFormatEnabled() || currentVaultPath !== root) return
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.vaultChanged, { added: [], removed: [], changed: [], importHint: true })
    },
  })
  importWatcher.start()
  // Build or load the search index after startup work, so the first search needs no file reads.
  const warm = setTimeout(() => { if (currentVaultPath === root) void getVaultSearchIndex(root).whenReady() }, 2500)
  warm.unref?.()
}

function folderLocationMap(vault) {
  const map = folderLocations.mapFor(folderLocationStoreNow(), vault)
  for (const place of Object.values(map).flat()) guardRoot(place, () => linkedPlaceIdentities.get(place) ?? null)
  return map
}

function rememberFolderLocationMap(vault, map) {
  const store = folderLocationStoreNow()
  folderLocations.writeMap(store, vault, map)
  folderLocations.saveStore(app.getPath('userData'), store)
  folderLocationStore = store
  auditAccess.check()
}

/** Records the identity of the open vault root, but only from a folder that holds something (see setCurrentVaultPath). */
async function recordVaultRootIdentity() {
  const generation = currentVaultGeneration
  const opened = currentVaultPath
  if (!opened) return
  const identity = await folderIdentity(opened, fsp.stat)
  if (identity && generation === currentVaultGeneration && currentVaultPath === opened) vaultRootIdentity = identity
  await innerMounts.remember(opened)
}

/** Called by the tree listing with what it just read in a linked folder's place: the drive is there at this moment. */
async function rememberLinkedPlace(place, entries) {
  if (linkedPlaceIdentities.has(place) || !showsEntries(entries.map((entry) => entry.name))) return
  const generation = currentVaultGeneration
  const identity = await folderIdentity(place)
  if (identity && generation === currentVaultGeneration) linkedPlaceIdentities.set(place, identity)
}

/**
 * Whether an entry that could not be found is CERTAINLY gone, not just out of reach: the vault root is the very folder
 * that was opened (not an empty mount point where a drive used to be), every linked place above the entry is the very
 * folder that was listed, every drive seen mounted above it is still mounted, and the folder holding the entry answers.
 * Never trusts the root lease.
 * When in doubt: false (keep the row, no sync delete, show the error). The price is a dead row in a folder that really
 * became empty, the safe side.
 */
async function entryCertainlyMissing(logical) {
  if (!currentVaultPath) return false
  // Only the identity taken when the vault was opened counts, never one taken now: the app writes a first note into a
  // vault without notes, also into an empty mount point, and that folder must not pass as the vault.
  if (!sameFolder(vaultRootIdentity, await folderIdentity(currentVaultPath, fsp.stat))) return false
  let root
  try { root = await assertCurrentVaultRoot() } catch { return false }
  const map = folderLocationMap(root)
  const segments = String(logical).split('/').filter(Boolean)
  if (!segments.length) return false
  for (let depth = 1; depth < segments.length; depth += 1) {
    const places = folderLocations.exactPaths(map, segments.slice(0, depth).join('/'))
    for (const place of places || []) {
      // The mount point a drive leaves behind is another folder than the one listed, whatever was written into it since.
      if (!sameFolder(linkedPlaceIdentities.get(place), await folderIdentity(place))) return false
    }
  }
  if (await innerMounts.away(root, path.join(root, ...segments))) return false
  const parent = segments.slice(0, -1).join('/')
  if (parent) {
    try { await resolveVaultPath(parent, { expected: 'directory' }) } catch { return false }
  }
  return true
}

/**
 * Gone at two looks a moment apart: a file that another program is replacing, or a drive that stutters, is not gone.
 * `absent` tells whether the file is not found (ENOENT and nothing else).
 */
async function entryStaysMissing(logical, absent) {
  if (!(await absent()) || !(await entryCertainlyMissing(logical))) return false
  await new Promise((resolve) => setTimeout(resolve, GONE_SECOND_LOOK_MS))
  return (await absent()) && entryCertainlyMissing(logical)
}

async function assertCurrentVaultRoot() {
  if (!currentVaultPath) await ensureBootstrap()
  await repairInterruptedInserts()
  // ensureBootstrap() may just have completed the same realpath/lstat/access
  // validation. Reusing that result for this very short lease removes two
  // duplicate NAS round trips while keeping every later operation guarded.
  if (
    validatedVaultGeneration === currentVaultGeneration &&
    Date.now() - validatedVaultAt < ROOT_VALIDATION_LEASE_MS
  ) return currentVaultPath
  const info = await fsp.lstat(currentVaultPath)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Der Vault wurde unsicher verändert.')
  const realRoot = await fsp.realpath(currentVaultPath)
  if (realRoot !== currentVaultPath) throw new Error('Der Vault wurde durch einen Link ersetzt.')
  // The empty folder an unplugged drive leaves at its mount point is not the vault: nothing is read from or saved into it.
  if (!await rootIsThere(realRoot, vaultRootIdentity)) throw awayError(realRoot)
  markCurrentVaultValidated()
  return realRoot
}

async function resolveVaultPathPhysical(
  relativePath,
  { allowRoot = false, allowMissing = false, allowInternal = false, expected = null, asContent = false } = {},
) {
  const root = await assertCurrentVaultRoot()
  const normalized = normalizeRelativePath(relativePath, { allowRoot, allowInternal })
  const logical = normalized.split(path.sep).join('/')
  const located = await folderLocations.resolveLocated({
    vault: root,
    logical,
    map: folderLocationMap(root),
    allowMissing,
    expected,
    asContent,
  })
  // The place may be known by a link; what is written goes to the folder behind it.
  if (located) guardRoot(located.anchor, () => linkedPlaceIdentities.get(located.anchor) ?? null)
  if (located && !await rootIsThere(located.anchor, linkedPlaceIdentities.get(located.anchor))) throw awayError(located.anchor)
  if (located) return { root, target: located.target, relativePath: logical, locationRoot: located.anchor }
  const segments = normalized ? normalized.split(path.sep) : []
  const target = path.resolve(root, ...segments)
  if (!isInsideRoot(root, target)) throw new Error('Der Pfad liegt außerhalb des Vaults.')

  let cursor = root
  let missing = false
  for (let index = 0; index < segments.length; index += 1) {
    cursor = path.join(cursor, segments[index])
    if (missing) continue
    try {
      const info = await fsp.lstat(cursor)
      if (info.isSymbolicLink()) throw new Error('Symbolische Links sind innerhalb des Vaults nicht erlaubt.')
      if (index < segments.length - 1 && !info.isDirectory()) throw new Error('Ein Pfadbestandteil ist kein Ordner.')
      if (index === segments.length - 1) {
        if (expected === 'file' && !info.isFile()) throw new Error('Die gewählte Datei ist keine reguläre Datei.')
        if (expected === 'directory' && !info.isDirectory()) throw new Error('Der gewählte Pfad ist kein Ordner.')
      }
    } catch (error) {
      if (error?.code === 'ENOENT' && allowMissing) {
        missing = true
        continue
      }
      throw error
    }
  }

  const existingAncestor = missing ? path.dirname(cursor) : target
  try {
    const realExisting = await fsp.realpath(existingAncestor)
    if (!isInsideRoot(root, realExisting)) throw new Error('Der Pfad verlässt den Vault über einen Link.')
  } catch (error) {
    if (!missing || error?.code !== 'ENOENT') throw error
  }
  return { root, target, relativePath: normalized.split(path.sep).join('/') }
}

// ---- .fanote notes (docs/FANOTE_FORMAT.md 2.7, 7.1) ---------------------------------------------------------
// A note stored in `A/X.fanote` keeps its logical path (`A/X.md`, `A/X.pdf`, `A/X.famd`, `A/X.story/...`). When no
// legacy file of that name exists, resolveVaultPath maps the logical path to the note's working copy outside the
// vault; editors keep their IPC and never see the archive. Reading archives is always on; conversion and new
// archive notes need the `experimentalFanoteFormat` flag (or FANOTES_FANOTE_FORMAT=1 in tests).
let fanoteVaultInstance = null
/** The conversion (fanote-convert.cjs), once its IPC is registered. */
let fanoteConverter = null
/** The importer (fanote-import.cjs), once its IPC is registered. */
let fanoteImporter = null
/** Whether the loose `.famd` beside a typed note is that note's handwriting (fanote-foreign-ink.cjs). */
const foreignInk = createForeignInk({
  find: (relative) => resolveVaultPathPhysical(relative, { expected: 'file' }).catch((error) => {
    if (error?.code === 'ENOENT') return null
    throw error
  }),
  statOf: (target) => statRegularFileNoFollow(target, MAX_FAMD_BYTES),
  readText: async (target) => (await readRegularFileNoFollow(target, MAX_FAMD_BYTES)).toString('utf8'),
  looseMayWait: () => fanoteFormatEnabled(),
  decide: (root, famd) => fanoteImporter ? fanoteImporter.foreignCompanion(root, famd) : false,
})
/**
 * Whether the loose handwriting `famd` stands in the file list as a page of its own although a note of its name (`note`, a tree
 * entry) is beside it: the note does not show it (`noteInkFile`), so it would be seen nowhere. `archiveBeside`: an archive
 * in the folder starts with the name. Asked without that sign only when the last import left the file: it reads the file.
 */
const looseInkStandsAlone = async (famd, note, archiveBeside) => {
  if (!fanoteFormatEnabled() || !fanoteImporter) return false
  if (note.archivePath && note.extension === 'pdf') return true
  if (!note.archivePath && (note.extension === 'pdf' || !(archiveBeside || fanoteImporter.leftInk().has(famd)))) return false
  // Not known now: as ever. The note asks again before it shows or writes anything.
  return foreignInk.isForeign(note.relativePath).catch(() => false)
}
const looseFile = (relative) => resolveVaultPathPhysical(relative, { expected: 'file' }).then((found) => found.target)
/**
 * The folders one call of the window has listed: a save asks several times whose the handwriting is. A listing is used again only
 * within that call, for a second at most (a call can wait for a lock), and only while the folder itself says that nothing came,
 * went or was renamed in it. So every question is asked of the disk as it is then, and a big folder is read once.
 */
const callListings = new (require('node:async_hooks').AsyncLocalStorage)()
const LISTING_MS = 1000
const foldersNow = async (places) => (await Promise.all(places.map(async (place) => {
  const info = await fsp.stat(place, { bigint: true })
  // Whole seconds: a drive (FAT) that does not say so exactly, or at all. There every question lists again.
  if (info.mtimeNs % 1_000_000_000n === 0n) return `${process.hrtime.bigint()}`
  return `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`
}))).join('\n')
/** Whose `X.famd` is when a PDF and a text note have one name (famd-owner.cjs). Asks the disk, never a working copy. */
const famdOwners = createFamdOwners({
  namesIn: async (dir) => {
    const root = await assertCurrentVaultRoot()
    const places = folderLocations.exactPaths(folderLocationMap(root), dir) || [(await resolveVaultPathPhysical(dir, { allowRoot: true, expected: 'directory' })).target]
    const known = callListings.getStore()
    const now = known && await foldersNow(places)
    const before = known?.get(places.join('\n'))
    if (before && before.now === now && Date.now() - before.at < LISTING_MS) return before.names
    const names = Promise.all(places.map((place) => fsp.readdir(place, { withFileTypes: true }))).then((all) => all.flat().filter((entry) => entry.isFile()).map((entry) => entry.name))
    // `now` is from before the listing: what changed meanwhile makes the next question list again. Questions asked side by side share it.
    known?.set(places.join('\n'), { now, at: Date.now(), names })
    return names
  },
  statOf: async (relative) => {
    try {
      const info = await fsp.lstat(await looseFile(relative))
      return { mtimeMs: info.mtimeMs, size: info.size, ino: info.ino }
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
  },
  readText: async (relative) => (await readRegularFileNoFollow(await looseFile(relative), MAX_FAMD_BYTES)).toString('utf8'),
  readBytes: async (relative) => readRegularFileNoFollow(await looseFile(relative), MAX_FAMD_BYTES),
  archiveText: async (relative) => {
    const file = await looseFile(relative)
    const summary = await fanoteStore.peekFanote(file)
    if (summary.error) throw new Error(`Cannot read the archive: ${summary.error}`)
    if (summary.kind !== 'markdown') return null
    return Buffer.from(await (await fanoteStore.readFanoteFile(file)).archive.read(fanoteLayout.ENTRY.noteMd)).toString('utf8')
  },
  pdfArchive: async (relative) => {
    const summary = await fanoteStore.peekFanote(await looseFile(relative))
    if (summary.error) throw new Error(`Cannot read the archive: ${summary.error}`)
    return summary.kind === 'pdf'
  },
  writeNew: async (relative, bytes) => {
    const { target } = await resolveVaultPathPhysical(relative, { allowMissing: true, expected: 'file' })
    return queueFileWrite(target, () => atomicWrite(target, bytes, { mode: 0o600, exclusive: true }))
  },
  factsOf: async (relative, info) => (info.size >= FAMD_ASYNC_CHARS && info.size <= MAX_FAMD_BYTES ? famdFactsOffThread(await looseFile(relative)) : null),
  pendingIn: (dir) => arrivingFiles.namesIn(currentVaultPath, dir),
})

/** The answer for a loose note or a PDF, null when nobody has to ask. A typed archive has handwriting of its own (`inkIsForeign`). */
async function inkSideOf(notePath, was = undefined) {
  const now = await famdOwners.ask(notePath)
  // A save of the text comes before the one of the `.famd`: until then that repeats the text the note had.
  const asked = now && typeof was === 'string' && now.answer.note !== now.file ? await famdOwners.ask(notePath, { was }) : now
  return asked && !asked.archive ? asked : null
}

/** `isForeign` looks for a sign of a PDF in the text of the file: `famdOwners` has read it just now and found none. */
const knownPlain = (notePath) => (famdOwners.isPlain(companionNotePath(notePath, '.famd')) ? '' : null)

/** Whether the loose `X.famd` is not the handwriting of this note or PDF. */
async function inkIsForeign(notePath, text = null) {
  const asked = await famdOwners.ask(notePath)
  if (!asked) return foreignInk.isForeign(notePath, text ?? knownPlain(notePath))
  // Beside a typed archive only what is certainly its own is shown with it (docs/FANOTE_FORMAT.md 11.6).
  return asked.archive ? asked.answer.note !== asked.file : asked.row.show !== 'famd'
}

const blockedInk = (asked) => famdRefusal({
  'maybe-hidden': 'Es gibt auch eine Notiz mit diesem Namen. Darum lässt sich auf diesem PDF nicht schreiben. Das PDF hat vielleicht Handschrift, die hier nicht angezeigt wird; sie liegt bei der Notiz.',
  'name-taken': 'Es gibt auch eine Notiz mit diesem Namen. Darum lässt sich auf diesem PDF nicht schreiben.',
}[asked.file === asked.entry.pdf ? asked.answer.pdfSays : null] ?? (asked.answer.outcome === 'newer'
  ? 'Die Handschrift unter diesem Namen braucht eine neuere FaNotes-Version. Sie bleibt, wie sie ist. Darum lässt sich hier nicht von Hand schreiben.'
  : asked.answer.outcome === 'damaged'
  ? 'Die Handschrift unter diesem Namen ist beschädigt. Sie bleibt, wie sie ist. Darum lässt sich hier nicht von Hand schreiben.'
  : asked.answer.outcome === 'unreadable'
  ? 'Eine Datei mit diesem Namen ist gerade nicht lesbar. Darum lässt sich hier noch nicht von Hand schreiben.'
  : asked.answer.owner !== 'pdf' ? 'Es gibt noch eine andere Notiz mit diesem Namen. Darum lässt sich in dieser Notiz nicht von Hand schreiben. Unter einem anderen Namen geht es.'
  : asked.entry.pdf
  ? 'Es gibt auch ein PDF mit diesem Namen, und die Handschrift unter diesem Namen gehört zu ihm. Darum lässt sich in dieser Notiz nicht von Hand schreiben.'
  : 'Neben dieser Notiz liegt eine Handschrift mit demselben Namen, die wahrscheinlich zu einem PDF gehört. Benenne die Notiz um, dann kann hier geschrieben werden.'), asked.answer.outcome)

/**
 * Before the user's ink, box, mark or link goes into the `.famd` of a note or PDF: refuses where it is not its own, and keeps the
 * file as a conflict copy where nobody can say. Asked again under the lock of the file. Returns what `inkChanged` is told after.
 * `ofThisNote`: whether the strokes were made on the note that is there now (`assertInkNote`). That is the second question: while the
 * file is not its own nothing is decided about them, and for strokes that never go into it nothing is copied.
 */
async function beforeInkChange(notePath, was = undefined, ofThisNote = null) {
  const asked = await inkSideOf(notePath, was)
  if (asked?.row.write === 'blocked' || asked?.row.write === 'refused') throw blockedInk(asked)
  await ofThisNote?.()
  if (asked?.row.write === 'copy-then-famd') await famdOwners.keepCopy(asked, { writing: true })
  return asked
}
const inkChanged = async (asked) => {
  if (asked?.row.write === 'copy-then-famd' && asked.famdPath) await famdOwners.wrote(asked.famdPath)
}

/** The files the sync is still bringing (sync-arriving.cjs). */
const arrivingFiles = require('./sync-arriving.cjs').createArrivingFiles({ directory: () => path.join(app.getPath('userData'), 'sync') })

/**
 * One notice after the repair of archives 2026.12.1-beta.5 put into the vault folder hidden behind a linked folder:
 * what moved into the linked folder, what became a conflict copy, what was set aside (and where to get it back), and
 * what could not be moved. Each archive is reported once per app start (the repair runs before every conversion run).
 */
const linkedRepairReported = new Set()
function showLinkedRepairNotice(root, result) {
  if (root !== currentVaultPath) return
  const fresh = (kind, items) => items.filter((item) => {
    const key = `${root}\0${kind}\0${item.path}`
    if (linkedRepairReported.has(key)) return false
    linkedRepairReported.add(key)
    return true
  })
  const moved = fresh('moved', result.moved ?? [])
  const conflicts = fresh('conflict', result.conflicts ?? [])
  const setAside = fresh('aside', result.setAside ?? [])
  const failed = fresh('failed', result.failed ?? [])
  console.warn('FaNotes: .fanote-Dateien verknüpfter Ordner repariert:', JSON.stringify(result))
  if (!moved.length && !conflicts.length && !setAside.length && !failed.length) return
  const language = currentUiLanguage()
  const t = (value) => localizeText(value, language)
  const list = (items) => items.slice(0, 12).map((item) => `• ${item}`).concat(items.length > 12 ? [`• … (+${items.length - 12})`] : [])
  const lines = []
  if (moved.length) lines.push(t('In den verknüpften Ordner verschoben:'), ...list(moved.map((item) => item.path)), '')
  if (conflicts.length) lines.push(t('Anderer Inhalt als die Notiz im verknüpften Ordner, als Konfliktkopie daneben gelegt:'), ...list(conflicts.map((item) => item.to)), '')
  if (setAside.length) {
    lines.push(t('Beiseitegelegt (gleicher Inhalt wie im verknüpften Ordner, oder dort nicht mehr vorhanden, also vielleicht gelöscht):'), ...list(setAside.map((item) => item.path)), '')
    lines.push(t('Sie liegen im Vault unter .fanotes/linked-leftovers. Zum Zurückholen eine Datei von dort in den gewünschten Ordner kopieren.'), '')
  }
  if (failed.length) lines.push(t('Konnten nicht verschoben werden und bleiben, wo sie sind (neuer Versuch beim nächsten Start):'), ...list(failed.map((item) => item.path)), '')
  lines.push(t('Nichts wurde gelöscht. Die Notizen in deinen verknüpften Ordnern sind unverändert.'))
  const options = {
    type: 'info',
    title: t('Verknüpfte Ordner repariert'),
    message: t('FaNotes hat .fanote-Dateien an den Ort ihrer verknüpften Ordner gebracht.'),
    detail: lines.join('\n'),
    buttons: ['OK'],
    noLink: true,
  }
  void dialog.showMessageBox(...[mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, options].filter(Boolean)).catch(() => {})
}
function fanoteVault() {
  if (fanoteVaultInstance) return fanoteVaultInstance
  fanoteVaultInstance = new FanoteVault({
    userDataDir: app.getPath('userData'),
    appVersion: app.getVersion(),
    deviceName: () => require('node:os').hostname(),
    log: (message, detail) => console.warn(`FaNotes: ${message}`, detail ?? ''),
    onPacked: (event) => { fanoteDiag('packed', event); fanoteArchiveWritten(event) },
    onReloaded: (event) => { fanoteDiag('reloaded', event); void fanoteArchiveReloaded(event) },
    onConflict: (event) => fanoteArchiveWritten({ ...event, archivePath: event.conflictPath }),
    onReplaced: (event) => { fanoteDiag('replaced', event); fanoteNoteReplaced(event) },
    windowCall: () => windowCalls.getStore() ?? null,
    recordedDates: (root, archivePath) => syncedNoteDates(app.getPath('userData'), root, fanoteArchiveIdentity(root, archivePath) ?? ''),
    renderPreview: (root, session, contentHash) => requestFanotePreview(root, session, contentHash),
    timings: fanoteTestTimings(),
    // A pack reads and replaces the archive in the same per-path queue as saves and sync writes of that path.
    // An archive in a linked folder is queued under its logical path, like every other write there.
    identityOf: (root, archivePath) => fanoteArchiveIdentity(root, archivePath),
    serializeArchiveWrite: (root, archivePath, operation) => {
      const relative = fanoteArchiveIdentity(root, archivePath) ?? '..'
      if (root !== currentVaultPath || relative.startsWith('..')) return operation()
      return queueLogicalFileWrite(root, currentVaultGeneration, relative, operation)
    },
  })
  return fanoteVaultInstance
}

/**
 * Vault path (`A/X.fanote`) of an archive on disk, also in a linked folder (folder-locations.cjs), or null when it is
 * neither in the vault nor in a linked folder.
 */
function fanoteArchiveIdentity(root, archivePath) {
  if (!root || typeof archivePath !== 'string') return null
  const identity = folderLocations.identityPath(root, archivePath, folderLocationMap(root))
  return identity && !identity.startsWith('..') ? identity : null
}

/** The archive file of a vault path on disk: in its linked folder when it lies in one, else in the vault. */
async function fanoteArchiveAbsolute(root, archiveRelative, { allowMissing = false } = {}) {
  const located = await folderLocations.resolveLocated({ vault: root, logical: archiveRelative, map: folderLocationMap(root), expected: 'file', allowMissing }).catch(() => null)
  return located?.target ?? path.join(root, ...archiveRelative.split('/'))
}

/**
 * Watcher events name archives (`A/X.fanote`); the renderer knows notes by their logical paths (`A/X.md`). Archive
 * paths are replaced by the logical path (an unreadable or unknown archive keeps its own name).
 */
async function fanoteLogicalChange(root, payload) {
  const mapList = async (list, removed) => Promise.all(list.map(async (relative) => {
    if (!fanoteLayout.isFanotePath(relative)) return relative
    const absolute = await fanoteArchiveAbsolute(root, relative, { allowMissing: removed })
    const summary = removed ? fanoteStore.lastKnownSummary(absolute) : await fanoteStore.peekFanote(absolute).catch(() => null)
    if (!summary || summary.error || !summary.kind) return relative
    return fanoteLayout.logicalPathFor(relative, summary.kind, summary.legacyExtension) ?? relative
  }))
  if (![...payload.added, ...payload.removed, ...payload.changed].some((relative) => fanoteLayout.isFanotePath(relative))) return payload
  return { ...payload, added: await mapList(payload.added, false), removed: await mapList(payload.removed, true), changed: await mapList(payload.changed, false) }
}

/**
 * A write into a working copy is invisible to the vault watcher. The renderer hears about it as it would about a
 * saved legacy file (it already ignores its own saves), so a note changed by the main process (text fields, homework,
 * calendar) reloads in the editor.
 */
const fanoteWorkWrites = new Set()
let fanoteWorkWriteTimer = null
function noteFanoteWorkWrite(targetPath) {
  const owner = fanoteVaultInstance?.sessionForWorkPath(targetPath)
  if (!owner || !currentVaultPath) return
  const entry = path.relative(owner.session.entriesDir, targetPath).split(path.sep).join('/')
  const archiveRelative = fanoteArchiveIdentity(currentVaultPath, owner.session.archivePath)
  if (!archiveRelative) return
  const mapped = fanoteLayout.legacyPathsForArchive(archiveRelative, owner.session.manifest.kind, [entry], owner.session.manifest.legacyExtension)[0]
  if (!mapped?.legacyPath) return
  fanoteWorkWrites.add(mapped.legacyPath)
  if (fanoteWorkWriteTimer) return
  fanoteWorkWriteTimer = setTimeout(() => {
    fanoteWorkWriteTimer = null
    const changed = [...fanoteWorkWrites].filter((relative) => !vaultWatch.isIgnoredWatchPath(relative))
    fanoteWorkWrites.clear()
    if (changed.length && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.vaultChanged, { added: [], removed: [], changed })
  }, 120)
  fanoteWorkWriteTimer.unref?.()
}

/** Test diagnostics (FANOTES_TEST_DIAG=1): one line per pack and reload. */
function fanoteDiag(what, event) {
  if (process.env.FANOTES_TEST_DIAG !== '1') return
  const { root: _root, archivePath, ...rest } = event ?? {}
  console.log(`[test-diag] fanote ${what} ${archivePath ? path.basename(archivePath) : ''} ${JSON.stringify(rest)}`)
}

/**
 * App checks only (never in a packaged app): FANOTES_TEST_SYNC_HOLD names a file `{ "pattern": "...", "ms": 3000 }`. The
 * next sync write of a matching path takes it away and waits that long before its compare-and-swap, so a check types at
 * the moment another device's version lands (check-typing-during-sync.mjs, phase "moment").
 */
function testSyncWriteHold() {
  const control = !app.isPackaged ? process.env.FANOTES_TEST_SYNC_HOLD : ''
  if (!control) return undefined
  return async (relativePath) => {
    let order = null
    try { order = JSON.parse(await fsp.readFile(control, 'utf8')) } catch { return }
    if (!new RegExp(order.pattern, 'u').test(relativePath)) return
    await fsp.rm(control, { force: true })
    await new Promise((resolve) => setTimeout(resolve, Math.min(Number(order.ms) || 0, 30_000)))
  }
}

/** Shorter idle/preview timings for the app checks; never in a packaged app. */
function fanoteTestTimings() {
  if (app.isPackaged || !process.env.FANOTES_FANOTE_TEST_TIMINGS) return undefined
  try {
    const parsed = JSON.parse(process.env.FANOTES_FANOTE_TEST_TIMINGS)
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => Number.isFinite(value) && value >= 50))
  } catch {
    return undefined
  }
}

function fanoteFormatEnabled() {
  return currentSettings.experimentalFanoteFormat === true || process.env.FANOTES_FANOTE_FORMAT === '1'
}

/** New notes of this folder are archives (docs/FANOTE_FORMAT.md 11.1); else they are loose files that convert later. */
const newNotesAreArchives = async (root, parent) => fanoteFormatEnabled() && await newNoteAsArchiveFor(root, parent)

/** The folders whose names a new note of `parent` must not take: all of a linked folder's, else its own. */
const occupiedRootsOf = (root, parent, parentTarget) => {
  const contentRoots = folderLocations.contentRoots(folderLocationMap(root), root, parent)
  return contentRoots.mapped ? contentRoots.roots : parentTarget
}

/** Logical path of a vault-relative archive path, or null (unknown kind, unreadable). */
async function fanoteLogicalPathOf(root, archiveRelative) {
  const summary = await fanoteStore.peekFanote(await fanoteArchiveAbsolute(root, archiveRelative))
  if (summary.error || !summary.kind) return null
  return fanoteLayout.logicalPathFor(archiveRelative, summary.kind, summary.legacyExtension)
}

/** After a pack: tell sync (as a save does) and the search index; the watcher reports the logical path. */
function fanoteArchiveWritten(event) {
  vaultSearchIndex?.markDirty()
  if (mainWindow && !mainWindow.isDestroyed() && event?.archivePath && currentVaultPath && event.root === currentVaultPath) {
    const archivePath = fanoteArchiveIdentity(currentVaultPath, event.archivePath)
    if (archivePath) mainWindow.webContents.send(IPC.fanoteArchiveWritten, { archivePath, ...(event.reason ? { reason: event.reason } : {}) })
  }
}

/** Another note took the place of an open one: the window saves what it has of the old one and then takes the new one. */
function fanoteNoteReplaced(event) {
  if (!currentVaultPath || event?.root !== currentVaultPath || !mainWindow || mainWindow.isDestroyed()) return
  const archivePath = fanoteArchiveIdentity(currentVaultPath, event.archivePath)
  const notePath = archivePath && fanoteLayout.logicalPathFor(archivePath, event.kind, event.legacyExtension)
  if (notePath) mainWindow.webContents.send(IPC.noteReplaced, { archivePath, notePath })
}

/** The window lost all notes it had (reload, crash). Its calls from now on mean what is on the disk now. */
function fanoteWindowStartsAnew() {
  void fanoteVaultInstance?.windowStartsAnew(windowCallCount + 1)
}

/** A working copy was replaced from disk (sync pulled a newer version): the renderer reloads the logical note. */
async function fanoteArchiveReloaded(event) {
  if (!currentVaultPath || event?.root !== currentVaultPath || !mainWindow || mainWindow.isDestroyed()) return
  const archiveRelative = fanoteArchiveIdentity(currentVaultPath, event.archivePath)
  if (!archiveRelative) return
  const logical = await fanoteLogicalPathOf(currentVaultPath, archiveRelative).catch(() => null)
  if (!logical) return
  // The note and the files it stands for as a legacy note (its .famd companion): an open
  // PDF reloads its boxes and ink as it does when a legacy companion changes on disk.
  const legacy = typeof event.kind === 'string' && Array.isArray(event.entries)
    ? fanoteLayout.legacyPathsForArchive(archiveRelative, event.kind, event.entries, event.legacyExtension).map((mapped) => mapped.legacyPath)
    : []
  const changed = [...new Set([logical, ...legacy.filter((relative) => typeof relative === 'string' && !vaultWatch.isIgnoredWatchPath(relative))])]
  mainWindow.webContents.send(IPC.vaultChanged, { added: [], removed: [], changed })
}

/** Resolves a vault path to an existing archive file without mounting (used by the mount itself). */
async function resolveFanoteArchiveFile(archiveRelative) {
  const resolved = await resolveVaultPathPhysical(archiveRelative, { expected: 'file' })
  return { root: resolved.root, target: resolved.target, relativePath: resolved.relativePath }
}

/**
 * Like resolveVaultPath, but a note stored in a .fanote resolves to the archive file itself (rename, move, trash,
 * reveal, colours). The result carries `fanote: { logical, kind }` and `relativePath` is the archive's path.
 */
async function resolveVaultEntry(relativePath, options = {}) {
  try {
    return await resolveVaultPathPhysical(relativePath, options)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    const logical = normalizeRelativePath(relativePath, { allowInternal: options.allowInternal }).split(path.sep).join('/')
    const archive = await fanoteVault().archiveFor(logical, resolveFanoteArchiveFile)
    if (!archive) throw error
    return { root: archive.root, target: archive.target, relativePath: archive.relativePath, fanote: { logical, kind: archive.kind, legacyExtension: archive.legacyExtension } }
  }
}

async function resolveVaultPath(relativePath, options = {}) {
  let resolved
  try {
    resolved = await resolveVaultPathPhysical(relativePath, options)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    const logical = normalizeRelativePath(relativePath, { allowRoot: options.allowRoot, allowInternal: options.allowInternal }).split(path.sep).join('/')
    const mounted = await resolveFanoteMount(logical, options)
    if (mounted) return mounted
    throw error
  }
  // A missing path may still be a part of a note stored in an archive (a companion not written yet, a new scene).
  if (options.allowMissing && resolved.relativePath && !await fsp.lstat(resolved.target).then(() => true, () => false)) {
    const mounted = await resolveFanoteMount(resolved.relativePath, options)
    if (mounted) return mounted
  }
  return resolved
}

async function resolveFanoteMount(logical, { allowMissing = false, expected = null } = {}) {
  if (!logical) return null
  if (logical.startsWith(fanoteLayout.WORKSHEETS_PREFIX) && !logical.slice(fanoteLayout.WORKSHEETS_PREFIX.length).includes('/')) {
    const name = logical.slice(fanoteLayout.WORKSHEETS_PREFIX.length)
    const id = name.split('.')[0]
    const directory = currentVaultPath && /^[a-zA-Z0-9_-]{1,96}$/u.test(id) ? await fanoteVaultInstance?.worksheetDirectory(currentVaultPath, id) : null
    if (!directory) return null
    const target = path.join(directory, name)
    if (!allowMissing) await fsp.lstat(target)
    return { root: currentVaultPath, target, relativePath: logical, fanote: { worksheet: id } }
  }
  const mounted = await fanoteVault().resolve(logical, resolveFanoteArchiveFile)
  if (!mounted) return null
  const info = await fsp.lstat(mounted.target).catch((error) => {
    if (error?.code === 'ENOENT') return null
    throw error
  })
  if (!info) {
    if (!allowMissing) throw Object.assign(new Error(`ENOENT: ${logical}`), { code: 'ENOENT' })
    await makeFolders(path.dirname(mounted.target), { mode: 0o700 })
  } else {
    if (expected === 'file' && !info.isFile()) throw new Error('Die gewählte Datei ist keine reguläre Datei.')
    if (expected === 'directory' && !info.isDirectory()) throw new Error('Der gewählte Pfad ist kein Ordner.')
  }
  return {
    root: mounted.root,
    target: mounted.target,
    relativePath: logical,
    fanote: { archivePath: mounted.archivePath, archiveRelativePath: mounted.archiveRelativePath, entry: mounted.entry, kind: mounted.kind, logicalNote: mounted.logicalNote },
  }
}

const FANOTE_LOGICAL_EXTENSIONS = ['.md', '.markdown', '.famd', '.pdf', '.story']

/**
 * A free `<stem>.fanote` in a folder: neither the archive name nor any logical name of its stem is taken. `note`: what it is
 * for, `{ folder, kind, legacyExtension }`. The names of the task list and the calendar stay free of other notes: a PDF
 * called `Kalender` becomes `Kalender (PDF).fanote`.
 */
function freeFanoteName(desiredStem, occupied, { folder, kind, legacyExtension }) {
  const labelled = fanoteLayout.isListNameOfOther(folder, desiredStem, kind, legacyExtension)
  for (let number = 1; number <= 10000; number += 1) {
    const archive = `${desiredStem}${fanoteLayout.FANOTE_EXTENSION}`
    const name = labelled || number > 1
      ? changedName(archive, (whole) => `${whole.slice(0, -fanoteLayout.FANOTE_EXTENSION.length)}${labelled ? fanoteLayout.kindSuffix(kind, number) : ` ${number}`}${fanoteLayout.FANOTE_EXTENSION}`)
      : archive
    const stem = name.slice(0, -fanoteLayout.FANOTE_EXTENSION.length)
    if (nameTaken(name, occupied)) continue
    if (FANOTE_LOGICAL_EXTENSIONS.some((extension) => nameTaken(`${stem}${extension}`, occupied))) continue
    return name
  }
  throw new Error('Es konnte kein eindeutiger Name erzeugt werden.')
}

/** The stem a renamed archive note should get: the new name without a note extension. */
function fanoteStemFromName(name) {
  const extension = path.extname(name)
  return extension && [...FANOTE_LOGICAL_EXTENSIONS, fanoteLayout.FANOTE_EXTENSION].includes(extension.toLocaleLowerCase('en-US')) ? name.slice(0, -extension.length) : name
}

/**
 * Crash recovery (docs/FANOTE_FORMAT.md 7.5) a moment after a vault opens. A note opened before that recovers its own
 * working copy when it is opened, so nothing waits for this.
 */
function scheduleFanoteRecovery(root) {
  const timer = setTimeout(() => {
    if (currentVaultPath !== root) return
    // Archives 2026.12.1-beta.5 wrote into the vault folder hidden behind a linked folder go where they belong.
    void fanoteConverter?.repairLinkedLeftovers(root).catch((error) => console.warn('FaNotes: .fanote-Reparatur verknüpfter Ordner fehlgeschlagen:', error?.message ?? error))
    void repairInterruptedInserts().then(() => fanoteVault().recover(root)).then((results) => {
      const acted = results.filter((item) => item.action !== 'removed-clean')
      if (acted.length) console.warn('FaNotes: .fanote-Arbeitskopien wiederhergestellt:', JSON.stringify(acted.map((item) => ({ action: item.action, conflict: Boolean(item.conflictPath) }))))
    }).catch((error) => console.warn('FaNotes: .fanote-Arbeitskopien konnten nicht geprüft werden:', error?.message ?? error))
  }, 3000)
  timer.unref?.()
}

let fanoteQuitPacked = false
let fanoteSuspendHandlerInstalled = false
/** Quit, logout, suspend: pack every dirty working copy (at most 15 s in total, 7.3). Resolves to what happened per archive. */
async function packFanoteSessions(reason, budgetMs = 15_000) {
  if (!fanoteVaultInstance) return []
  try {
    // An insertion between two of its files ends first: an archive never gets half of it.
    await pendingInserts.idle(Math.min(5000, budgetMs / 2))
    const results = await fanoteVaultInstance.packAll({ budgetMs, reason })
    if (process.env.FANOTES_TEST_DIAG === '1') console.log(`[test-diag] fanote pack ${reason}`, JSON.stringify(results.map((item) => ({ ...item, archivePath: path.basename(item.archivePath) }))))
    const failed = results.filter((item) => item.error || item.skipped)
    if (failed.length) console.warn(`FaNotes: ${failed.length} .fanote-Notizen wurden beim ${reason} nicht gepackt; die Arbeitskopie bleibt erhalten.`)
    return results
  } catch (error) {
    console.warn('FaNotes: .fanote-Notizen konnten nicht gepackt werden:', error?.message ?? error)
    return []
  }
}

const fanotePreviewWaiters = new Map()
let fanotePreviewCounter = 0
const FANOTE_PREVIEW_TIMEOUT_MS = 30_000
/** A request the window has not acknowledged by then was not taken (no listener at that moment): no preview now. */
const FANOTE_PREVIEW_ACK_MS = 3_000

/** True when a PDF note's working copy holds no marks: no ink, text boxes, highlights, body text or side pages. */
async function fanotePdfIsUnmarked(session) {
  const read = (name) => fsp.readFile(path.join(session.entriesDir, name), 'utf8').catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  return fanotePdfEntriesUnmarked(await read('side-pages.famd'), await read('note.famd'))
}

function fanotePdfEntriesUnmarked(sidePages, famd) {
  if (sidePages !== null && sidePages !== undefined) return false
  if (famd === null || famd === undefined) return true
  const parsed = parseFamd(famd, { unpack: false })
  if (String(parsed.markdown ?? '').trim()) return false
  const payload = parsed.payload
  return !payload || (!inkHasMarks(payload.ink) && !payloadHoldsPlacedText(payload))
}

/**
 * preview.pdf for the current content of a working copy (docs/FANOTE_FORMAT.md 6): an unmarked PDF note is its
 * document; anything else is rendered by the renderer with the export code (text notes headless, handwriting and
 * marked PDF notes only while open and the window is in the background). Null when nothing can render it now.
 */
async function requestFanotePreview(root, session, contentHash) {
  if (root !== currentVaultPath) return null
  if (session.manifest.kind === 'pdf' && await fanotePdfIsUnmarked(session)) {
    return PREVIEW_IS_DOCUMENT
  }
  if (session.manifest.kind === 'story') return null
  const archiveRelative = fanoteArchiveIdentity(root, session.archivePath)
  if (!archiveRelative) return null
  const logicalPath = fanoteLayout.logicalPathFor(archiveRelative, session.manifest.kind, session.manifest.legacyExtension)
  if (!logicalPath) return null
  return askRendererForPreview({ path: logicalPath, kind: session.manifest.kind, contentHash })
}

/** One preview render by the renderer (30 s at most); null when it cannot render now. */
function askRendererForPreview(request) {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve(null)
  fanotePreviewCounter += 1
  const requestId = fanotePreviewCounter
  return new Promise((resolve) => {
    const finish = () => {
      fanotePreviewWaiters.delete(requestId)
      clearTimeout(timer)
      clearTimeout(ackTimer)
      resolve(null)
    }
    const timer = setTimeout(finish, FANOTE_PREVIEW_TIMEOUT_MS)
    const ackTimer = setTimeout(finish, FANOTE_PREVIEW_ACK_MS)
    timer.unref?.()
    ackTimer.unref?.()
    fanotePreviewWaiters.set(requestId, { resolve, timer, ackTimer, finish })
    mainWindow.webContents.send(IPC.fanotePreviewRequest, { requestId, ...request })
  })
}

/** The window reloads, crashed or closed: nobody will answer the open requests. */
function giveUpFanotePreviews() {
  for (const waiter of [...fanotePreviewWaiters.values()]) waiter.finish()
}

/**
 * Hooks the conversion (`fanote-convert.cjs`) takes from the mount:
 * - `renderPreview(family)`: an unmarked PDF note's preview is its document; a text note is rendered headless from
 *   its legacy file, which still exists while its family is converted; anything else keeps the placeholder;
 * - `isBusy(legacyPath)`: a note saved in the last 15 s is being edited and is converted in a later batch;
 * - `releaseSessions(root)`: packs and closes every working copy before archives are converted back.
 */
const recentNoteWrites = new Map()
const NOTE_BUSY_MS = 15_000
let lastNoteWriteAt = 0
function rememberNoteWrite(relativePath) {
  lastNoteWriteAt = Date.now()
  recentNoteWrites.set(relativePath, Date.now())
  if (recentNoteWrites.size > 2000) {
    for (const [key, at] of recentNoteWrites) if (Date.now() - at > NOTE_BUSY_MS) recentNoteWrites.delete(key)
  }
}
/** Files whose last write only moved page statistics on: vault path -> the time that write gave them. */
const statisticsSaves = new Map()
/** `write` only moves the page statistics in `target` on. Something else written just before still counts as an edit. */
async function savingStatistics(relativePath, target, write) {
  const timeOf = () => fsp.stat(target).then((info) => Math.floor(info.mtimeMs), () => null)
  const before = await timeOf()
  const settled = before !== null && (statisticsSaves.get(relativePath) === before || Math.abs(Date.now() - before) >= NOTE_BUSY_MS)
  await write()
  const after = settled ? await timeOf() : null
  statisticsSaves.delete(relativePath)
  if (after !== null) statisticsSaves.set(relativePath, after)
  while (statisticsSaves.size > 500) statisticsSaves.delete(statisticsSaves.keys().next().value)
}
function fanoteConversionHooks() {
  return {
    renderPreview: async (family) => {
      if (family?.root !== currentVaultPath || !(family.entries instanceof Map)) return null
      const text = (name) => (family.entries.has(name) ? Buffer.from(family.entries.get(name)).toString('utf8') : null)
      if (family.kind === 'pdf') {
        return fanotePdfEntriesUnmarked(text('side-pages.famd'), text('note.famd')) ? family.entries.get('document.pdf') ?? null : null
      }
      if (family.kind !== 'markdown' || typeof family.logicalPath !== 'string') return null
      // The text of the note being converted, not whatever the logical path reads now.
      const markdown = text('note.md')
      return askRendererForPreview({ path: family.logicalPath, kind: 'markdown', contentHash: '', ...(markdown !== null ? { markdown } : {}) })
    },
    isBusy: async (legacyPath) => {
      const at = recentNoteWrites.get(legacyPath)
      return at !== undefined && Date.now() - at < NOTE_BUSY_MS
    },
    releaseSessions: async (root) => {
      if (!fanoteVaultInstance) return
      await fanoteVaultInstance.releaseAll(root)
    },
  }
}

/** Handwriting that has waited this long is packed for a sync even while someone writes on (`packSettled`). */
const LONG_WRITING_MS = 10_000
let lastTextSaveAt = 0

/**
 * Hooks of the sync host (`createSyncHost` in sync.cjs) for archives: settled edits are packed before a scan, and an
 * archive the sync wrote or removed reloads (clean) or waits to merge (dirty) in its open working copy at once,
 * before the watcher notices.
 */
function fanoteSyncHooks() {
  const changed = async (relativePath) => {
    if (!fanoteVaultInstance || !currentVaultPath || typeof relativePath !== 'string') return
    await fanoteVaultInstance.archiveChanged(currentVaultPath, await fanoteArchiveAbsolute(currentVaultPath, relativePath, { allowMissing: true }))
  }
  return {
    beforeScan: async (root) => {
      const typing = Date.now() - lastTextSaveAt < LONG_WRITING_MS
      if (fanoteVaultInstance) await fanoteVaultInstance.packSettled(root, 2_000, typing ? Infinity : LONG_WRITING_MS)
    },
    // A pull is about to replace this archive: whatever its working copy holds is packed first, so the write's
    // compare-and-swap refuses (the engine then merges the two edits instead of the pack ending in a conflict copy), and
    // the copy is reloaded before an editor save can land in it (FanoteSessions.replaceArchive).
    aroundArchiveWrite: async (root, relativePath, write) => {
      const archive = fanoteVaultInstance && root === currentVaultPath ? await fanoteArchiveAbsolute(root, relativePath, { allowMissing: true }).catch(() => null) : null
      return archive ? fanoteVaultInstance.replaceArchive(root, archive, write) : write()
    },
    afterWrite: changed,
    afterRemove: changed,
  }
}

/**
 * Housekeeping of `sync/` in the user-data folder (sync-state-gc.cjs): merge-base slots nobody tracks any more and the
 * state of vaults that are gone pile up (384 files, 182 MB seen). Runs once a day in a worker thread, so the parsing of
 * multi-MB states never blocks this process, and never while sync could be writing a slot it needs (slots must be a day
 * old, see the module).
 */
const SYNC_GC_DELAY_MS = 90_000
const SYNC_GC_INTERVAL_MS = 24 * 60 * 60 * 1000
const SYNC_STALE_VAULT_MS = 180 * 24 * 60 * 60 * 1000
let syncGcRunning = false
function runSyncStateCompaction() {
  if (syncGcRunning) return
  syncGcRunning = true
  const known = [currentVaultPath, lastKnownVaultPath].filter((item) => typeof item === 'string' && item)
  const configuredVaultIds = known.length
    ? known.map((item) => crypto.createHash('sha256').update(path.resolve(item)).digest('hex').slice(0, 32))
    : null
  try {
    const worker = spawnCompaction({ directory: path.join(app.getPath('userData'), 'sync'), configuredVaultIds, limits: { staleVaultMs: SYNC_STALE_VAULT_MS } })
    const done = () => { syncGcRunning = false }
    worker.once('message', (message) => {
      if (message?.ok && (message.report.removedSlots || message.report.removedVaultStates || message.report.removedTemp)) console.info('FaNotes: Sync-Zustand aufgeräumt:', JSON.stringify(message.report))
      else if (!message?.ok) console.warn('FaNotes: Sync-Zustand konnte nicht aufgeräumt werden:', message?.message)
    })
    worker.once('error', (error) => { console.warn('FaNotes: Sync-Zustand konnte nicht aufgeräumt werden:', error?.message ?? error); done() })
    worker.once('exit', done)
  } catch (error) {
    syncGcRunning = false
    console.warn('FaNotes: Sync-Zustand konnte nicht aufgeräumt werden:', error?.message ?? error)
  }
}
// Never while a note is being edited: starting the worker (a new thread and a new JS context) is a stall of its own.
const userIsEditing = () => Date.now() - lastNoteWriteAt < 60_000 || Boolean(fanoteVaultInstance?.isEditing(60_000))
function scheduleSyncStateCompaction(delay = SYNC_GC_DELAY_MS) {
  const timer = setTimeout(() => {
    if (userIsEditing()) { scheduleSyncStateCompaction(60_000); return }
    runSyncStateCompaction()
    const repeat = setTimeout(() => scheduleSyncStateCompaction(0), SYNC_GC_INTERVAL_MS)
    repeat.unref?.()
  }, delay)
  timer.unref?.()
}

/** Packs the open working copy of an archive, if any (file association: before "Inhalt anzeigen" extracts it). */
async function fanoteFlushArchive(archiveAbsolutePath) {
  if (!fanoteVaultInstance || !currentVaultPath || typeof archiveAbsolutePath !== 'string') return
  await fanoteVaultInstance.flush(currentVaultPath, path.resolve(archiveAbsolutePath), 'show-contents')
}

const nameTakenError = (name) => Object.assign(new Error(`EEXIST: ${name}`), { code: 'EEXIST' })

/**
 * A new note as `<stem>.fanote` beside what is there, returned under its logical path. `stems` in the order they are taken
 * (`Name`, `Name (Word)`, ...); the last one gets a number, or with `exact` an EEXIST. `at`: when the note was made and
 * changed, of an imported one.
 */
async function createFanoteArchive(root, parentTarget, occupiedRoots, normalizedParent, { stems, kind, entriesFor, legacyExtension, at = {}, exact = false }) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const occupied = await siblingNames(occupiedRoots)
    const note = { folder: normalizedParent, kind, legacyExtension }
    const free = stems.find((stem) => freeFanoteName(stem, occupied, note) === `${stem}${fanoteLayout.FANOTE_EXTENSION}`)
    if (exact && !free) throw nameTakenError(stems[stems.length - 1])
    const archiveName = free ? `${free}${fanoteLayout.FANOTE_EXTENSION}` : freeFanoteName(stems[stems.length - 1], occupied, note)
    const absolutePath = path.join(parentTarget, archiveName)
    if (exceedsWindowsPathBudget(absolutePath)) throw new Error('Der Pfad wird für Windows zu lang. Wähle einen kürzeren Namen oder Ordner.')
    const title = originalName(archiveName).slice(0, -fanoteLayout.FANOTE_EXTENSION.length)
    const now = new Date().toISOString()
    const entries = new Map([...entriesFor(title), [fanoteLayout.ENTRY.preview, fanoteStore.placeholderPreviewPdf()]])
    const { bytes } = await fanoteZipPool.writeFanote(fanoteStore.core, {
      kind,
      title,
      created: at.created ?? now,
      modified: at.modified ?? now,
      generator: fanoteStore.generatorFor(app.getVersion()),
      entries,
      preview: { source: fanoteStore.PLACEHOLDER_PREVIEW_SOURCE },
      ...(legacyExtension ? { legacyExtension } : {}),
    })
    try {
      await fanoteVaultInstance?.startAnew(root, absolutePath)
      await fanoteStore.writeFanoteFile(absolutePath, bytes, { exclusive: true, expectedEntries: entries })
    } catch (error) {
      if (error?.code === 'EEXIST') continue
      throw error
    }
    const info = await fsp.lstat(absolutePath)
    const archiveEntry = folderLocations.assignLogical(entryFromStat(root, absolutePath, info), normalizedParent, archiveName)
    const logical = fanoteLayout.logicalPathFor(archiveEntry.relativePath, kind, legacyExtension)
    const entry = { ...archiveEntry, name: path.posix.basename(logical), relativePath: logical, extension: path.posix.extname(logical).slice(1).toLowerCase(), archivePath: archiveEntry.relativePath }
    return { relativePath: logical, entry, absolutePath }
  }
  throw new Error('Es konnte kein eindeutiger Name erzeugt werden.')
}

/** A new text note (kind markdown). `famd`: the text of its handwriting, when it comes with some. */
async function createFanoteTextNote(root, parentTarget, occupiedRoots, normalizedParent, desiredName, initialText = null, { famd = null, at, exact } = {}) {
  const extension = path.extname(desiredName)
  const text = (value) => new TextEncoder().encode(value)
  return createFanoteArchive(root, parentTarget, occupiedRoots, normalizedParent, {
    stems: [desiredName.slice(0, -extension.length)],
    kind: 'markdown',
    legacyExtension: extension.toLocaleLowerCase('en-US') === '.md' ? undefined : extension,
    entriesFor: (title) => [
      [fanoteLayout.ENTRY.noteMd, text(typeof initialText === 'string' ? initialText : `# ${title}\n\n`)],
      ...(famd ? [[fanoteLayout.ENTRY.noteFamd, text(famd)]] : []),
    ],
    at,
    exact,
  })
}

/** A new PDF note (kind pdf). The handwriting sidecar is created by the first save, as for every archive note. */
async function createFanotePdfNote(root, parentTarget, occupiedRoots, normalizedParent, desiredStem, source) {
  return createFanoteArchive(root, parentTarget, occupiedRoots, normalizedParent, {
    stems: Array.isArray(desiredStem) ? desiredStem : [desiredStem],
    kind: 'pdf',
    entriesFor: () => [[fanoteLayout.ENTRY.documentPdf, new Uint8Array(source)]],
  })
}

/**
 * A kept version (note-versions.cjs) as a new note with everything it held, beside the note. Where new notes are no archives
 * yet, a text note becomes loose files, and what only an archive holds goes into the vault folder.
 */
async function createNoteFromVersion({ kind, legacyExtension, entries, stem }, when) {
  const root = await assertCurrentVaultRoot()
  const former = path.posix.dirname(stem)
  let parent = former === '.' ? '' : former
  if (parent && !await resolveVaultPath(parent, { expected: 'directory', asContent: true }).then(() => true, () => false)) parent = ''
  const loose = !(fanoteFormatEnabled() && await newNoteAsArchiveFor(root, parent)) && [...entries.keys()].every((name) => name === fanoteLayout.ENTRY.noteMd || name === fanoteLayout.ENTRY.noteFamd)
  if (!loose && parent && !await newNoteAsArchiveFor(root, parent)) parent = ''
  const { target: parentTarget } = await resolveVaultPath(parent, { allowRoot: true, expected: 'directory', asContent: true })
  const contentRoots = folderLocations.contentRoots(folderLocationMap(root), root, parent)
  const occupiedRoots = contentRoots.mapped ? contentRoots.roots : parentTarget
  const at = new Date(when)
  const two = (value) => String(value).padStart(2, '0')
  const stamp = Number.isFinite(at.getTime()) ? ` ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}-${two(at.getMinutes())}` : ''
  const desired = `${path.posix.basename(stem) || localizeText('Unbenannte Notiz', currentUiLanguage())} (Version${stamp})`
  if (loose) {
    const extension = kind === 'famd' ? '.famd' : legacyExtension ?? '.md'
    const name = await availableName(occupiedRoots, `${desired}${extension}`, null, { sharedStem: true })
    const absolutePath = path.join(parentTarget, name)
    if (exceedsWindowsPathBudget(absolutePath)) throw new Error('Der Pfad wird für Windows zu lang. Wähle einen kürzeren Namen oder Ordner.')
    // The handwriting first: a note that is there is complete.
    if (kind !== 'famd' && entries.has(fanoteLayout.ENTRY.noteFamd)) await fsp.writeFile(path.join(parentTarget, companionNotePath(name, '.famd')), entries.get(fanoteLayout.ENTRY.noteFamd), { flag: 'wx', mode: 0o600 })
    await fsp.writeFile(absolutePath, entries.get(kind === 'famd' ? fanoteLayout.ENTRY.noteFamd : fanoteLayout.ENTRY.noteMd), { flag: 'wx', mode: 0o600 })
    discardTreeCache(root)
    return { relativePath: logicalIdentity(root, absolutePath) }
  }
  const created = await createFanoteArchive(root, parentTarget, occupiedRoots, parent, { stems: [desired], kind, legacyExtension, entriesFor: () => entries })
  discardTreeCache(root)
  return { relativePath: created.relativePath }
}

const noteVersions = require('./note-versions.cjs').createNoteVersions({
  root: () => assertCurrentVaultRoot(),
  archives: async (root) => (await fanoteConverter.listArchives(root)).paths,
  absolute: (root, relative) => fanoteArchiveAbsolute(root, relative, { allowMissing: true }),
  isLoose: (relative) => resolveVaultPathPhysical(relative, { expected: 'file' }).then(() => true, (error) => { if (error?.code === 'ENOENT') return false; throw error }),
  textNoteAt,
  mount: async (relative) => {
    const mounted = await fanoteVault().resolve(relative, resolveFanoteArchiveFile)
    return mounted && { ...mounted, entriesDir: path.dirname(mounted.target) }
  },
})

const storageUse = require('./storage-use.cjs').createStorageUse({
  root: () => assertCurrentVaultRoot(),
  userData: () => app.getPath('userData'),
  workRoot: (root) => fanoteVault().workRoot(root),
  archives: async (root) => Promise.all((await fanoteConverter.listArchives(root)).paths.map((relative) => fanoteArchiveAbsolute(root, relative, { allowMissing: true }))),
  versions: noteVersions,
})

/** True when nothing exists at the path (a legacy file of that name would win over an archive). */
async function lstatMissing(target) {
  return fsp.lstat(target).then(() => false, (error) => error?.code === 'ENOENT')
}

/** Packs and closes every working copy at or below an absolute vault path before it is renamed, moved or trashed. */
async function releaseFanoteSessions(root, absolutePath) {
  await fanoteVault().release(root, absolutePath)
}

function assertMarkdownPath(relativePath) {
  if (typeof relativePath !== 'string') throw new Error('Ungültiger Markdown-Pfad.')
  const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
  if (!MARKDOWN_EXTENSIONS.has(extension)) throw new Error('Es können nur Notizen bearbeitet werden.')
}

function assertNotePath(relativePath) {
  if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
  const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
  if (!isNoteExtension(extension)) {
    throw new Error('Es können nur Notizen und PDF-Notizen bearbeitet werden.')
  }
}

function noteMarkdownSourcePath(relativePath) {
  return isPdfNoteExtension(path.extname(relativePath).toLocaleLowerCase('en-US'))
    ? companionNotePath(relativePath, '.famd')
    : relativePath
}

/** Placeholder id for `.famd`-embedded ink whose note has no ink marker yet. */
const FAMD_INK_ID = 'famd-ink'
const NOTE_INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u

/** Map a drawing id to the note that already embeds it, so search can open that note. */
function rememberDrawingOwner(owners, notePath, markdown, ink) {
  const markerId = noteInkMarkerId(markdown)
  if (markerId && !owners.has(markerId)) owners.set(markerId, notePath)
  if (!ink || typeof ink !== 'object' || typeof ink.id !== 'string') return
  try {
    const id = assertDrawingId(ink.id)
    if (!owners.has(id)) owners.set(id, notePath)
  } catch {
    // Only a library id can be opened from search.
  }
}

/** Drawing-library id the note's markdown points at, or null. */
function noteInkMarkerId(markdown) {
  const match = NOTE_INK_MARKER.exec(String(markdown || ''))
  return match ? match[1] : null
}

function noteByteLimit(relativePath) {
  return path.extname(relativePath).toLocaleLowerCase('en-US') === '.famd' ? MAX_FAMD_BYTES : MAX_TEXT_BYTES
}

async function readOptionalNoteFile(relativePath, maxBytes = MAX_FAMD_BYTES) {
  try {
    const { target } = await resolveVaultPath(relativePath, { allowMissing: true, expected: 'file' })
    return (await readRegularFileNoFollow(target, maxBytes)).toString('utf8')
  } catch (error) {
    // A missing companion is empty. Any other failure must not look like
    // "no file": the next text save would rewrite the companion without its ink.
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

/**
 * The handwriting in the archive of a typed note while a loose `X.famd` lies beside it (an older version on another device still
 * writes one, the sync brings it), or null. The importer puts that file into the archive. Until then the note stays on its own page:
 * as the note's page the loose file would hide the handwriting of the archive, and an open board would take every stroke it lacks
 * as erased. An archive without handwriting has nothing to hide, and without the importer the file is the note's as ever.
 */
async function inkOfArchiveBeside(notePath, famdRelative) {
  if (!/\.(?:md|markdown|pdf)$/iu.test(notePath) || !fanoteFormatEnabled()) return null
  const there = (relative) => resolveVaultPathPhysical(relative, { expected: 'file' }).then(() => true, (error) => { if (error?.code === 'ENOENT') return false; throw error })
  if (!await there(famdRelative) || await there(notePath)) return null
  const mounted = await resolveFanoteMount(famdRelative, { allowMissing: true, expected: 'file' })
  if (!mounted) return null
  // The importer decides whether a loose file goes into the archive of a PDF (11.3). Until then it is a page of its own.
  if (/\.pdf$/iu.test(notePath)) return mounted.fanote.kind === 'pdf' ? mounted.target : null
  if (mounted.fanote.kind !== 'markdown') return null
  const source = await readRegularFileNoFollow(mounted.target, MAX_FAMD_BYTES).then((bytes) => bytes.toString('utf8'), (error) => { if (error?.code === 'ENOENT') return ''; throw error })
  return source && inkHasMarks(parseFamd(source, { unpack: false }).payload?.ink) ? mounted.target : null
}

/**
 * The `.famd` of a note: `{ target, apart }`. With a loose `X.famd` that is not this typed note's handwriting (`apart`,
 * the importer lists it as unclear) it is the entry in the note's archive, and `target` is null for a loose note. The archive
 * of the name can be that of a PDF: its handwriting is never that of the typed note. `asked`: why.
 */
async function noteInkFile(notePath) {
  const famdRelative = await famdOwners.famdFor(notePath)
  const asked = await famdOwners.ask(notePath)
  // A PDF and a loose note of one name: the one the file is not certainly for has none (docs/FANOTE_FORMAT.md 11.6).
  if (asked && !asked.archive && asked.row.show !== 'famd') return { target: null, apart: true, asked }
  const foreign = asked ? asked.archive && asked.answer.note !== asked.file : await foreignInk.isForeign(notePath, knownPlain(notePath))
  if (!foreign) {
    const held = await inkOfArchiveBeside(notePath, famdRelative)
    if (held) return { target: held, apart: true }
    const found = await resolveVaultPath(famdRelative, { allowMissing: true, expected: 'file' })
    if (found.fanote?.kind !== 'pdf' || !/\.(?:md|markdown)$/iu.test(notePath)) return { target: found.target, apart: false }
    // A loose text gets a file of its own. One that is not here, because it was just imported under another name, gets none.
    const there = await resolveVaultPathPhysical(notePath, { expected: 'file' }).then(() => true, (error) => { if (error?.code === 'ENOENT') return false; throw error })
    return there ? { target: (await resolveVaultPathPhysical(famdRelative, { allowMissing: true, expected: 'file' })).target, apart: false } : { target: null, apart: true }
  }
  const mounted = await resolveFanoteMount(famdRelative, { allowMissing: true, expected: 'file' })
  return { target: mounted?.fanote.kind === 'markdown' ? mounted.target : null, apart: true }
}

/** The same, for whoever has something to write into it. */
async function writableNoteInkFile(notePath) {
  const file = await noteInkFile(notePath)
  if (file.asked) throw blockedInk(file.asked)
  if (!file.target) throw new Error('Neben dieser Notiz liegt eine Handschrift mit demselben Namen, die wahrscheinlich zu einem PDF gehört. Benenne die Notiz um, dann kann hier geschrieben werden.')
  return file
}

/** The same, for whoever shows, copies or exports it: while nobody can tell whose it is, "none" would be a false answer. */
async function noteInkToRead(notePath) {
  const file = await noteInkFile(notePath)
  if (file.asked?.answer.outcome === 'unreadable') throw new Error(`A file with the name of ${path.basename(notePath)} cannot be read now.`)
  return file
}

/**
 * The loose `.famd` of a loose note or PDF without a second file of its name, `{ target }`, null in it when there is none, and null
 * when somebody has to be asked. For the statistics of every note in the vault: a few looks at single files instead of the list
 * of the folder for each note. Another spelling of the name is not found this way: never for what is written or shown as ink.
 */
async function loneInkFile(notePath) {
  const extension = path.extname(notePath)
  const stem = notePath.slice(0, notePath.length - extension.length)
  if (!/^\.(?:md|markdown|pdf)$/u.test(extension) || isWindowsAlias(path.basename(notePath))) return null
  const there = (name) => looseFile(name).then((target) => target, (error) => { if (error?.code === 'ENOENT') return null; throw error })
  const [own, famd, ...others] = await Promise.all([notePath, `${stem}.famd`, ...['.md', '.markdown', '.pdf', '.fanote'].filter((other) => other !== extension).map((other) => `${stem}${other}`)].map(there))
  return own && !others.some(Boolean) ? { target: famd } : null
}

/** The text of a note's `.famd`, or null without one. */
async function readNoteInkFile(notePath) {
  try {
    const { target } = await noteInkToRead(notePath)
    return target ? (await readRegularFileNoFollow(target, MAX_FAMD_BYTES)).toString('utf8') : null
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

/**
 * One parse of a companion file, shared by every field read that overlaps it.
 * The key is path + mtime + size. A write bumps the generation and drops the
 * entry so the next open cannot reuse bytes from before that write.
 */
const famdCompanionCache = new Map()
const famdCompanionInflight = new Map()
const famdCompanionGeneration = new Map()

function invalidateFamdCompanion(famdRelativePath) {
  if (typeof famdRelativePath !== 'string' || !famdRelativePath) return
  famdCompanionGeneration.set(famdRelativePath, (famdCompanionGeneration.get(famdRelativePath) || 0) + 1)
  for (const key of [...famdCompanionCache.keys()]) {
    if (key.startsWith(`${famdRelativePath}\0`)) famdCompanionCache.delete(key)
  }
  famdCompanionInflight.delete(famdRelativePath)
  famdCompanionInflight.delete(`${famdRelativePath}\0archive`)
}

/** `.fanotes/stats/<device>.json`: the account statistics of one device (src/lib/accountStats.ts). */
const ACCOUNT_STATS_NAME = /^[0-9a-z]{6,40}\.json$/u
const ACCOUNT_STATS_MAX_BYTES = 2_000_000

/** relative .famd path -> { signature: mtime:size, pageStats } for the statistics page. */
const pageStatsByCompanion = new Map()
// Backup summaries (no content) per companion, keyed by `mtime:size`. The backup browser asks for every note.
const backupSummaryByCompanion = new Map()

async function loadFamdCompanion(notePath, file = null) {
  const famdRelative = companionNotePath(notePath, '.famd')
  const { target, apart } = file ?? await noteInkToRead(notePath)
  if (!target) return null
  // A loose file of the name and the archive's own entry are two files.
  const inflightKey = apart ? `${famdRelative}\0archive` : famdRelative
  const pending = famdCompanionInflight.get(inflightKey)
  if (pending) return pending
  const generation = famdCompanionGeneration.get(famdRelative) || 0
  const load = (async () => {
    let info
    try {
      info = await statRegularFileNoFollow(target, MAX_FAMD_BYTES)
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
    const cacheKey = `${inflightKey}\0${info.mtimeMs}\0${info.size}`
    const cached = famdCompanionCache.get(cacheKey)
    if (cached && (famdCompanionGeneration.get(famdRelative) || 0) === generation) return cached
    // A medium page and above is parsed on a worker. The window stays usable
    // while samples are turned into columns instead of one object per point.
    const parsed = info.size >= FAMD_ASYNC_CHARS
      ? await openFamdOffThread(target, MAX_FAMD_BYTES)
      : await (file ? readRegularFileNoFollow(target, MAX_FAMD_BYTES).then((bytes) => bytes.toString('utf8')) : readNoteInkFile(notePath)).then((source) => (source ? readFamdCompanion(source) : null))
    if (!parsed) return null
    if ((famdCompanionGeneration.get(famdRelative) || 0) !== generation) return parsed
    for (const key of [...famdCompanionCache.keys()]) {
      if (key.startsWith(`${famdRelative}\0`) && key !== cacheKey) famdCompanionCache.delete(key)
    }
    famdCompanionCache.set(cacheKey, parsed)
    while (famdCompanionCache.size > 8) {
      const oldest = famdCompanionCache.keys().next().value
      if (oldest === undefined) break
      famdCompanionCache.delete(oldest)
    }
    return parsed
  })()
  famdCompanionInflight.set(inflightKey, load)
  try {
    return await load
  } finally {
    if (famdCompanionInflight.get(inflightKey) === load) famdCompanionInflight.delete(inflightKey)
  }
}

function readCompanionInkDocument(loaded, famdRelative, markerHint) {
  const packedInk = loaded.packedInk?.columns ? loaded.packedInk : null
  let document
  let drawingJson
  if (packedInk) {
    // Stroke samples stay in the columns. The JSON only names each stroke,
    // so this string stays small even when the page has hundreds of thousands of points.
    drawingJson = JSON.stringify(loaded.ink)
    if (Buffer.byteLength(drawingJson, 'utf8') > MAX_DRAWING_JSON_BYTES) {
      throw new Error('Die Zeichnungsdaten sind ungültig oder zu groß.')
    }
    document = loaded.ink
  } else {
    const accepted = acceptDrawingDocument(loaded.ink)
    document = accepted.value
    drawingJson = accepted.drawingJson
  }
  const parsed = { markdown: loaded.markdown, payload: loaded }
  const markerId = arguments.length >= 3 ? markerHint : noteInkMarkerId(parsed.markdown)
  let metadata
  try {
    const id = markerId ?? (typeof document.id === 'string' ? assertDrawingId(document.id) : FAMD_INK_ID)
    metadata = drawingLibraryMetadata(document, id, loaded.updatedAt)
  } catch {
    return {
      id: markerId ?? (typeof document.id === 'string' ? document.id : FAMD_INK_ID),
      title: typeof document.title === 'string' ? document.title : 'Handschrift',
      updatedAt: loaded.updatedAt,
      imageRelativePath: '',
      dataRelativePath: famdRelative,
      drawingJson,
      ...(packedInk ? { packedInk } : {}),
    }
  }
  return {
    ...metadata,
    drawingJson,
    ...(packedInk ? { packedInk } : {}),
    dataRelativePath: famdRelative,
  }
}

/** The board shows a page with this error read-only (src/App.tsx readNoteInk): nothing is written over what nobody could read. */
const RECORD_UNREADABLE = 'Die gespeicherte Handschrift der Notiz ist beschädigt oder kann nicht sicher gelesen werden.'

/** A drawing record at `file`, read without creating anything. Null when it is not there; rejects when it cannot be read safely. */
async function readRecordFile(file) {
  const missing = (error) => { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null; throw error }
  if (!await fsp.lstat(file).catch(missing)) return null
  const info = await statRegularFileNoFollow(file, MAX_DRAWING_JSON_BYTES)
  return { file, drawingJson: (await readRegularFileNoFollow(file, MAX_DRAWING_JSON_BYTES)).toString('utf8'), modifiedAt: info.mtime.toISOString() }
}

/** The records of the ink id `id` that belong to a note: the vault's `.fanotes/assets/<id>.json`, and the copy its archive took along. */
async function readNoteRecords(notePath, id) {
  const root = await assertCurrentVaultRoot()
  const directory = path.join(root, INTERNAL_VAULT_DIRECTORY, 'assets')
  const records = []
  const inVault = path.join(directory, `${id}.json`)
  if (await fsp.lstat(directory).then(() => true, (error) => { if (error?.code === 'ENOENT') return false; throw error })) {
    for (const cursor of [path.join(root, INTERNAL_VAULT_DIRECTORY), directory]) {
      const info = await fsp.lstat(cursor)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('unsafe')
    }
    if (!isInsideRoot(root, await fsp.realpath(directory))) throw new Error('unsafe')
    records.push(await readRecordFile(inVault))
  }
  const { target } = await noteInkToRead(notePath)
  if (target && fanoteVaultInstance?.isWorkPath(target)) records.push(await readRecordFile(path.join(path.dirname(target), fanoteLayout.ENTRY.assets, `${id}.json`)))
  return records.filter(Boolean)
}

/**
 * The handwriting of a note that is only in a drawing record, as the board opens it. `ink`: what the note's own file holds,
 * null without a page. That is the state of notes from before the `.famd`, of a file that was passed on without the vault
 * around it, and of an empty save by a board that never loaded its page. Null when the note's own file decides, or nothing
 * else is there. A record that cannot be read rejects, so nobody starts an empty page over the strokes in it.
 * Nothing is written here; the next save puts the strokes into the note's own file.
 */
async function recordInkOfNote(notePath, ink, markerId) {
  if (!markerId) return null
  try {
    const id = assertDrawingId(markerId)
    const records = await readNoteRecords(notePath, id)
    const found = pageOnlyInRecords(ink, records.map((record) => record.drawingJson))
    if (!found) return null
    const opened = openedRecord(found.document, id, records[found.index])
    if (!opened) throw new Error('metadata')
    const left = found.left === null ? null : records[found.left]
    // The next save writes the vault's record. One with strokes the shown page does not have goes into the history first.
    if (left && !fanoteVaultInstance.isWorkPath(left.file)) recordsToKeep.set(left.file, left.drawingJson)
    return opened
  } catch (error) {
    console.warn('FaNotes: the drawing record of a note could not be read:', error?.message ?? error)
    throw new Error(RECORD_UNREADABLE)
  }
}

/** Vault records with strokes of their own beside the page a note was opened with: file -> text. */
const recordsToKeep = new Map()

/** Puts such a record into the note's history before a save replaces it. False: that was not possible, the record has to stay. */
async function keepOtherRecord(file, notePath) {
  const text = recordsToKeep.get(file)
  if (text === undefined) return true
  if (typeof notePath !== 'string' || !notePath.trim()) return false
  try {
    if ((await readRecordFile(file))?.drawingJson === text) {
      const normalized = normalizeRelativePath(notePath).split(path.sep).join('/')
      const markdownPath = noteMarkdownSourcePath(normalized)
      const markdown = stripFamdPayload((await readOptionalNoteFile(markdownPath, noteByteLimit(markdownPath))) ?? '')
      const page = serializeFamd(markdown, { ...emptyFamdPayload(), ink: JSON.parse(text) })
      const history = require('./note-history.cjs')
      if (Buffer.byteLength(page, 'utf8') > history.MAX_SNAPSHOT_BYTES) return false
      const own = path.extname(markdownPath).toLocaleLowerCase('en-US') === '.famd'
      await history.recordNoteHistorySnapshot(currentVaultPath, markdownPath, own ? page : markdown, { force: true, ...await textNoteAt(currentVaultPath, markdownPath), ...(own ? {} : { companion: page }) })
    }
    recordsToKeep.delete(file)
    return true
  } catch (error) {
    console.warn('FaNotes: the other handwriting of a note could not be put into its history:', error?.message ?? error)
    return false
  }
}

/** A drawing record in the open shape of a companion's ink. Null when it has no valid title or time. */
function openedRecord(document, id, record) {
  let metadata
  try {
    metadata = drawingLibraryMetadata(document, id, record.modifiedAt)
  } catch {
    return null
  }
  // The same open shape as a companion: a heavy page keeps its samples in columns.
  const packed = packDrawingInk(document)
  return {
    ...metadata,
    drawingJson: packed ? JSON.stringify(packed.slim) : record.drawingJson,
    ...(packed ? { packedInk: packed.packedInk } : {}),
  }
}

/**
 * Rewrite the `.famd` companion with new markdown and/or ink.
 *
 * Text and ink saves both read-modify-write the same file. The write is
 * serialised on the companion's path so a slower writer can never revive the
 * other's stale half (old ink under new text, or old text under new ink). A
 * caller that already holds that queue slot passes it as `heldQueueTarget`.
 */
async function snapshotNoteHistory(relativePath, { force = false, strict = false } = {}) {
  if (!currentVaultPath || typeof relativePath !== 'string' || !relativePath) return
  const { recordNoteHistorySnapshot } = require('./note-history.cjs')
  const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
  try {
    if (extension === '.famd') {
      const previous = await readOptionalNoteFile(relativePath)
      if (typeof previous !== 'string') return
      await recordNoteHistorySnapshot(currentVaultPath, relativePath, previous, { force, ...await textNoteAt(currentVaultPath, relativePath) })
      return
    }
    const previous = await readOptionalNoteFile(relativePath)
    const companion = await readNoteInkFile(relativePath)
    if (typeof previous !== 'string' && typeof companion !== 'string') return
    await recordNoteHistorySnapshot(
      currentVaultPath,
      relativePath,
      typeof previous === 'string' ? previous : '',
      { companion, force, ...await textNoteAt(currentVaultPath, relativePath) },
    )
  } catch (error) {
    if (strict) throw error
    if (error?.code !== 'ENOENT') {
      console.warn('FaNotes: Verlauf konnte nicht gesichert werden:', error?.message ?? error)
    }
  }
}

const keepBeforeSync = createKeepBeforeSync({ read: (relativePath) => readOptionalNoteFile(relativePath), snapshot: snapshotNoteHistory, dropsBlockOffThread })

/**
 * A first `.famd` save for a PDF that only carries page statistics is kept in the local statistics store, keyed by
 * the PDF like the read paths expect. Returns the save result (the PDF's own time, so the tree order stays) or null
 * when the `.famd` has to be written.
 */
async function keepPdfViewStatsLocal(famdRelativePath, content) {
  if (typeof content !== 'string' || !currentVaultPath) return null
  if (stripFamdPayload(content).trim()) return null
  const payload = parseFamd(content).payload
  if (!payloadIsStatsOnly(payload, '') || payload?.officeSource || payload?.pdfFrame) return null
  const pdfRelative = companionNotePath(famdRelativePath, '.pdf')
  let pdfInfo
  try {
    const { target } = await resolveVaultPath(pdfRelative, { expected: 'file' })
    pdfInfo = await fsp.stat(target)
  } catch {
    return null
  }
  if (payload?.pageStats) localPageStats().set(currentVaultPath, pdfRelative, payload.pageStats)
  return { modifiedAt: pdfInfo.mtime.toISOString() }
}

let localPageStatsStore = null
/** Manual backups of notes whose `X.famd` is not certainly their own: on this device (note-backups-local.cjs). */
let localNoteBackupsStore = null
const localNoteBackups = () => {
  localNoteBackupsStore ??= require('./note-backups-local.cjs').createLocalNoteBackups({ directory: path.join(app.getPath('userData'), 'note-backups'), atomicWrite })
  return localNoteBackupsStore
}
/** All manual backups of a note: those in its own `.famd` and those kept on this device. */
const backupsWith = async (notePath, stored) => {
  const local = currentVaultPath ? await localNoteBackups().read(currentVaultPath, notePath) : []
  const known = new Set((stored ?? []).map((item) => item.id))
  return local.length ? [...(stored ?? []), ...local.filter((item) => !known.has(item.id))].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)) : stored ?? []
}

function localPageStats() {
  if (!localPageStatsStore) {
    localPageStatsStore = createLocalPageStats({
      directory: path.join(app.getPath('userData'), 'page-stats'),
      atomicWrite,
    })
  }
  return localPageStatsStore
}

/** The statistics of a note whose name has a `.famd` that may be a PDF's: on this device only. */
function keepStatsBeside(markdownRelativePath, content) {
  const payload = typeof content === 'string' ? incomingPayload(content) : null
  if (payload?.pageStats && currentVaultPath) localPageStats().set(currentVaultPath, markdownRelativePath.split(path.sep).join('/'), payload.pageStats)
}

/**
 * A text save of a plain note has no reason to create a `.famd` that would be
 * synced and shared: the page statistics go to the local store instead.
 * Returns true when the sidecar write was skipped. An existing sidecar keeps
 * being updated, so notes with ink, worksheets or text boxes behave as before.
 */
async function keepStatsLocal(markdownRelativePath, famdRelativePath, target, content, unedited = false) {
  if (typeof content !== 'string' || !currentVaultPath) return false
  const payload = incomingPayload(content)
  // A visit does not make a companion for a note with worksheets that has none either.
  if (!payloadIsStatsOnly(unedited && payload ? { ...payload, worksheets: [] } : payload, payload && !unedited ? stripFamdPayload(content) : '')) return false
  const exists = target !== null && await fsp.lstat(target).then(() => true).catch((error) => {
    if (error?.code === 'ENOENT') return false
    throw error
  })
  if (exists) return false
  invalidateFamdCompanion(famdRelativePath)
  const notePath = markdownRelativePath.split(path.sep).join('/')
  if (payload?.pageStats) localPageStats().set(currentVaultPath, notePath, payload.pageStats)
  return true
}

/**
 * `options.inkJson` is the text of `ink`: a large drawing is composed from it in the famd worker. `options.unedited`: text and
 * ink are what the file holds, only the page statistics are new. Nothing else is added to the note then.
 * `options.held`: the caller holds the `.famd` (`holdingNote`) already. The sync writes it under that lock.
 */
async function writeFamdCompanion(markdownRelativePath, markdown, ink = undefined, options = {}) {
  const extension = path.extname(markdownRelativePath).toLocaleLowerCase('en-US')
  if (!isNoteExtension(extension)) return
  const famdRelativePath = companionNotePath(markdownRelativePath, '.famd')
  if (!options.held) return holdingNotes(extension === '.famd' ? writtenWith(markdownRelativePath) : [famdRelativePath], () => writeFamdCompanion(markdownRelativePath, markdown, ink, { ...options, held: true }))
  const asked = ink === undefined ? await inkSideOf(markdownRelativePath, options.was) : await beforeInkChange(markdownRelativePath, options.was)
  // Text and statistics alone leave a file alone that is not certainly this note's.
  if (ink === undefined && asked?.row.writeText === 'md') return keepStatsBeside(markdownRelativePath, markdown)
  const { target } = await noteInkFile(markdownRelativePath)
  const inkJson = ink !== undefined && typeof options.inkJson === 'string' ? options.inkJson : undefined
  if (ink === undefined && (extension === '.md' || extension === '.markdown') && await keepStatsLocal(markdownRelativePath, famdRelativePath, target, markdown, options.unedited === true)) return
  if (!target) await writableNoteInkFile(markdownRelativePath)
  const write = async () => {
    const saved = await writeFamdCompanionNow(markdownRelativePath, famdRelativePath, target, markdown, ink, inkJson, { statisticsOnly: options.statisticsOnly === true, unedited: options.unedited === true, versions: options.versions, inkBase: options.inkBase, late: options.late, board: options.board, grownMarks: options.grownMarks, alike: options.alike })
    if (ink !== undefined) await inkChanged(asked)
    return saved
  }
  if (options.heldQueueTarget === target) return write()
  return queueFileWrite(target, write)
}

/**
 * Read-modify-write one `.famd` on the same queue as text and ink saves.
 * The read happens inside the queue, so a paper-style, link, or backup update
 * cannot revive a stale companion over a save that already landed.
 */
async function mutateFamdCompanion(notePath, mutate) {
  return holdingNote(companionNotePath(notePath, '.famd'), () => mutateFamdCompanionNow(notePath, mutate))
}

/**
 * Runs a save under the lock the conversion and the importer hold on a note (`withNoteLock`), by its vault path. Without it a
 * save could land between their last look at the files and the delete, beside the archive that is just written. The file is
 * looked up inside: it may be an entry of that archive by then.
 */
const holdingNote = (relativePath, save) => queueLogicalFileWrite(currentVaultPath, currentVaultGeneration, relativePath, save)

/** The same for several files at once (`lockOrder`: the notes first, their `.famd` last). */
const holdingNotes = (relativePaths, save) => queueLogicalFileWrites(currentVaultPath, currentVaultGeneration, relativePaths, save)

/** What a save of this file writes: a `.famd` opened by itself keeps the text file beside it alike (`keepProseAlike`). */
const writtenWith = (relativePath) => (path.extname(relativePath).toLocaleLowerCase('en-US') === '.famd' ? [...companionPaths(relativePath), relativePath] : [relativePath])

/**
 * The text files beside a `.famd` that is saved by itself, `[{ target, since, text }]`: only those that say what the `.famd` said
 * before this save. Another text was written there by another program or for a note of its own; it is nobody's copy, and
 * both stay. The caller holds the locks of all of them (`writtenWith`).
 */
async function proseAlike(famdPath) {
  const saysOf = (source) => toLf(stripFamdPayload(stripBom(source))).trimEnd()
  let said
  const alike = []
  for (const prose of companionPaths(famdPath)) {
    const target = await resolveVaultPath(prose, { allowMissing: true, expected: 'file' }).then(({ target: file }) => file, (error) => {
      // An archive nobody can write into has no text to keep alike.
      if (error?.code === 'fanote-unreadable' || error?.code === 'fanote-read-only') return null
      throw error
    })
    const since = target === null ? null : await fsp.lstat(target).catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
    if (!since?.isFile() || await inkIsForeign(prose)) continue
    const text = (await readRegularFileNoFollow(target, noteByteLimit(prose))).toString('utf8')
    // Read only when there is a text file at all: a PDF's handwriting can be large.
    said ??= await readOptionalNoteFile(famdPath).then((before) => (before === null ? null : saysOf(before)))
    if (saysOf(text) === said) alike.push({ target, since, text })
  }
  return alike
}

/** After the save of the `.famd`: its new text (`body`) goes into those files, unless another program wrote one meanwhile. */
async function keepProseAlike(alike, body, statisticsOnly) {
  const prose = body.endsWith('\n') ? body : `${body}\n`
  for (const { target, since, text } of alike) {
    const next = composeMarkdownSave(text, prose)
    if (next === text) continue
    await atomicWrite(target, next, { encoding: 'utf8', mode: 0o600, keepAttributes: true, statisticsOnly, unchangedSince: since }).catch((error) => {
      if (error?.code !== 'NOTE_STALE') throw error
      console.warn('FaNotes: the text file beside a handwriting file was changed by another program; it stays as it is.')
    })
  }
}

/** The `.famd` as it is before it is read for a rewrite (`rewriteAsRead`), or null when there is none yet. */
const famdFileState = async (target, withBytes = false) => {
  try {
    const info = await fsp.lstat(target)
    return withBytes ? { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, bytes: await readRegularFileNoFollow(target, MAX_FAMD_BYTES) } : info
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

/** The pages the window's boards were given: an ink save says which one its strokes come from (`inkBase`). */
const inkVersions = createInkVersions()

/**
 * A note's companion for the window, with the name of the version its ink comes from. Only a file that did not change meanwhile
 * gets a name; without one a save only sees what arrives while it runs.
 */
async function loadCompanionVersion(notePath) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { target } = await noteInkToRead(notePath)
    const before = target ? await famdFileState(target) : null
    const loaded = await loadFamdCompanion(notePath)
    if (!loaded?.ink || !before) return { loaded }
    if (!sameFileIdentity(before, await famdFileState(target))) continue
    // Read by itself, behind the page: the note opens without waiting for it.
    const named = (name) => { void openedNoteFacts(notePath).then((note) => inkVersions.describe(name, note), () => undefined); return { loaded, inkVersion: name } }
    const known = inkVersions.find(target, before)
    // Beside a PDF that was replaced the page gets a new name: strokes that still wait keep the one of the PDF they were drawn on.
    if (known && !await pdfFileChanged(notePath, known)) return named(known)
    const source = (await readRegularFileNoFollow(target, MAX_FAMD_BYTES)).toString('utf8')
    if (sameFileIdentity(before, await famdFileState(target))) return named(inkVersions.add(target, before, source, loaded.ink.createdAt))
  }
  return { loaded: await loadFamdCompanion(notePath) }
}

/** What is known of a note that was just opened. When it cannot be read it is asked again, and counts only if its file is still the one. */
async function openedNoteFacts(notePath) {
  const asked = Date.now()
  for (const wait of [0, 300, 1_000, 3_000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    try {
      const note = await noteFacts(notePath)
      return !wait || (note && (await fsp.lstat(note.file.target)).ctimeMs <= asked) ? note : null
    } catch (error) { if (wait === 3_000) throw error }
  }
}

/** What tells the note at this path from any other (ink-identity.cjs). Null: there is no such note. Throws when nobody can read it. */
async function noteFacts(notePath, onText = () => undefined) {
  try {
    const { target } = await resolveVaultPath(notePath, { expected: 'file' }).catch((error) => {
      // A page of handwriting that has no text file has the name: its own words are in it.
      const page = companionNotePath(notePath, '.famd')
      if (error?.code !== 'ENOENT' || page === notePath) throw error
      return resolveVaultPath(page, { expected: 'file' })
    })
    const file = fileFacts(target, await fsp.lstat(target))
    const made = fanoteVaultInstance?.sessionForWorkPath(target)?.session.manifest?.created ?? null
    const textOf = (bytes) => { const text = bytes.toString('utf8'); onText(text); return text }
    if (path.extname(target).toLocaleLowerCase('en-US') === '.famd') return { file, made, ...proseFacts(textOf(await readRegularFileNoFollow(target, MAX_FAMD_BYTES))) }
    if (!isPdfNoteExtension(path.extname(notePath).toLocaleLowerCase('en-US'))) return { file, made, ...proseFacts(textOf(await readRegularFileNoFollow(target, noteByteLimit(notePath)))) }
    const handle = await openWithRetry(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    try { return { file, made, ...await pdfFacts(handle, file.size) } } finally { await handle.close() }
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
}

/** The text files the sync replaces right now, as they were. */
const syncedTexts = new Map()
/** The sync brought a newer text of a note, or the same one with the mark of its first handwriting: it is the note it was, also a blank one. */
async function syncedTextWritten(notePath) {
  const before = syncedTexts.get(notePath)
  syncedTexts.delete(notePath)
  const now = before && await noteFacts(notePath).catch(() => null)
  if (now && (now.digest === before.digest || (editOf(before, now) && !(before.marker && now.marker && before.marker !== now.marker)))) inkVersions.noteWritten(before.file.target, before.file, now)
}

/** The note at this path as its files are. `facts`: what is known of its text already. */
async function inkNoteNow(notePath, facts = noteFacts(notePath)) {
  const [note, source] = [await facts, await readNoteInkFile(notePath)]
  const page = source ? parseFamd(source, { unpack: false }) : null
  const ink = page?.payload?.ink ?? null
  return { note, ink, made: ink?.createdAt, inkMark: page && inkMarkOf(page.markdown ?? ''), source }
}

/**
 * Whether a page that comes from the version `base` was made on the note that is at this path now: `same`, `other` or `unsure`.
 * `waits`: nothing speaks against it, but something is not read (yet).
 */
async function judgeInkNote(notePath, base, late) {
  if (!base) return { verdict: 'unsure', waits: true }
  const { source, ...now } = await inkNoteNow(notePath)
  const verdict = inkVersions.judge(base, now, {
    late,
    sharedSpot: () => { const from = inkVersions.fileOf(base) ?? inkVersions.get(base)?.source; return !from || strokesOnOneSpot(parseFamd(from).payload?.ink, parseFamd(source).payload?.ink) },
  })
  return { verdict, waits: !now.note || !inkVersions.noteOf(base) }
}

/**
 * The last look before strokes go into a file, inside its queue: only into the note they were made on. `late`: nobody sees them
 * there, their board is gone or they wait for another try. A window that says nothing about its page is not asked, nor is one that
 * has just looked and found no handwriting (an empty name). From a `board` that says: nobody could tell it the name of its note yet.
 */
async function assertInkNote(notePath, base, late, board) {
  if (typeof base !== 'string' || (!base && !late && !board)) return
  const { verdict, waits } = await judgeInkNote(notePath, base, late)
  if (verdict === 'other') throw anotherNoteError(path.basename(notePath))
  if (verdict === 'unsure') throw unsureNoteError(path.basename(notePath), waits ? 'NOTE_WAITS' : undefined)
}

/** Whether the PDF at this path is another file than the one the page `base` was drawn on: its size and time tell, nothing is read. */
async function pdfFileChanged(notePath, base) {
  const was = typeof base === 'string' ? inkVersions.noteOf(base) : null
  if (!was?.stamp || !isPdfNoteExtension(path.extname(notePath).toLocaleLowerCase('en-US'))) return false
  const info = await resolveVaultPath(notePath, { expected: 'file' }).then(({ target }) => fsp.lstat(target)).catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
  return Boolean(info) && !sameFileIdentity(was.file, info)
}

/**
 * A PDF can be replaced while its handwriting file stays the old one, also when that was touched or written anew: it says nothing
 * about the PDF then, not even by the moment its page was begun. So this is asked whatever `assertInkNote` says. Only when the file of the PDF is another one its two ends are read (`pdfFacts`), never
 * the whole of it. A new version of the same PDF (`editOf`) takes the strokes.
 */
async function assertSamePdf(notePath, base) {
  if (!await pdfFileChanged(notePath, base)) return
  const [was, now] = [inkVersions.noteOf(base), await noteFacts(notePath)]
  if (!now) return
  if (!sameNote(was, now) && !editOf(was, now)) throw anotherNoteError(path.basename(notePath))
  inkVersions.describe(base, now)
}

/** The same before a save has touched any file. Handwriting the file holds as this window wrote or read it needs no look. */
async function assertInkPage(notePath, { inkBase, late, pageKey }) {
  const { target } = await noteInkFile(notePath)
  const known = target && inkVersions.get(inkBase, target)
  if (known && !(known.identity && sameFileIdentity(known.identity, await famdFileState(target)))) await assertInkNote(notePath, inkBase, late, typeof pageKey === 'string')
  await assertSamePdf(notePath, inkBase)
}

/** File and content of a version that was kept -> its copy. */
const arrivedVersionsKept = new Map()

/** Keeps the version in the file as a note of its own, before an ink save that cannot be put together with it replaces it. */
async function keepArrivedVersion(target, source) {
  // A sync can bring the same file again and again: it is kept once, whatever became of the copy since.
  const name = `${target}\0${require('node:crypto').createHash('sha256').update(source).digest('hex')}`
  const before = arrivedVersionsKept.get(name)
  if (before) return before
  const copy = await writeArrivedVersion(target, source)
  arrivedVersionsKept.set(name, copy)
  if (arrivedVersionsKept.size > 500) arrivedVersionsKept.delete(arrivedVersionsKept.keys().next().value)
  return copy
}

async function writeArrivedVersion(target, source) {
  if (fanoteVaultInstance?.isWorkPath(target)) return fanoteVaultInstance.keepVersion(target, source)
  const { conflictCopyPath } = require('./fanote-sessions.cjs')
  const first = conflictCopyPath(target, require('node:os').hostname())
  for (let count = 1; count < 100; count += 1) {
    const copy = count === 1 ? first : `${first.slice(0, -').famd'.length)} ${count}).famd`
    try {
      await atomicWriteFile(copy, source, { encoding: 'utf8', mode: 0o600, exclusive: true })
      return copy
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  throw new Error('No free name for the other version of the handwriting.')
}

async function mutateFamdCompanionNow(notePath, mutate) {
  const markdownPath = noteMarkdownSourcePath(notePath)
  const famdRelative = companionNotePath(notePath, '.famd')
  const { target } = await writableNoteInkFile(notePath)
  return queueFileWrite(target, async () => {
    const asked = await beforeInkChange(notePath)
    invalidateFamdCompanion(famdRelative)
    await snapshotNoteHistory(markdownPath)
    return rewriteAsRead((withBytes) => famdFileState(target, withBytes), async (since) => {
      const markdown = (await readOptionalNoteFile(markdownPath, noteByteLimit(markdownPath))) ?? ''
      const existingSource = await readNoteInkFile(notePath)
      // Written back with the same encoding, so v2 ink can stay packed.
      const existing = existingSource ? parseFamd(existingSource, { unpack: false }) : { markdown: stripFamdPayload(markdown), payload: emptyFamdPayload() }
      // Damaged, or written by a later version: a box or mark on an empty payload would replace what is in there.
      if (existingSource && famdLooksStored(existingSource) && !existing.payload) throw new Error('Die Notiz konnte nicht gelesen werden und wurde nicht überschrieben.')
      const body = stripFamdPayload(markdown || existing.markdown)
      const basePayload = {
        ...(existing.payload || emptyFamdPayload()),
        updatedAt: new Date().toISOString(),
        worksheets: worksheetIdsFromMarkdown(body),
      }
      const next = mutate({ body, payload: basePayload }) || {}
      const nextBody = typeof next.body === 'string' ? next.body : body
      const nextPayload = {
        ...basePayload,
        ...(next.payload || {}),
        updatedAt: new Date().toISOString(),
        worksheets: worksheetIdsFromMarkdown(nextBody),
      }
      const sameInk = JSON.stringify(nextPayload.ink ?? null) === JSON.stringify(existing.payload?.ink ?? null)
      const sameText = nextBody === stripFamdPayload(existing.markdown || '')
      if (sameInk && sameText && existing.payload?.updatedAt) nextPayload.updatedAt = existing.payload.updatedAt
      const written = await atomicWrite(target, serializeFamd(nextBody, nextPayload, famdEncodingForSave(existingSource)), { encoding: 'utf8', mode: 0o600, keepAttributes: true, unchangedSince: since })
      if (sameInk) inkVersions.sameInk(target, since, written)
      await foreignInk.wrote(notePath)
      await famdOwners.saved(famdRelative)
      await inkChanged(asked)
      return next.result
    })
  })
}

/**
 * `markdown` null: the text in the `.famd` stays (it is the note's own text there). A function reads the text of the note again
 * at every attempt. Returns, for an ink save, `inkVersion` (the version the window's page is now) and whether `arrivedInk` of
 * another device was put into the file beside it.
 */
async function writeFamdCompanionNow(markdownRelativePath, famdRelativePath, target, markdown, ink, inkJson, { statisticsOnly = false, unedited = false, versions = null, inkBase = undefined, late = false, board = false, grownMarks = undefined, alike = null } = {}) {
  invalidateFamdCompanion(famdRelativePath)
  const paper = unedited ? null : currentSettings.paperStyle
  const extension = path.extname(markdownRelativePath).toLocaleLowerCase('en-US')
  // PDF notes and `.famd` files keep history on the `.famd`. A `.markdown`
  // note keeps it on that file; a `.md` path would miss the history panel
  // and, for PDF ink, would store the snapshot under a note that is not open.
  const historyPath = extension === '.md' || extension === '.markdown' ? markdownRelativePath : famdRelativePath
  // Opened by itself, a `.famd` keeps the text file beside it alike; not that of a note it does not belong to.
  const proseOfInk = alike ?? (extension === '.famd' ? await proseAlike(markdownRelativePath) : [])
  await snapshotNoteHistory(historyPath)
  const { body, saved } = ink === undefined ? await rewriteAsRead((withBytes) => famdFileState(target, withBytes), async (since) => {
    // `versions`: the note's text is in this very file and was checked in it. It is checked again in the text read here.
    let text = null
    // Rewriting a heavy companion (a statistics tick, a text save) used to unpack
    // every sample on the main thread and freeze the window. The worker reads
    // the file and returns the next text.
    try {
      const info = await statRegularFileNoFollow(target, MAX_FAMD_BYTES)
      // A large companion, or a large note text going into a small one (QA D-36).
      if (info.size >= FAMD_ASYNC_CHARS || (typeof markdown === 'string' && markdown.length >= FAMD_ASYNC_CHARS)) {
        text = await composeFamdOffThread(target, typeof markdown === 'string' ? markdown : '', paper, MAX_FAMD_BYTES, versions)
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (text == null) {
      text = composeFamdCompanion(assertHeldVersion(await readNoteInkFile(markdownRelativePath), versions, target), markdown, undefined, paper)
    }
    const save = async () => inkVersions.sameInk(target, since, await atomicWrite(target, text, { encoding: 'utf8', mode: 0o600, keepAttributes: true, statisticsOnly, unchangedSince: since }))
    await (statisticsOnly ? savingStatistics(famdRelativePath, target, save) : save())
    return { body: stripFamdPayload(text) }
  }) : await saveInk()

  /**
   * New ink. What the file holds is compared with the page the window started from; strokes that came from elsewhere stay
   * (ink-arrival.cjs), also when that page came from another file than this one. Only for a window that says nothing about its
   * page, the file as the first attempt read it stands for it.
   */
  async function saveInk() {
    let known = inkVersions.get(inkBase, target)
    let kept = null
    return rewriteAsRead((withBytes) => famdFileState(target, withBytes), async (since) => {
      const compare = known && !(known.identity && sameFileIdentity(known.identity, since))
      if (compare) await assertInkNote(markdownRelativePath, inkBase, late, board)
      await assertSamePdf(markdownRelativePath, inkBase)
      if (!known) known = { source: (await readNoteInkFile(markdownRelativePath)) ?? '', identity: null }
      const text = typeof markdown === 'function' ? await markdown() : markdown
      const base = compare ? known.source : undefined
      // A large drawing: the worker parses the new ink, packs it, and returns
      // the file. Packing 320k samples here took about 0.3 s after each pause.
      // A page that has to be compared goes there too when what is stored is large.
      const large = inkJson !== undefined || (compare && Math.max(since?.size ?? 0, base.length) >= FAMD_ASYNC_CHARS)
      const next = large
        ? await composeInkOffThread(target, text, paper, MAX_FAMD_BYTES, inkJson ?? JSON.stringify(ink), base, known.apart)
        : composeInkSave({ existing: await readNoteInkFile(markdownRelativePath), markdown: text, ink, paperStyle: paper, known: base, apart: known.apart })
      if (next.theirs !== undefined && next.theirs !== kept) {
        const copy = await keepArrivedVersion(target, next.theirs)
        kept = next.theirs
        console.warn('FaNotes: handwriting that arrived meanwhile could not be put together with the open page; kept beside it:', JSON.stringify({ copy, reason: next.reason }))
      }
      if (grownMarks) next.text = placeGrownMarks(next.text, grownMarks)
      const written = await atomicWrite(target, next.text, { encoding: 'utf8', mode: 0o600, keepAttributes: true, unchangedSince: since })
      // With strokes the window has not seen, the file is not the window's page: the next save compares again.
      const arrivedInk = next.seen !== undefined
      if (arrivedInk) console.warn('FaNotes: handwriting of another device was put together with the page being saved:', JSON.stringify({ added: next.added, removed: next.removed }))
      return { body: stripFamdPayload(next.text), saved: { inkVersion: inkVersions.saved(inkBase, target, arrivedInk ? null : written, next.seen ?? next.text, ink.createdAt), ...(arrivedInk ? { arrivedInk } : {}) } }
    })
  }
  await foreignInk.wrote(markdownRelativePath)
  await famdOwners.saved(famdRelativePath)
  await keepProseAlike(proseOfInk, body, statisticsOnly)
  return saved
}

async function readRegularFileNoFollow(target, maxBytes, tooLargeMessage = 'Die Datei ist zu groß.') {
  const handle = await openWithRetry(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('Die Datei ist keine reguläre Datei.')
    if (info.size > maxBytes) throw new Error(tooLargeMessage)
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function upgradeWelcomeNoteIfUntouched(vaultPath, vaultGeneration) {
  if (
    !vaultPath
    || currentVaultPath !== vaultPath
    || currentVaultGeneration !== vaultGeneration
    || welcomeNoteUpgradeGeneration === vaultGeneration
  ) return
  welcomeNoteUpgradeGeneration = vaultGeneration
  try {
    for (const welcome of [
      {
        name: 'Willkommen.md',
        repair: (content) => content === LEGACY_WELCOME_NOTE
          ? WELCOME_NOTE
          : content.replace('Mit `Strg+Z` holst du eine versehentliche Löschung sofort zurück.', 'Mit **Strg+Z** holst du eine versehentliche Löschung sofort zurück.'),
      },
      {
        name: 'Welcome.md',
        repair: (content) => content.replace('Press `Ctrl+Z` to restore something you erased by accident.', 'Press **Ctrl+Z** to restore something you erased by accident.'),
      },
    ]) {
      try {
        const resolved = await resolveVaultPath(welcome.name, { expected: 'file' })
        if (
          resolved.root !== vaultPath
          || currentVaultPath !== vaultPath
          || currentVaultGeneration !== vaultGeneration
        ) return
        await queueFileWrite(resolved.target, async () => {
          const existing = (await readRegularFileNoFollow(resolved.target, MAX_TEXT_BYTES)).toString('utf8')
          const repaired = welcome.repair(existing)
          if (repaired === existing) return
          await atomicWrite(resolved.target, repaired, { encoding: 'utf8', mode: 0o600 })
        })
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('Die unveränderte Willkommensnotiz konnte nicht aktualisiert werden:', error?.message ?? error)
    }
  }
}

function assertVaultWriteContext(vaultPath, vaultGeneration) {
  if (currentVaultPath !== vaultPath || currentVaultGeneration !== vaultGeneration) {
    throw new Error('Der Vault wurde während des Speicherns gewechselt. Die veraltete Änderung wurde verworfen.')
  }
}

function splitName(name) {
  const extension = path.extname(name)
  return { stem: extension ? name.slice(0, -extension.length) : name, extension }
}

/** The names in a folder, in lower case: as on this disk, and as the other devices know them (`own`: see `withOriginalNames`). */
async function siblingNames(parentTarget, excluding = null, own = null) {
  const directories = Array.isArray(parentTarget) ? parentTarget : [parentTarget]
  let names
  if (directories.length === 1) {
    const entries = await fsp.readdir(directories[0])
    names = new Set(
      entries
        .filter((entry) => entry !== excluding)
        .map((entry) => entry.normalize('NFC').toLocaleLowerCase('de-DE')),
    )
  } else {
    names = folderLocations.occupiedNames(directories, excluding)
  }
  // A note stored in `X.fanote` owns its logical names (`X.md`, `X.pdf`, ...): a new legacy file must not take them.
  for (const name of [...names]) {
    if (!name.endsWith(fanoteLayout.FANOTE_EXTENSION) || name === fanoteLayout.FANOTE_EXTENSION) continue
    const stem = name.slice(0, -fanoteLayout.FANOTE_EXTENSION.length)
    for (const extension of ['.md', '.markdown', '.famd', '.pdf', '.story']) names.add(`${stem}${extension}`)
  }
  if (excluding && excluding.toLowerCase().endsWith(fanoteLayout.FANOTE_EXTENSION)) {
    const stem = excluding.slice(0, -fanoteLayout.FANOTE_EXTENSION.length).normalize('NFC').toLocaleLowerCase('de-DE')
    for (const extension of ['.md', '.markdown', '.famd', '.pdf', '.story']) names.delete(`${stem}${extension}`)
  }
  return withOriginalNames(names, own)
}

async function availableName(parentTarget, desiredName, excluding = null, options = null) {
  const occupied = await siblingNames(parentTarget, excluding, options?.ownCompanionNames ?? null)
  const currentName = options?.currentName ?? ''
  return firstFreeName(desiredName, occupied, (candidate) => (
    (Boolean(currentName) && entryNameBlocked(currentName, candidate, occupied, options?.ownCompanionNames ?? null))
    || (options?.sharedStem === true && stemGroupTaken(candidate, occupied))
  ))
}

function toRelativePosix(root, absolutePath) {
  return path.relative(root, absolutePath).split(path.sep).join('/')
}

function logicalIdentity(root, absolutePath) {
  const located = folderLocations.identityPath(root, absolutePath, folderLocationMap(root))
  return located === null || located === undefined ? toRelativePosix(root, absolutePath) : located
}

function physicalAllowed(root, absolutePath) {
  return folderLocations.allowsPhysical(root, absolutePath, folderLocationMap(root))
}

/**
 * Whether `X.famd` goes along with the rename, move or trash of a loose note or PDF. Where nobody can say whose it is, the
 * conflict copy is kept first; while a file of the name cannot be read, the operation is refused.
 */
async function companionsGoWith(operation, relativePath) {
  if (!isNoteExtension(path.extname(relativePath).toLocaleLowerCase('en-US'))) return true
  const plan = await famdOwners.before(operation, relativePath)
  return plan ? plan.follow : !await foreignInk.isForeign(relativePath)
}

/** `companionPaths` with the name the handwriting has on this disk (`famdFor`). Asked while the note itself may be gone already. */
const companionsHere = async (relativePath) => (path.extname(relativePath).toLocaleLowerCase('en-US') === '.famd' || !companionPaths(relativePath).length
  ? companionPaths(relativePath)
  : [await famdOwners.famdFor(relativePath)])

/**
 * Move every prose or `.famd` sibling that belongs to this note. Missing siblings are skipped. A sibling that cannot
 * be moved (Windows: locked by OneDrive, a virus scanner or the indexer, after the retries) would leave the ink under
 * the old name, split from its note: the siblings moved so far go back and the error is thrown, so the caller can
 * undo the note's own move and tell the user.
 */
async function relocateNoteCompanions(root, oldRelativePath, nextRelativePath, destinationDir) {
  if (!isNoteExtension(path.extname(oldRelativePath).toLocaleLowerCase('en-US'))) return
  const moved = []
  for (const oldCompanion of await companionsHere(oldRelativePath)) {
    const nextCompanion = companionNotePath(nextRelativePath, path.extname(oldCompanion).toLocaleLowerCase('en-US'))
    let companion
    try {
      // Only a file on disk: an archive of this name is another note, its handwriting stays in it.
      companion = await resolveVaultPathPhysical(oldCompanion, { expected: 'file' })
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    const companionDest = path.join(destinationDir, path.basename(nextCompanion))
    if (path.resolve(companion.target) === path.resolve(companionDest)) continue
    if (!physicalAllowed(root, companionDest)) continue
    try {
      await relocatePath(companion.target, companionDest)
      inkVersions.moved(companion.target, companionDest)
      moved.push({ from: companion.target, to: companionDest, path: oldCompanion })
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      for (const item of moved.reverse()) await relocatePath(item.to, item.from).then(() => inkVersions.moved(item.to, item.from), () => undefined)
      throw error
    }
  }
  for (const item of moved) goneFiles.note(item.path)
}

/**
 * After the app renamed or moved a note or a folder: the open boards keep their page, and it is still a version of the same
 * handwriting. An archive's lies in its working copy, which has a place of its own for every path.
 */
async function inkFollows(root, from, to, isDirectory) {
  inkVersions.moved(from, to)
  try {
    if (!inkVersions.knowsIn(fanoteVault().workRoot(root))) return
    const inside = isDirectory ? (await fsp.readdir(to, { recursive: true })).map((name) => `${path.sep}${name}`) : ['']
    for (const name of inside) if (fanoteLayout.isFanotePath(`${to}${name}`)) inkVersions.moved(fanoteVault().workingCopy(root, `${from}${name}`), fanoteVault().workingCopy(root, `${to}${name}`))
  } catch (error) {
    // Not known as the same file, its page is only compared stroke by stroke with the next save.
    console.warn('FaNotes: the open handwriting could not follow its note:', error?.message ?? error)
  }
}

/** Runs `relocateNoteCompanions`; when a sibling stays behind, the note goes back to where it was and the user is told. */
async function relocateNoteWithCompanions(root, oldRelativePath, nextRelativePath, destinationDir, source, destination) {
  try {
    await relocateNoteCompanions(root, oldRelativePath, nextRelativePath, destinationDir)
  } catch (error) {
    console.warn('FaNotes: Notizbegleiter konnte nicht mit verschoben werden:', error?.message ?? error)
    let undone = true
    await relocatePath(destination, source).then(() => inkFollows(root, destination, source, false), () => { undone = false })
    throw new Error(undone
      ? 'Die Tinte oder der Text dieser Notiz ist gerade von einem anderen Programm gesperrt. Die Notiz bleibt, wo sie war; bitte gleich noch einmal versuchen.'
      : 'Die Tinte oder der Text dieser Notiz ist gerade gesperrt und blieb unter dem alten Namen liegen. Bitte die Notiz zurückbenennen und erneut versuchen.')
  }
}

/**
 * The import gave a note another name: its history and its colour follow. Only the files in `moves`: unlike after a
 * rename, the `.famd` of the same name can belong to the note beside it.
 */
async function followImportedNote(root, moves) {
  const { relocateNoteHistory } = require('./note-history.cjs')
  for (const { from, to } of moves) await relocateNoteHistory(root, from, to)
  if (root !== currentVaultPath) return
  try {
    await mutateFileColors(root, currentVaultGeneration, (colors) => moves.map(({ from, to }) => retargetColorEntries(colors, from, to)).some(Boolean))
  } catch (error) {
    console.warn('Dokumentfarben konnten nach der Übernahme nicht verschoben werden:', error?.message ?? error)
  }
}

/**
 * Whether a loose `X.famd` beside the archive of a text or PDF note is this note's handwriting (the app shows it with
 * the note until the import puts it into the archive). Not when a loose note of the name is there as well.
 */
async function hasLooseCompanion(archived, operation) {
  if (!archived || !['markdown', 'pdf'].includes(archived.kind)) return false
  const asked = archived.kind === 'markdown' ? await famdOwners.ask(archived.logical, { operation: true }) : null
  if (asked?.archive && ['damaged', 'newer'].includes(asked.answer.outcome)) return (await famdOwners.before(operation, archived.logical)).follow
  if (asked) return Boolean(asked.famdPath) && asked.archive && asked.answer.note === asked.file
  if (await foreignInk.isForeign(archived.logical)) return false
  const there = (relative) => resolveVaultPathPhysical(relative, { expected: 'file' }).then(() => true, () => false)
  const famd = companionNotePath(archived.logical, '.famd')
  if (!await there(famd)) return false
  for (const extension of ['.md', '.markdown', '.pdf']) if (await there(companionNotePath(archived.logical, extension))) return false
  return true
}

/** Version history follows a renamed or moved note (and its `.famd`/prose companions) or every note of a folder. */
async function relocateHistoryFor(root, oldRelativePath, nextRelativePath, isDirectory, companions = true) {
  try {
    const { relocateNoteHistory } = require('./note-history.cjs')
    if (isDirectory) {
      await relocateNoteHistory(root, oldRelativePath, nextRelativePath, true)
      return
    }
    const extension = path.extname(oldRelativePath).toLocaleLowerCase('en-US')
    // The versions of an archive are kept under its own path, beside the text versions under the logical one.
    if (extension !== fanoteLayout.FANOTE_EXTENSION && !isNoteExtension(extension)) return
    await relocateNoteHistory(root, oldRelativePath, nextRelativePath)
    await localNoteBackups().move(root, oldRelativePath, nextRelativePath)
    if (extension === fanoteLayout.FANOTE_EXTENSION) return
    // The history of an `X.famd` that stays, stays.
    if (!companions) return
    for (const oldCompanion of companionPaths(oldRelativePath)) {
      await relocateNoteHistory(root, oldCompanion, companionNotePath(nextRelativePath, path.extname(oldCompanion).toLocaleLowerCase('en-US')))
    }
  } catch (error) {
    console.warn('FaNotes: Verlauf konnte nicht mit verschoben werden:', error?.message ?? error)
  }
}

/** The history paths a trashed entry owns: the note and its companions, or the whole folder. */
async function historyOwnedBy(root, relativePath, isDirectory, companions = true) {
  const { historyFoldersFor } = require('./note-history.cjs')
  const paths = isDirectory ? [relativePath] : (isNoteExtension(path.extname(relativePath).toLocaleLowerCase('en-US')) ? [relativePath, ...(companions ? companionPaths(relativePath) : [])] : [])
  const folders = []
  for (const owned of paths) folders.push(...await historyFoldersFor(root, owned, isDirectory))
  return folders
}

/** Snapshot items (internal, best effort) for the history and PDF OCR / page-text sidecars of an entry. */
async function trashSidecarUndoItems(root, relativePath, isDirectory, companions = true) {
  const items = []
  try {
    for (const folder of await historyOwnedBy(root, relativePath, isDirectory, companions)) {
      items.push({ relativePath: `${INTERNAL_VAULT_DIRECTORY}/history/${folder.name}`, absolutePath: folder.directory, internal: true })
    }
  } catch (error) {
    console.warn('FaNotes: Verlauf konnte nicht für Rückgängig gesichert werden:', error?.message ?? error)
  }
  if (isDirectory || isPdfNoteExtension(path.extname(relativePath).toLocaleLowerCase('en-US'))) {
    const { listSidecars } = require('./entry-sidecars.cjs')
    for (const [directory, store] of [['pdf-ocr', pdfOcrStore], [pageTextStore.DIRECTORY, pageTextStore]]) {
      try {
        for (const sidecar of await listSidecars(root, directory, store, relativePath, { exact: !isDirectory })) {
          items.push({ relativePath: `${INTERNAL_VAULT_DIRECTORY}/${directory}/${sidecar.name}`, absolutePath: sidecar.file, internal: true })
        }
      } catch (error) {
        console.warn('FaNotes: Sidecar konnte nicht für Rückgängig gesichert werden:', error?.message ?? error)
      }
    }
  }
  return items
}

/** A duplicated folder gets the per-path companions of everything in it: PDF side pages, OCR / page text, history. */
async function copyFolderCompanions(root, fromPath, toPath, generation) {
  const { copySidecars } = require('./entry-sidecars.cjs')
  const step = async (label, run) => {
    try { await run() } catch (error) { console.warn(`FaNotes: ${label} konnte nicht mit dupliziert werden:`, error?.message ?? error) }
  }
  await step('Leere PDF-Seiten', async () => {
    const source = pdfSideTarget(root, fromPath, false)
    const info = await fsp.lstat(source).catch(() => null)
    if (!info || !info.isDirectory() || info.isSymbolicLink()) return
    await ensurePdfSideDirectory(root, pdfSideSegments(toPath).slice(0, -1).join('/'))
    await fsp.cp(source, pdfSideTarget(root, toPath, false), {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (item) => !fs.lstatSync(item).isSymbolicLink(),
    })
  })
  await step('PDF-Texterkennung', () => copySidecars(root, 'pdf-ocr', pdfOcrStore, fromPath, toPath, async (record) => {
    try {
      const pdf = await resolveVaultPath(record.path, { expected: 'file' })
      const info = await fsp.lstat(pdf.target)
      return info.isFile() && !info.isSymbolicLink() ? { size: info.size, mtimeMs: Math.round(info.mtimeMs) } : null
    } catch { return null }
  }))
  await step('Seitentext', () => copySidecars(root, pageTextStore.DIRECTORY, pageTextStore, fromPath, toPath))
  await step('Verlauf', () => require('./note-history.cjs').copyNoteHistory(root, fromPath, toPath, true))
  const copyColors = (colors) => {
    const from = originalPath(fromPath)
    let changed = false
    for (const [candidate, color] of [...colors.entries()]) {
      if (candidate !== from && !candidate.startsWith(`${from}/`)) continue
      const next = `${originalPath(toPath)}${candidate.slice(from.length)}`
      if (colors.has(next)) continue
      colors.set(next, color)
      changed = true
    }
    return changed
  }
  await step('Ordnerfarben', () => mutateFolderColors(root, generation, copyColors))
  await step('Dokumentfarben', () => mutateFileColors(root, generation, copyColors))
}

async function trashNoteCompanions(relativePath) {
  if (!isNoteExtension(path.extname(relativePath).toLocaleLowerCase('en-US'))) return
  for (const oldCompanion of await companionsHere(relativePath)) {
    try {
      // Only a file on disk: an archive of this name is another note.
      const companion = await resolveVaultPathPhysical(oldCompanion, { expected: 'file' })
      await shell.trashItem(companion.target)
      goneFiles.note(oldCompanion)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn('FaNotes: Notizbegleiter konnte nicht mit gelöscht werden:', error?.message ?? error)
      }
    }
  }
}

function treeCacheIdentity(root) {
  return crypto.createHash('sha256').update(root).digest('hex')
}

function treeCachePath(root) {
  return path.join(app.getPath('userData'), 'tree-cache-v1', `${treeCacheIdentity(root)}.json`)
}

function cleanCachedTreeEntries(candidate, parentPath = '', depth = 0, state = { entries: 0 }) {
  if (!Array.isArray(candidate) || depth > MAX_TREE_DEPTH) throw new Error('Der Dateibaum-Cache ist ungültig.')
  return candidate.map((entry) => {
    state.entries += 1
    if (state.entries > MAX_TREE_CACHE_ENTRIES || !isPlainObject(entry)) throw new Error('Der Dateibaum-Cache ist zu groß oder ungültig.')
    if (
      typeof entry.name !== 'string' || !entry.name || entry.name.length > 255 ||
      hiddenEntry(entry.name) || entry.name.includes('/') || entry.name.includes('\\') || entry.name.includes('\0')
    ) throw new Error('Der Dateibaum-Cache enthält einen ungültigen Namen.')
    const expectedPath = parentPath ? `${parentPath}/${entry.name}` : entry.name
    if (entry.relativePath !== expectedPath || !['file', 'folder'].includes(entry.kind)) {
      throw new Error('Der Dateibaum-Cache enthält einen ungültigen Pfad.')
    }

    const cleaned = {
      name: entry.name,
      relativePath: expectedPath,
      kind: entry.kind,
    }
    if (entry.kind === 'folder') {
      if (entry.color !== undefined && (typeof entry.color !== 'string' || !/^#[\da-f]{6}$/i.test(entry.color))) {
        throw new Error('Der Dateibaum-Cache enthält eine ungültige Farbe.')
      }
      if (entry.color) cleaned.color = entry.color.toLowerCase()
      if (entry.locations !== undefined) {
        if (!Array.isArray(entry.locations) || entry.locations.length > folderLocations.MAX_PATHS || entry.locations.some((item) => typeof item !== 'string' || !item || item.length > 4096)) {
          throw new Error('Der Dateibaum-Cache enthält einen ungültigen Ordnerpfad.')
        }
        cleaned.locations = entry.locations
      }
      cleaned.children = cleanCachedTreeEntries(entry.children ?? [], expectedPath, depth + 1, state)
    } else {
      const extension = treeExtension(entry.name)
      if (!isListedTreeFile(entry.name)) throw new Error('Der Dateibaum-Cache enthält einen unbekannten Dateityp.')
      if (extension) cleaned.extension = extension
      if (entry.archivePath !== undefined) {
        // A note stored in an archive: same folder, same stem, `.fanote` (docs/FANOTE_FORMAT.md 2.7).
        const stem = extension === 'fanote' ? expectedPath : expectedPath.slice(0, expectedPath.length - extension.length - 1)
        if (entry.archivePath !== (extension === 'fanote' ? expectedPath : `${stem}.fanote`)) throw new Error('Der Dateibaum-Cache enthält einen ungültigen Notizpfad.')
        cleaned.archivePath = entry.archivePath
        if (extension === 'fanote' && entry.besideOldFile === true) cleaned.besideOldFile = true
        if (extension !== 'fanote' && Array.isArray(entry.formerPaths) && entry.formerPaths.every(isFormerPath)) cleaned.formerPaths = entry.formerPaths
      }
      if (entry.oldFile === true && !cleaned.archivePath) cleaned.oldFile = true
      if (typeof entry.color === 'string' && /^#[\da-f]{6}$/i.test(entry.color)) cleaned.color = entry.color.toLowerCase()
      if (entry.modifiedAt !== undefined) {
        if (typeof entry.modifiedAt !== 'string' || !Number.isFinite(Date.parse(entry.modifiedAt))) {
          throw new Error('Der Dateibaum-Cache enthält ein ungültiges Änderungsdatum.')
        }
        cleaned.modifiedAt = entry.modifiedAt
      }
      if (entry.size !== undefined) {
        if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > 1024 * 1024 * 1024) {
          throw new Error('Der Dateibaum-Cache enthält eine ungültige Dateigröße.')
        }
        cleaned.size = entry.size
      }
    }
    return cleaned
  }).sort(compareEntries)
}

async function readTreeCache(root) {
  const cachePath = treeCachePath(root)
  try {
    const info = await fsp.lstat(cachePath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_TREE_CACHE_BYTES) return null
    const raw = (await readRegularFileNoFollow(cachePath, MAX_TREE_CACHE_BYTES)).toString('utf8')
    const parsed = JSON.parse(raw)
    if (parsed?.version !== 1 || parsed.vaultIdentity !== treeCacheIdentity(root)) return null
    return cleanCachedTreeEntries(parsed.entries)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('FaNotes-Dateibaum-Cache wurde verworfen:', error?.message ?? error)
      await fsp.rm(cachePath, { force: true }).catch(() => {})
    }
    return null
  }
}

// The tree cache only seeds the first paint of the next start (a missing one costs one walk), so it is written when the tree really changed and at most once a minute, whatever number of refreshes the autosaves and syncs cause.
const treeCacheWriter = createCoalescedWriter({
  minIntervalMs: 60_000,
  write: async (cachePath, text) => {
    if (Buffer.byteLength(text, 'utf8') > MAX_TREE_CACHE_BYTES) return
    await fsp.mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 })
    await atomicWrite(cachePath, text, { encoding: 'utf8', mode: 0o600 })
  },
  remove: (cachePath) => fsp.rm(cachePath, { force: true }),
  onError: (error) => console.warn('FaNotes-Dateibaum-Cache konnte nicht gespeichert werden:', error?.message ?? error),
})

/** Channels after which listed entries are elsewhere or gone: a list from before must not seed a start (the app may be killed). */
const OUTDATES_TREE_CACHE_IPC = /^fanotes:(rename-entry$|move-entry$|trash-entry$|restore-trashed$|convert-famd|fanote-convert-revert$|set-folder-locations$)/

/** After such a change; `soon`: the list the window reads next is stored at once. */
function discardTreeCache(root, options) {
  const cachePath = treeCachePath(root)
  treeCacheWriter.discard(cachePath, options)
  try { fs.rmSync(cachePath, { force: true }) } catch { /* the cache is only a first-paint hint */ }
}

// The tags of the vault's notes for the tag filter (note-tags.cjs): derived data beside the tree cache.
const noteTagsWriter = createCoalescedWriter({
  minIntervalMs: 20_000,
  write: async (file, text) => {
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await atomicWrite(file, text, { encoding: 'utf8', mode: 0o600 })
  },
  remove: (file) => fsp.rm(file, { force: true }),
  onError: (error) => console.warn('FaNotes: Tags konnten nicht gemerkt werden:', error?.message ?? error),
})
const noteText = (buffer) => toLf(stripFamdPayload(stripBom(Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength).toString('utf8'))))
let noteTagsInstance = null
const noteTags = () => (noteTagsInstance ??= require('./note-tags.cjs').createNoteTags({
  appVersion: app.getVersion(),
  fileFor: (root) => path.join(app.getPath('userData'), 'note-tags-v1', `${treeCacheIdentity(root)}.json`),
  locate: async (relative) => {
    assertMarkdownPath(relative)
    const { target, fanote } = await resolveVaultEntry(relative, { expected: 'file' })
    return { target, archive: Boolean(fanote), live: fanote ? fanoteVaultInstance?.openEntry(currentVaultPath, target, fanoteLayout.ENTRY.noteMd) ?? null : null }
  },
  readText: async (file) => noteText(await readRegularFileNoFollow(file, MAX_TEXT_BYTES)),
  readArchiveText: async (file) => {
    const { entries, info } = await fanoteStore.readFanoteEntries(file, [fanoteLayout.ENTRY.noteMd])
    const text = entries.get(fanoteLayout.ENTRY.noteMd)
    if (!text) throw new Error('no note.md')
    return { text: noteText(text), info }
  },
  save: (file, produce) => noteTagsWriter.request(file, produce),
}))

/** `epoch`: treeCacheEpoch(root) from before the walk; a list from before a move or deletion is not stored. */
const treeCacheEpoch = (root) => treeCacheWriter.epoch(treeCachePath(root))
function writeTreeCache(root, entries, epoch) {
  const cachePath = treeCachePath(root)
  treeCacheWriter.request(cachePath, () => {
    const body = JSON.stringify(entries)
    return { body, text: `{"version":1,"vaultIdentity":${JSON.stringify(treeCacheIdentity(root))},"updatedAt":${JSON.stringify(new Date().toISOString())},"entries":${body}}\n` }
  }, epoch)
}

async function collectMarkdownFiles(root, directory, output, depth = 0, logicalDir = '', containRoot = root) {
  if (depth > MAX_TREE_DEPTH) return
  const locationMap = folderLocationMap(root)
  const mapped = folderLocations.exactPaths(locationMap, logicalDir)
  const scanDirectories = mapped || [directory]
  const seen = new Set()
  for (const scan of scanDirectories) {
    let entries
    try {
      entries = await fsp.readdir(scan, { withFileTypes: true })
    } catch (error) {
      if (!mapped) throw error
      continue
    }
    const scanReal = mapped ? await fsp.realpath(scan).catch(() => null) : containRoot
    if (mapped && !scanReal) continue
    for (const entry of entries) {
      if (hiddenEntry(entry.name) || seen.has(entry.name)) continue
      const absolutePath = path.join(scan, entry.name)
      const info = await fsp.lstat(absolutePath).catch(() => null)
      if (!info || info.isSymbolicLink()) continue
      const logicalChild = logicalDir ? `${logicalDir}/${entry.name}` : entry.name
      if (info.isDirectory()) {
        const realDirectory = await fsp.realpath(absolutePath).catch(() => null)
        if (realDirectory && isInsideRoot(scanReal, realDirectory)) {
          seen.add(entry.name)
          await collectMarkdownFiles(root, absolutePath, output, depth + 1, logicalChild, scanReal)
        }
      } else if (info.isFile()) {
        const extension = path.extname(entry.name).toLocaleLowerCase('en-US')
        if (extension === fanoteLayout.FANOTE_EXTENSION) {
          // A note stored in an archive is indexed under its logical path; its text is read from the entries.
          const summary = await fanoteStore.peekFanote(absolutePath, info)
          if (summary.error || summary.readOnly || !summary.kind) continue
          const logical = fanoteLayout.logicalPathFor(logicalChild, summary.kind, summary.legacyExtension)
          seen.add(entry.name)
          if (summary.kind === 'story') {
            for (const name of summary.entries) if (/\.md$/iu.test(name)) output.push({ absolutePath, relativePath: `${logical}/${name}`, info, kind: 'markdown', fanote: { kind: 'story', entry: name } })
          } else {
            output.push({ absolutePath, relativePath: logical, info, kind: summary.kind === 'pdf' ? 'pdf' : 'markdown', fanote: { kind: summary.kind, documentSha256: summary.documentSha256, documentSize: summary.documentSize } })
          }
          continue
        }
        // A companion `.famd` above the text limit is not a note here, but its changes still change its note's search text.
        if (extension === '.famd' && info.size > MAX_TEXT_BYTES && info.size <= MAX_FAMD_BYTES && output.statOnly) {
          output.statOnly.push({ absolutePath, relativePath: logicalChild, info, kind: 'stat-only' })
        }
        if (MARKDOWN_EXTENSIONS.has(extension) && info.size <= MAX_TEXT_BYTES) {
          seen.add(entry.name)
          output.push({ absolutePath, relativePath: logicalChild, info, kind: 'markdown' })
        } else if (isPdfNoteExtension(extension) && info.size <= MAX_PDF_FILE_BYTES) {
          seen.add(entry.name)
          output.push({ absolutePath, relativePath: logicalChild, info, kind: 'pdf' })
        }
      }
    }
  }
}

function assertDrawingId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(value)) {
    throw new Error('Ungültige Zeichnungs-ID.')
  }
  return value
}

function safeDrawingId(value) {
  if (value === undefined || value === null || value === '') return crypto.randomUUID()
  return assertDrawingId(value)
}

async function ensureInternalAssetsDirectory() {
  const root = await assertCurrentVaultRoot()
  let cursor = await ensureInternalVaultDirectory(root)
  for (const segment of ['assets']) {
    cursor = path.join(cursor, segment)
    try {
      const info = await fsp.lstat(cursor)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Der interne Asset-Ordner ist unsicher.')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      await fsp.mkdir(cursor, { mode: 0o700 }).catch((mkdirError) => {
        if (mkdirError?.code !== 'EEXIST') throw mkdirError
      })
      const created = await fsp.lstat(cursor)
      if (!created.isDirectory() || created.isSymbolicLink()) throw new Error('Der interne Asset-Ordner ist unsicher.')
    }
    const realCursor = await fsp.realpath(cursor)
    if (!isInsideRoot(root, realCursor)) throw new Error('Der interne Asset-Ordner verlässt den Vault.')
  }
  return { root, assetsDirectory: cursor }
}

async function ensurePdfOcrDirectory(root) {
  let cursor = await ensureInternalVaultDirectory(root)
  cursor = path.join(cursor, 'pdf-ocr')
  try {
    const info = await fsp.lstat(cursor)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Der interne PDF-Ordner ist unsicher.')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    await fsp.mkdir(cursor, { mode: 0o700 }).catch((mkdirError) => {
      if (mkdirError?.code !== 'EEXIST') throw mkdirError
    })
    const created = await fsp.lstat(cursor)
    if (!created.isDirectory() || created.isSymbolicLink()) throw new Error('Der interne PDF-Ordner ist unsicher.')
  }
  const realCursor = await fsp.realpath(cursor)
  if (!isInsideRoot(root, realCursor)) throw new Error('Der interne PDF-Ordner verlässt den Vault.')
  return cursor
}

const vaultSearchModule = lazyModule(() => require('./vault-search-index.cjs'))
const inkReadingsModule = lazyModule(() => require('./ink-readings.cjs'))
let inkReadingStore = null
let backgroundInkReader = null
/** This device's readings of handwritten pages for the search (see ink-readings.cjs): in the app's data folder, never in the vault. */
const inkReadings = () => {
  inkReadingStore ??= inkReadingsModule.createInkReadings({ directory: path.join(app.getPath('userData'), 'ink-readings') })
  return inkReadingStore
}
/** Search text of a page's ink: this device's reading of exactly this ink, then what else the note's transcript says. */
const inkSearchText = async (ink) => {
  const stored = typeof ink?.searchTranscript === 'string' ? ink.searchTranscript.slice(0, 500_000) : ''
  if (!Array.isArray(ink?.strokes) || !ink.strokes.length) return { transcript: stored, inkKey: null }
  const { missing, key, text } = await inkReadings().read(ink.strokes).catch(() => ({ missing: null, text: null }))
  return { transcript: inkReadingsModule.searchableTranscript(stored, text), inkKey: missing, readKey: key }
}
let vaultSearchIndex = null
let vaultSearchIndexRoot = null

/**
 * The vault search index of `root` (see vault-search-index.cjs for its API). One per vault; the saved copy lives in
 * the app's own data folder, never inside the vault.
 */
function getVaultSearchIndex(root) {
  if (vaultSearchIndex && vaultSearchIndexRoot === root) return vaultSearchIndex
  vaultSearchIndex?.dispose()
  vaultSearchIndexRoot = root
  const persistPath = path.join(app.getPath('userData'), 'search-index', `${crypto.createHash('sha256').update(root).digest('hex').slice(0, 24)}.json.gz`)
  vaultSearchIndex = vaultSearchModule.createVaultSearchIndex({
    root,
    persistPath,
    listFiles: async () => {
      const files = []
      files.statOnly = []
      await collectMarkdownFiles(root, root, files)
      return [...files, ...files.statOnly].map((file) => ({ ...file, relativePath: file.relativePath || toRelativePosix(root, file.absolutePath) }))
    },
    isShadowedFamd: (relativePath, has) => (
      path.extname(relativePath).toLocaleLowerCase('en-US') === '.famd' && famdSiblingPaths(relativePath).some((sibling) => has(sibling))
    ),
    companionPath: (relativePath) => (path.extname(relativePath).toLocaleLowerCase('en-US') === '.famd' ? null : companionNotePath(relativePath, '.famd')),
    fellowPaths: (relativePath) => (path.extname(relativePath).toLocaleLowerCase('en-US') === '.pdf' ? ['.md', '.markdown'] : ['.pdf']).map((extension) => companionNotePath(relativePath, extension)),
    titleOf: (file) => splitName(path.basename(file.absolutePath)).stem,
    readNote: (file) => readSearchableNote(file),
    listReadings: () => inkReadings().keys(),
    listPdfSidecars: async () => {
      const byName = new Map()
      const directory = path.join(root, INTERNAL_VAULT_DIRECTORY, 'pdf-ocr')
      let names = []
      try { names = await fsp.readdir(directory) } catch { /* no OCR text yet */ }
      await Promise.all(names.map(async (name) => {
        const info = await fsp.lstat(path.join(directory, name)).catch(() => null)
        if (info) byName.set(name, `${info.size}:${Math.round(info.mtimeMs)}`)
      }))
      return { get: (relativePath) => byName.get(pdfOcrStore.sidecarName(normalizeRelativePath(relativePath).split(path.sep).join('/'))) }
    },
    listDrawings: async () => {
      const { assetsDirectory } = await ensureInternalAssetsDirectory()
      const entries = await fsp.readdir(assetsDirectory, { withFileTypes: true })
      const drawings = []
      await Promise.all(entries.map(async (entry) => {
        if (!entry.isFile() || path.extname(entry.name).toLocaleLowerCase('en-US') !== '.json') return
        let id
        try { id = assertDrawingId(path.basename(entry.name, '.json')) } catch { return }
        try {
          const info = await statRegularFileNoFollow(path.join(assetsDirectory, entry.name), MAX_DRAWING_JSON_BYTES)
          drawings.push({ id, fingerprint: `${info.size}:${Math.round(info.mtimeMs)}`, name: entry.name })
        } catch { /* unreadable drawings are skipped */ }
      }))
      // Same order as the directory listing, so ties rank as before.
      const position = new Map(entries.map((entry, index) => [entry.name, index]))
      return drawings.sort((left, right) => position.get(left.name) - position.get(right.name))
    },
    readDrawing: async (id) => {
      try {
        const { assetsDirectory } = await ensureInternalAssetsDirectory()
        const dataPath = path.join(assetsDirectory, `${id}.json`)
        const [dataInfo, drawingJson] = await Promise.all([
          statRegularFileNoFollow(dataPath, MAX_DRAWING_JSON_BYTES),
          readRegularFileNoFollow(dataPath, MAX_DRAWING_JSON_BYTES).then((buffer) => buffer.toString('utf8')),
        ])
        const document = validateDrawingJson(drawingJson)
        const metadata = drawingLibraryMetadata(document, id, dataInfo.mtime.toISOString())
        const { transcript, inkKey, readKey } = await inkSearchText(document)
        return { title: metadata.title, dataRelativePath: metadata.dataRelativePath, transcript, inkKey, readKey, ink: document }
      } catch {
        // A malformed or half-written drawing must never break vault search.
        return null
      }
    },
  })
  return vaultSearchIndex
}

/** The text boxes of a note as search reads them: their Markdown, without the empty ones. */
const searchableTextFields = (payload) => parseNoteTextFields(payload?.textFields).filter((box) => box.text.trim()).map((box) => ({ id: box.id, text: box.text }))

/** Search text of a note stored in an archive: read from its entries (never the PDF), no working copy needed. */
async function readSearchableFanote(file) {
  const kind = file.fanote.kind
  let entries
  try {
    entries = (await fanoteStore.readFanoteEntries(file.absolutePath, kind === 'story' ? [file.fanote.entry] : ['note.md', 'note.famd'])).entries
  } catch {
    return null
  }
  const text = (name) => (entries.has(name) ? stripBom(Buffer.from(entries.get(name)).toString('utf8')) : null)
  let content = ''
  let ownerInk = null
  if (kind === 'story') {
    content = toLf(text(file.fanote.entry) ?? '')
    return { content, inkTranscript: '', ownerIds: [] }
  }
  const main = kind === 'markdown' ? text('note.md') : null
  const famd = text('note.famd')
  const parsedFamd = famd ? parseFamd(famd) : null
  if (kind === 'markdown') content = toLf(stripFamdPayload(main ?? ''))
  else if (parsedFamd) content = toLf(parsedFamd.markdown || '')
  const ink = parsedFamd?.payload?.ink
  if (ink && typeof ink === 'object') ownerInk = ink
  const { transcript: inkTranscript, inkKey, readKey } = await inkSearchText(ownerInk)
  const ownerIds = []
  const markerId = noteInkMarkerId(content)
  if (markerId) ownerIds.push(markerId)
  if (ownerInk && typeof ownerInk.id === 'string') {
    try { ownerIds.push(assertDrawingId(ownerInk.id)) } catch { /* only a library id can be opened from search */ }
  }
  if (kind === 'pdf' && file.fanote.documentSha256) {
    const ocrText = await readPdfOcrTranscript(file.relativePath, { size: file.fanote.documentSize, mtimeMs: fanoteStore.stableDocumentMtime(file.fanote.documentSha256) })
    if (ocrText) content = content ? `${content}\n${ocrText}` : ocrText
  }
  return { content, inkTranscript, inkKey, readKey, ownerIds, ink: ownerInk, textFields: searchableTextFields(parsedFamd?.payload) }
}

/** Text, handwriting transcript and drawing ids of one note or PDF note, as vault search reads them. */
async function readSearchableNote(file) {
  if (file.fanote) return readSearchableFanote(file)
  // An archive that was not listed as one is never read as text.
  if (path.extname(file.absolutePath).toLocaleLowerCase('en-US') === fanoteLayout.FANOTE_EXTENSION) return null
  const relativePath = file.relativePath
  const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
  let content = ''
  let ownerInk = null
  let textFields = []
  let partial = false
  if (file.kind !== 'pdf') {
    try {
      const raw = stripBom((await readRegularFileNoFollow(file.absolutePath, noteByteLimit(relativePath))).toString('utf8'))
      const parsed = parseFamd(raw)
      content = toLf(parsed.markdown || stripFamdPayload(raw))
      ownerInk = parsed.payload?.ink ?? null
      textFields = searchableTextFields(parsed.payload)
    } catch {
      return null
    }
  }
  if (extension !== '.famd') {
    try {
      const companion = await readNoteInkFile(relativePath)
      const parsedCompanion = companion ? parseFamd(companion) : null
      if (file.kind === 'pdf' && parsedCompanion?.markdown) content = parsedCompanion.markdown
      if (parsedCompanion) textFields = searchableTextFields(parsedCompanion.payload)
      const ink = parsedCompanion?.payload?.ink
      if (ink && typeof ink === 'object') ownerInk = ink
    } catch {
      // Busy or damaged: the text alone is searched, and the index keeps what it knew of the rest.
      partial = true
    }
  }
  const { transcript: inkTranscript, inkKey, readKey } = await inkSearchText(ownerInk)
  // Drawings a note embeds, by marker and by its own ink id (the first note that names one owns it).
  const ownerIds = []
  const markerId = noteInkMarkerId(content)
  if (markerId) ownerIds.push(markerId)
  if (ownerInk && typeof ownerInk === 'object' && typeof ownerInk.id === 'string') {
    try { ownerIds.push(assertDrawingId(ownerInk.id)) } catch { /* only a library id can be opened from search */ }
  }
  if (file.kind === 'pdf') {
    const ocrText = await readPdfOcrTranscript(relativePath, file.info)
    if (ocrText) content = content ? `${content}\n${ocrText}` : ocrText
  }
  return { content, inkTranscript, inkKey, readKey, ownerIds, ink: ownerInk, textFields, ...(partial ? { partial } : {}) }
}

async function readPdfOcrTranscript(relativePath, info) {
  if (!info || !Number.isFinite(info.size) || !Number.isFinite(info.mtimeMs)) return ''
  const normalized = normalizeRelativePath(relativePath).split(path.sep).join('/')
  let target
  try {
    target = (await resolveVaultPath(pdfOcrStore.sidecarRelative(normalized), {
      allowInternal: true,
      expected: 'file',
    })).target
  } catch {
    return ''
  }
  try {
    const raw = (await readRegularFileNoFollow(target, pdfOcrStore.MAX_BYTES)).toString('utf8')
    return pdfOcrStore.transcriptForFile(raw, {
      path: normalized,
      size: info.size,
      mtimeMs: Math.round(info.mtimeMs),
    })
  } catch {
    return ''
  }
}

/** Keep the internal transcript beside a renamed, moved, or deleted PDF. The PDF itself is not rewritten. */
async function rewritePdfOcrSidecars(root, fromPath, toPath) {
  const directory = path.join(root, INTERNAL_VAULT_DIRECTORY, 'pdf-ocr')
  let names
  try {
    const info = await fsp.lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) return
    names = await fsp.readdir(directory)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('FaNotes: PDF-Texterkennung konnte nicht gelesen werden:', error?.message ?? error)
    }
    return
  }
  for (const name of names) {
    if (!/^[a-f0-9]{32}\.json$/u.test(name)) continue
    const filePath = path.join(directory, name)
    try {
      const raw = (await readRegularFileNoFollow(filePath, pdfOcrStore.MAX_BYTES)).toString('utf8')
      const doc = pdfOcrStore.sanitize(JSON.parse(raw))
      if (!doc) continue
      const exact = doc.path === fromPath
      const nested = doc.path.startsWith(`${fromPath}/`)
      if (!exact && !nested) continue
      if (toPath === null) {
        await fsp.rm(filePath, { force: true })
        goneFiles.note(toRelativePosix(root, filePath))
        continue
      }
      const nextPath = exact ? toPath : `${toPath}${doc.path.slice(fromPath.length)}`
      let next = { ...doc, path: nextPath }
      try {
        // A PDF inside an archive keeps its content stamp (the archive is not opened for this).
        const archive = await fanoteVault().archiveFor(nextPath, resolveFanoteArchiveFile).catch(() => null)
        const summary = archive && await lstatMissing(path.join(path.dirname(archive.target), path.basename(nextPath))) ? await fanoteStore.peekFanote(archive.target) : null
        if (summary?.documentSha256) {
          next = { ...next, size: summary.documentSize, mtimeMs: fanoteStore.stableDocumentMtime(summary.documentSha256) }
        } else {
          const pdf = await resolveVaultPath(nextPath, { expected: 'file' })
          const pdfInfo = await fsp.lstat(pdf.target)
          if (!pdfInfo.isFile() || pdfInfo.isSymbolicLink()) throw new Error('missing')
          next = { ...next, size: pdfInfo.size, mtimeMs: Math.round(pdfInfo.mtimeMs) }
        }
      } catch {
        await fsp.rm(filePath, { force: true })
        goneFiles.note(toRelativePosix(root, filePath))
        continue
      }
      const destination = path.join(directory, pdfOcrStore.sidecarName(nextPath))
      await atomicWrite(destination, `${JSON.stringify(next)}\n`, { encoding: 'utf8', mode: 0o600 })
      if (destination !== filePath) {
        await fsp.rm(filePath, { force: true })
        goneFiles.note(toRelativePosix(root, filePath))
      }
    } catch (error) {
      console.warn('FaNotes: PDF-Texterkennung konnte nicht mitgezogen werden:', error?.message ?? error)
    }
  }
}

/**
 * `.fanotes/pdf-side/<pdf path>.famd`: the blank side pages beside a PDF
 * note's pages (see src/lib/pdfSidePages.ts). The tree mirrors the vault so a
 * renamed or moved folder takes its side pages along in one rename.
 */
const PDF_SIDE_DIRECTORY = 'pdf-side'
const PDF_SIDE_PAGES_KIND = 'fanotes-pdf-side-pages'

function pdfSideSegments(logicalPath) {
  const segments = String(logicalPath || '').split('/').filter(Boolean)
  if (segments.some((segment) => segment === '.' || segment === '..' || hiddenEntry(segment) || segment.includes('\\') || segment.includes('\0'))) {
    throw new Error('Ungültiger Pfad für leere PDF-Seiten.')
  }
  return segments
}

function pdfSideTarget(root, logicalPath, isFile) {
  const segments = pdfSideSegments(logicalPath)
  if (!segments.length) throw new Error('Ungültiger Pfad für leere PDF-Seiten.')
  const base = path.join(root, INTERNAL_VAULT_DIRECTORY, PDF_SIDE_DIRECTORY, ...segments)
  return isFile ? `${base}.famd` : base
}

/** The side pages of a PDF note: `side-pages.famd` in the working copy when the note is an archive. */
async function pdfSideFileFor(root, notePath) {
  const resolved = await resolveVaultPath(notePath, { expected: 'file' }).catch(() => null)
  if (resolved?.fanote?.kind === 'pdf') {
    const side = await resolveFanoteMount(`${fanoteLayout.PDF_SIDE_PREFIX}${notePath}.famd`, { allowMissing: true })
    if (side) return { target: side.target, archived: true }
  }
  return { target: pdfSideTarget(root, notePath, true), archived: false }
}

async function ensurePdfSideDirectory(root, logicalDirectory) {
  let cursor = await ensureInternalVaultDirectory(root)
  for (const segment of [PDF_SIDE_DIRECTORY, ...pdfSideSegments(logicalDirectory)]) {
    cursor = path.join(cursor, segment)
    try {
      const info = await fsp.lstat(cursor)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Der Ordner für leere PDF-Seiten ist unsicher.')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      await fsp.mkdir(cursor, { mode: 0o700 }).catch((mkdirError) => {
        if (mkdirError?.code !== 'EEXIST') throw mkdirError
      })
      const created = await fsp.lstat(cursor)
      if (!created.isDirectory() || created.isSymbolicLink()) throw new Error('Der Ordner für leere PDF-Seiten ist unsicher.')
    }
  }
  const realCursor = await fsp.realpath(cursor)
  if (!isInsideRoot(root, realCursor)) throw new Error('Der Ordner für leere PDF-Seiten verlässt den Vault.')
  return cursor
}

function assertPdfSideNotePath(relativePath) {
  if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
  const normalized = normalizeRelativePath(relativePath).split(path.sep).join('/')
  if (!isPdfNoteExtension(path.extname(normalized).toLocaleLowerCase('en-US'))) throw new Error('Leere Seiten gibt es nur neben PDF-Notizen.')
  pdfSideSegments(normalized)
  return normalized
}

/** Side pages follow a renamed or moved PDF note or folder. A missing source is nothing to move. */
async function relocatePdfSidePages(root, fromPath, toPath, isDirectory) {
  if (!isDirectory && !isPdfNoteExtension(path.extname(fromPath).toLocaleLowerCase('en-US'))) return
  try {
    const source = pdfSideTarget(root, fromPath, !isDirectory)
    const info = await fsp.lstat(source).catch((error) => {
      if (error?.code === 'ENOENT') return null
      throw error
    })
    if (!info || info.isSymbolicLink()) return
    const segments = pdfSideSegments(toPath)
    await ensurePdfSideDirectory(root, segments.slice(0, -1).join('/'))
    const destination = pdfSideTarget(root, toPath, !isDirectory)
    if (path.resolve(source) === path.resolve(destination)) return
    if (await fsp.lstat(destination).then(() => true, () => false)) {
      console.warn('FaNotes: Leere PDF-Seiten am Ziel existieren schon und wurden nicht überschrieben.')
      return
    }
    await relocatePath(source, destination)
    goneFiles.note(toRelativePosix(root, source))
  } catch (error) {
    console.warn('FaNotes: Leere PDF-Seiten konnten nicht mitgezogen werden:', error?.message ?? error)
  }
}

async function trashPdfSidePages(root, relativePath, isDirectory) {
  if (!isDirectory && !isPdfNoteExtension(path.extname(relativePath).toLocaleLowerCase('en-US'))) return
  try {
    const target = pdfSideTarget(root, relativePath, !isDirectory)
    const info = await fsp.lstat(target).catch(() => null)
    if (!info || info.isSymbolicLink()) return
    await shell.trashItem(target)
    goneFiles.note(toRelativePosix(root, target))
  } catch (error) {
    console.warn('FaNotes: Leere PDF-Seiten konnten nicht mit gelöscht werden:', error?.message ?? error)
  }
}

/** `.fanotes/page-text/`: shared per-page text (document search contract). */
async function ensurePageTextDirectory(root) {
  let cursor = await ensureInternalVaultDirectory(root)
  cursor = path.join(cursor, pageTextStore.DIRECTORY)
  try {
    const info = await fsp.lstat(cursor)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Der interne Textordner ist unsicher.')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    await fsp.mkdir(cursor, { mode: 0o700 }).catch((mkdirError) => {
      if (mkdirError?.code !== 'EEXIST') throw mkdirError
    })
    const created = await fsp.lstat(cursor)
    if (!created.isDirectory() || created.isSymbolicLink()) throw new Error('Der interne Textordner ist unsicher.')
  }
  const realCursor = await fsp.realpath(cursor)
  if (!isInsideRoot(root, realCursor)) throw new Error('Der interne Textordner verlässt den Vault.')
  return cursor
}

/** Page text follows a renamed or moved PDF and is removed with a deleted one. */
async function rewritePageTextSidecars(root, fromPath, toPath) {
  const directory = path.join(root, INTERNAL_VAULT_DIRECTORY, pageTextStore.DIRECTORY)
  let names
  try {
    const info = await fsp.lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) return
    names = await fsp.readdir(directory)
  } catch {
    return
  }
  for (const name of names) {
    if (!/^[a-f0-9]{32}\.json$/u.test(name)) continue
    const filePath = path.join(directory, name)
    try {
      const record = pageTextStore.sanitize(JSON.parse((await readRegularFileNoFollow(filePath, pageTextStore.MAX_BYTES)).toString('utf8')))
      if (!record) continue
      const exact = record.path === fromPath
      const nested = record.path.startsWith(`${fromPath}/`)
      if (!exact && !nested) continue
      if (toPath === null) {
        await fsp.rm(filePath, { force: true })
        goneFiles.note(toRelativePosix(root, filePath))
        continue
      }
      const next = { ...record, path: exact ? toPath : `${toPath}${record.path.slice(fromPath.length)}` }
      const destination = path.join(directory, pageTextStore.sidecarName(next.path))
      await atomicWrite(destination, `${JSON.stringify(next)}\n`, { encoding: 'utf8', mode: 0o600 })
      if (destination !== filePath) {
        await fsp.rm(filePath, { force: true })
        goneFiles.note(toRelativePosix(root, filePath))
      }
    } catch (error) {
      console.warn('FaNotes: Seitentext konnte nicht mitgezogen werden:', error?.message ?? error)
    }
  }
}

async function deleteWorksheetFiles(rawId) {
    const id = assertWorksheetId(rawId)
    const { worksheetsDirectory } = await worksheetsDirectoryFor(id)
    const dataPath = path.join(worksheetsDirectory, `${id}.json`)
    let sourceName = ''
    try {
      const raw = (await readRegularFileNoFollow(dataPath, MAX_WORKSHEET_JSON_BYTES)).toString('utf8')
      const document = validateWorksheetDocument(JSON.parse(raw), id)
      sourceName = path.basename(document.sourceRelativePath)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw new Error(error instanceof SyntaxError ? 'Die Arbeitsblattdaten sind beschädigt.' : error?.message ?? 'Das Arbeitsblatt konnte nicht gelesen werden.')
      }
    }
    const unlinkRegular = async (target) => {
      try {
        const info = await fsp.lstat(target)
        if (!info.isFile() || info.isSymbolicLink()) throw new Error('Die Arbeitsblattdatei ist unsicher.')
        if (fanoteVaultInstance?.isWorkPath(target)) await fanoteVaultInstance.guardRemove(target, () => fsp.unlink(target))
        else await fsp.unlink(target)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    if (sourceName && sourceName.startsWith(`${id}.`)) {
      await unlinkRegular(path.join(worksheetsDirectory, sourceName))
    }
    await unlinkRegular(dataPath)
    return { id }
}

const worksheetJournalPath = () => path.join(app.getPath('userData'), 'pending-worksheet-deletes.json')
const worksheetJournal = createWorksheetJournal({ filePath: worksheetJournalPath, atomicWrite })
const readWorksheetJournal = () => worksheetJournal.read()
/** Serialised read-modify-write of the journal (ids only, in the profile, never in the vault). */
const mutateWorksheetJournal = (change) => worksheetJournal.mutate(change)
/**
 * Pictures removed since this app started: their undo may still be offered, so no sweep of this run touches them or
 * their entries, not even after a reload. Ids stay in here after an undo: without an entry that means nothing.
 */
const worksheetsRemovedInThisRun = new Set()
const worksheetRunKey = (vault, id) => JSON.stringify([vault, id])
const removedInThisRun = (entry) => worksheetsRemovedInThisRun.has(worksheetRunKey(entry.vault, entry.id))

/** Whether a note (or its .famd companion) still carries the marker of this worksheet. Unreadable counts as referenced. */
async function noteStillReferencesWorksheet(notePath, id) {
  if (!notePath) return null
  let found = false
  let readAny = false
  const candidates = [notePath]
  const companion = companionNotePath(noteMarkdownSourcePath(notePath), '.famd')
  if (companion && companion !== notePath) candidates.push(companion)
  for (const candidate of candidates) {
    let text
    try {
      text = await readOptionalNoteFile(candidate, noteByteLimit(candidate))
    } catch {
      return true
    }
    if (text === null) continue
    readAny = true
    if (worksheetIdsFromMarkdown(stripFamdPayload(text)).includes(id)) found = true
  }
  return readAny ? found : null
}

async function sweepWorksheetJournal() {
  const entries = await readWorksheetJournal()
  const mine = entries.filter((entry) => entry.vault === currentVaultPath && !removedInThisRun(entry))
  const deleted = []
  const kept = []
  for (const entry of mine) {
    // A note that is gone or was moved cannot vouch for the files: keep them, forget the entry.
    const referenced = await noteStillReferencesWorksheet(entry.notePath, entry.id)
    if (referenced === false && !removedInThisRun(entry)) {
      try {
        await deleteWorksheetFiles(entry.id)
        deleted.push(entry.id)
      } catch {
        kept.push(entry.id)
      }
    }
  }
  if (mine.length) {
    // Only what this sweep looked at: a picture removed while it ran has its entry added meanwhile.
    const handled = new Set(mine.map((entry) => entry.id).filter((id) => !kept.includes(id)))
    await mutateWorksheetJournal((current) => current.filter((entry) => entry.vault !== currentVaultPath || !handled.has(entry.id) || removedInThisRun(entry)))
  }
  return { deleted, count: mine.length }
}

/** Where a worksheet's files live: `pictures/` of an open archive note that holds it, else `.fanotes/worksheets`. */
async function worksheetsDirectoryFor(id) {
  const root = await assertCurrentVaultRoot()
  const inArchive = await fanoteVaultInstance?.worksheetDirectory(root, id)
  if (inArchive) return { root, worksheetsDirectory: inArchive }
  return ensureInternalWorksheetsDirectory()
}

async function ensureInternalWorksheetsDirectory() {
  const root = await assertCurrentVaultRoot()
  let cursor = await ensureInternalVaultDirectory(root)
  for (const segment of ['worksheets']) {
    cursor = path.join(cursor, segment)
    try {
      const info = await fsp.lstat(cursor)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Der interne Arbeitsblatt-Ordner ist unsicher.')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      await fsp.mkdir(cursor, { mode: 0o700 }).catch((mkdirError) => {
        if (mkdirError?.code !== 'EEXIST') throw mkdirError
      })
      const created = await fsp.lstat(cursor)
      if (!created.isDirectory() || created.isSymbolicLink()) throw new Error('Der interne Arbeitsblatt-Ordner ist unsicher.')
    }
    const realCursor = await fsp.realpath(cursor)
    if (!isInsideRoot(root, realCursor)) throw new Error('Der interne Arbeitsblatt-Ordner verlässt den Vault.')
  }
  return { root, worksheetsDirectory: cursor }
}

/**
 * The OneNote page of a worksheet document, verified and guarded. The marker alone is forgeable, so the
 * stored SHA-256 must match (documents from before the hash existed fall back to the strict guard-prefix check).
 */
async function readVerifiedOneNotePage(document, worksheetsDirectory) {
  const format = WORKSHEET_FORMATS.get('.html')
  const sourcePath = path.join(worksheetsDirectory, path.basename(document.sourceRelativePath))
  const html = (await readRegularFileNoFollow(sourcePath, format.maxBytes)).toString('utf8')
  const { guardedPageHtml, hasImporterGuard, pageSha256 } = require('./onenote-page-guard.cjs')
  const intact = document.htmlSha256
    ? pageSha256(html) === document.htmlSha256
    : hasImporterGuard(html)
  if (!intact || !hasImporterGuard(html)) throw new Error('Die importierte OneNote-Seite hat ihre Sicherheitsmarkierung verloren.')
  return guardedPageHtml(html)
}

/**
 * The drawing record and the note's `.famd` as they are on disk, for the
 * empty-page guard in saveDrawing. A missing file is null; a file that cannot
 * be read is undefined, and the guard keeps it.
 */
async function storedInkTexts(dataPath, noteRelativePath) {
  let recordText = null
  try {
    recordText = (await readRegularFileNoFollow(dataPath, MAX_DRAWING_JSON_BYTES)).toString('utf8')
  } catch (error) {
    recordText = error?.code === 'ENOENT' ? null : undefined
  }
  let companionText = null
  if (typeof noteRelativePath === 'string' && noteRelativePath.trim()) {
    let notePath = null
    try {
      const normalized = normalizeRelativePath(noteRelativePath).split(path.sep).join('/')
      assertNotePath(normalized)
      notePath = normalized
    } catch {
      // An invalid note path fails the companion write in saveDrawing, as before.
    }
    if (notePath) {
      try {
        companionText = await readNoteInkFile(notePath)
      } catch {
        companionText = undefined
      }
    }
  }
  return { recordText, companionText }
}

function validateDrawingJson(drawingJson) {
  if (typeof drawingJson !== 'string' || Buffer.byteLength(drawingJson, 'utf8') > MAX_DRAWING_JSON_BYTES) {
    throw new Error('Die Zeichnungsdaten sind ungültig oder zu groß.')
  }
  try {
    const document = JSON.parse(drawingJson)
    if (!isPlainObject(document)) throw new Error('Kein Zeichnungsobjekt')
    return document
  } catch {
    throw new Error('Die Zeichnungsdaten sind kein gültiges JSON.')
  }
}

/** `validateDrawingJson` for a large drawing: the same checks, the parse in the famd worker. */
async function inspectDrawingJsonOffThread(drawingJson) {
  if (typeof drawingJson !== 'string' || Buffer.byteLength(drawingJson, 'utf8') > MAX_DRAWING_JSON_BYTES) {
    throw new Error('Die Zeichnungsdaten sind ungültig oder zu groß.')
  }
  try {
    return await inspectDrawingOffThread(drawingJson)
  } catch {
    throw new Error('Die Zeichnungsdaten sind kein gültiges JSON.')
  }
}

/** A drawing object that was already parsed with the companion. No second JSON.parse. */
function acceptDrawingDocument(value) {
  if (!isPlainObject(value)) throw new Error('Die Zeichnungsdaten sind kein gültiges JSON.')
  const drawingJson = JSON.stringify(value)
  if (Buffer.byteLength(drawingJson, 'utf8') > MAX_DRAWING_JSON_BYTES) {
    throw new Error('Die Zeichnungsdaten sind ungültig oder zu groß.')
  }
  return { value, drawingJson }
}

function drawingLibraryMetadata(document, id, fileModifiedAt) {
  if (
    document.schemaVersion !== 1 ||
    typeof document.title !== 'string' ||
    !document.title.trim() ||
    document.title.length > 180 ||
    /[\0-\x1f\x7f]/.test(document.title) ||
    !Array.isArray(document.strokes)
  ) {
    throw new Error('Die Zeichnungsdatei hat ein ungültiges Format.')
  }

  const parsedUpdatedAt = typeof document.updatedAt === 'string' ? Date.parse(document.updatedAt) : Number.NaN
  const updatedAt = Number.isFinite(parsedUpdatedAt)
    ? new Date(parsedUpdatedAt).toISOString()
    : fileModifiedAt
  if (!updatedAt) throw new Error('Die Zeichnungsdatei enthält kein gültiges Änderungsdatum.')

  return {
    id,
    title: document.title.trim(),
    updatedAt,
    imageRelativePath: `${INTERNAL_VAULT_DIRECTORY}/assets/${id}.png`,
    dataRelativePath: `${INTERNAL_VAULT_DIRECTORY}/assets/${id}.json`,
  }
}

async function statRegularFileNoFollow(target, maxBytes) {
  const handle = await fsp.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('Die Datei ist keine reguläre Datei.')
    if (info.size > maxBytes) throw new Error('Die Datei ist zu groß.')
    return info
  } finally {
    await handle.close()
  }
}

async function readRegularFilePrefixNoFollow(target, maxBytes, prefixBytes = 8192) {
  const handle = await fsp.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) throw new Error('Die Datei ist ungültig oder zu groß.')
    const buffer = Buffer.allocUnsafe(Math.min(prefixBytes, info.size))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function trustedDevUrl() {
  const raw = process.env.VITE_DEV_SERVER_URL
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (!['http:', 'https:'].includes(parsed.protocol)) return null
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname)) return null
    return parsed.href.replace(/\/$/, '')
  } catch {
    return null
  }
}

function rendererFilePath() {
  return path.join(__dirname, '..', 'dist', 'index.html')
}

function isTrustedIpcSender(event) {
  const senderUrl = event.senderFrame?.url
  if (!senderUrl) return false
  return isTrustedRendererNavigation(senderUrl)
}

function isTrustedRendererNavigation(navigationUrl) {
  try {
    const parsed = new URL(navigationUrl)
    const devUrl = trustedDevUrl()
    if (devUrl) return parsed.origin === new URL(devUrl).origin
    if (parsed.protocol !== 'file:') return false
    return path.resolve(fileURLToPath(parsed)) === path.resolve(rendererFilePath())
  } catch {
    return false
  }
}

// Channels that only read. Every other channel may change the vault structure
// (create/rename/move/trash, imports, writes that create files, vault or location
// changes), so it invalidates the watcher's cached tree walk before and after it runs.
const READ_ONLY_IPC = /^fanotes:(audit-|remember-note-tags$|get-|read-|list-|load-|recognize-|search$|render-|capture-window$|window-fullscreen$|ui-zoom$|ui-zoom$|enhanced-math-(get-state|recognize)$|qwen-vision-(get-state|recognize)$|lm-studio-|ai-|update-(get-state|check)$|open-external$|reveal-in-folder$|before-close$|renderer-ready$|story-(read|list)$|export-note-pdf$|vault-changed$|share-open-pending$|note-open-pending$|close-check$|unsaved-(report|export|list|discard)$|os-search-(sync|setup)$|edit-command$|note-popout-|fanote-preview-)/
function mutatesVaultStructure(channel) {
  return !READ_ONLY_IPC.test(channel)
}

// Channels that add, remove or move entries. The watcher rescans right after them.
const STRUCTURAL_IPC = /^fanotes:(create-|convert-famd|story-create$|rename-entry$|move-entry$|trash-entry$|restore-trashed$|import-|delete-worksheet$|set-folder-locations$|select-vault$|share-open$)/

const ipcListeners = new Map()
/** The running number of the window's call that code runs for: a save that set out before the window took another note is refused. */
const windowCalls = new (require('node:async_hooks').AsyncLocalStorage)()
let windowCallCount = 0

// Saves of ink and of the layers beside a note's text. Text saves tell the sync themselves (App.tsx); these come from
// many places and from a second window (a book on its own), so the main window hears of them from here.
const NOTE_LAYER_IPC = new Set([IPC.saveDrawing, IPC.writePdfSidePages, IPC.writeNoteTextFields, IPC.mergeNoteTextFields, IPC.writeNoteAnnotations, IPC.saveWorksheet])
function savesNoteLayer(channel, args) {
  if (!NOTE_LAYER_IPC.has(channel)) return false
  // Without changes it only reads the boxes.
  return channel !== IPC.mergeNoteTextFields || Boolean(args[1]?.upserts?.length || args[1]?.deletes?.length)
}
/** `target`: the save's first argument; names the note unless a worksheet was saved. */
function noteLayerSaved(target) {
  const notePath = typeof target === 'string' ? target : target?.noteRelativePath
  // Handwriting and side pages are edits of the note like its text: the conversion waits for them too.
  if (typeof notePath === 'string') rememberNoteWrite(notePath.replaceAll('\\', '/').replace(/^\/+/u, ''))
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.noteLayerSaved, typeof notePath === 'string' ? notePath : undefined)
}

function handle(channel, listener) {
  const mutating = mutatesVaultStructure(channel)
  const structural = STRUCTURAL_IPC.test(channel)
  ipcListeners.set(channel, listener)
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedIpcSender(event)) throw new Error('Nicht vertrauenswürdiger IPC-Aufruf wurde blockiert.')
    if (mutating) { treeScanCache.bump(); vaultSearchIndex?.markDirty() }
    const outdates = OUTDATES_TREE_CACHE_IPC.test(channel)
    if (outdates && currentVaultPath) discardTreeCache(currentVaultPath)
    diagnosticsServiceInstance?.enter(channel)
    const write = writeCapture.started(channel, args, windowOf(event.sender))
    const startedAt = performance.now()
    try {
      const savedIn = currentVaultPath
      const result = await windowCalls.run(windowCallCount += 1, () => callListings.run(new Map(), () => listener(event, ...args)))
      await assertSavedInVault(channel, args, savedIn)
      audit.ipcDone(channel, args, startedAt, result)
      writeCapture.settled(write)
      noteLoadedVersion(channel, args, result)
      if (savesNoteLayer(channel, args)) noteLayerSaved(args[0])
      // The page statistics of the open note are saved every 90 s without anybody typing.
      else if (channel === IPC.writeFile && args[2]?.statisticsOnly !== true) lastTextSaveAt = Date.now()
      return result
    } catch (error) {
      writeCapture.settled(write, error ?? new Error('unknown'))
      audit.ipcDone(channel, args, startedAt, undefined, error, true)
      throw error instanceof Error ? error : new Error(String(error ?? 'Unbekannter interner Fehler.'))
    } finally {
      // Again: a list read while this ran may have both or neither place.
      if (outdates && currentVaultPath) discardTreeCache(currentVaultPath, { soon: true })
      if (mutating) {
        treeScanCache.bump()
        vaultSearchIndex?.markDirty()
        // Do not wait for the next fs.watch hint (missing for new nested folders on some platforms).
        if (structural) { vaultWatcher?.nudge(); importWatcher?.nudge() }
      }
    }
  })
}

// ---- Work that cannot be saved while closing (unsaved-work.cjs) ----

const unsavedStore = unsavedWork.createUnsavedStore({
  directory: () => path.join(app.getPath('userData'), 'unsaved'),
  log: (message, detail) => console.warn(`FaNotes: ${message}`, detail ?? ''),
})

// Which version of a note's ink and PDF side pages the window has seen last, so that a later recovery can tell whether
// the file on disk is still that one. Text and worksheets carry their own base.
const loadedVersions = new Map()
const rememberLoadedVersion = (key, version) => {
  loadedVersions.delete(key)
  loadedVersions.set(key, version)
  if (loadedVersions.size > 400) loadedVersions.delete(loadedVersions.keys().next().value)
}
const versionKey = (kind, notePath) => `${currentVaultGeneration}\0${kind}\0${notePath}`

function noteLoadedVersion(channel, args, result) {
  if (channel === IPC.readFamdInk) rememberLoadedVersion(versionKey('ink', args[0]), result?.updatedAt ?? null)
  else if (channel === IPC.saveDrawing && typeof args[0]?.noteRelativePath === 'string') rememberLoadedVersion(versionKey('ink', args[0].noteRelativePath), result?.updatedAt ?? null)
  else if (channel === SYNC_CHANNELS.write) void syncedTextWritten(result?.path)
  else if (channel === IPC.readPdfSidePages) rememberLoadedVersion(versionKey('sidePages', args[0]), typeof result === 'string' ? unsavedWork.digest(result) : null)
  else if (channel === IPC.writePdfSidePages) rememberLoadedVersion(versionKey('sidePages', args[0]), unsavedWork.digest(typeof result === 'string' ? result : args[1]))
}

/** The unsaved item a note write carries. The base of text and the note of a worksheet come with the window's report. */
function describeUnsavedWrite(channel, args) {
  const item = (kind, notePath, data, base) => ({ kind, key: `${kind}\0${notePath}`, path: notePath, data, ...(base !== undefined ? { base } : {}) })
  const loaded = (kind, notePath) => loadedVersions.get(versionKey(kind, notePath))
  if (channel === IPC.writeFile && typeof args[0] === 'string' && typeof args[1] === 'string') return { ...item('text', args[0], { content: args[1] }), ...(args[2]?.statisticsOnly === true ? { statisticsOnly: true } : {}) }
  if (channel === IPC.saveDrawing && typeof args[0]?.noteRelativePath === 'string' && typeof args[0].drawingJson === 'string') {
    // Every page that waits is one of its own (`pageKey`), whatever the note is called: a later one of the same board takes its
    // place, and what that board had taken from others (`pageHolds`).
    const { imageData: _image, pageKey, pageHolds, apart: _apart, why: _why, late: _late, ...payload } = args[0]
    const keyOf = (page) => `ink\0${payload.noteRelativePath}${typeof page === 'string' ? `\0${page}` : ''}`
    return { ...item('ink', payload.noteRelativePath, payload, loaded('ink', payload.noteRelativePath)), key: keyOf(pageKey), ...(Array.isArray(pageHolds) ? { covers: pageHolds.map(keyOf) } : {}) }
  }
  if (channel === IPC.writePdfSidePages && typeof args[1] === 'string') return item('sidePages', args[0], { source: args[1], ...(args[2] === null || typeof args[2] === 'string' ? { known: args[2] } : {}) }, loaded('sidePages', args[0]))
  if (channel === IPC.mergeNoteTextFields && (args[1]?.upserts?.length || args[1]?.deletes?.length)) return item('textFields', args[0], { ops: args[1] })
  if (channel === IPC.saveWorksheet && typeof args[0]?.id === 'string') return { ...item('worksheet', '', { document: args[0] }), key: `worksheet\0${args[0].id}` }
  // Word counts per day (progress/<device>.json) are statistics, not work anybody has to be asked about.
  if (channel === IPC.storyWrite && typeof args[0] === 'string' && typeof args[1] === 'string' && !/\/progress\/[^/]+\.json$/u.test(args[0])) return item('story', args[0], { content: args[1] })
  return null
}

const writeCapture = unsavedWork.createWriteCapture(describeUnsavedWrite)
/** Each window closes by itself, with what it could not save: the book in a window of its own, or the main window. */
const BOOK_WINDOW = 'book'
const windowOf = (sender) => (subjectBookWindow && !subjectBookWindow.isDestroyed() && sender === subjectBookWindow.webContents ? BOOK_WINDOW : 'main')
/** What the book's window could not save when the main window closed: that one asks about it. */
let bookReport = null

/** An ink item with the date of the page its strokes were drawn on: a recovery puts them there only while the file still is that page. */
function withInkBase(item) {
  const name = item.data.inkBase
  if (typeof name !== 'string') return item
  const { base: _base, ...plain } = item
  // Strokes for a note without handwriting: only what the note itself is says later whether it is still that one.
  const rest = inkVersions.isBare(name) && inkVersions.noteOf(name) ? { ...plain, data: { ...plain.data, madeOn: inkVersions.noteOf(name) } } : plain
  const source = inkVersions.fileOf(name)
  if (source === null) return rest
  try {
    const page = source ? parseFamd(source, { unpack: false }).payload : null
    return { ...rest, base: page?.ink ? drawingLibraryMetadata(page.ink, FAMD_INK_ID, page.updatedAt).updatedAt : null }
  } catch {
    return rest
  }
}

/** Why a page is set apart, for the question at closing. */
const apartReason = (why) => (unsavedWork.APART_REASONS.has(why) ? why : 'unclear')
/** A page of handwriting for the store. One that is set apart never goes back into its note: it gets that note's words for its copy. */
function unsavedInkItems(payload) {
  const described = describeUnsavedWrite(IPC.saveDrawing, [payload])
  if (!described) return []
  if (payload.apart !== true) return [withInkBase(described)]
  const { text } = inkVersions.noteOf(payload.inkBase) ?? {}
  return [{ ...described, base: unsavedWork.APART, why: apartReason(payload.why) }, ...(text === undefined ? [] : [{ kind: 'text', key: `text\0${described.path}\0${payload.pageKey}`, path: described.path, data: { content: text }, context: true }])]
}
/** The same for pages beside a PDF: with the pages they were drawn on, unless another PDF has the name. */
function unsavedSideItem(pages) {
  const item = describeUnsavedWrite(IPC.writePdfSidePages, [pages?.path, pages?.source, pages?.known])
  if (!item || typeof item.path !== 'string' || item.data.known === undefined) return null
  return pages.apart === true ? { ...item, key: `${item.key}\0${pages.pageKey}`, data: { source: item.data.source }, base: unsavedWork.APART, why: apartReason(pages.why) } : item
}

/**
 * The drive can go away between the look at the vault and the write, which then lands in the empty folder at its mount point.
 * Such a save did not happen: the window keeps the text as unsaved and saves it again when the vault is back.
 */
async function assertSavedInVault(channel, args, vault) {
  if (!vault || (channel !== SYNC_CHANNELS.write && !describeUnsavedWrite(channel, args))) return
  if (typeof args[0] === 'string' && args[0].startsWith('external:')) return
  if (!await rootIsThere(vault, vault === currentVaultPath ? vaultRootIdentity : null)) throw awayError(vault)
}

const vaultIsReachable = async () => Boolean(currentVaultPath) && await rootIsThere(currentVaultPath, vaultRootIdentity)
/** The same within a moment: a hanging network drive counts as not reachable instead of holding up the answer. */
const vaultAnswers = () => Promise.race([vaultIsReachable(), new Promise((resolve) => setTimeout(() => resolve(false), 1_500))])

/**
 * Everything that is not on disk: what the window reported (its unsaved text, stories, ink it could not even send) plus the
 * writes that failed or still run. `hung`: the window no longer answers. Then every failed write counts, and `report` is
 * the last text it handed over, if any. `only`: the window that closes by itself; the main window speaks for both.
 */
function collectUnsaved(report, { hung = false, only } = {}) {
  const items = new Map()
  for (const item of writeCapture.items({ hung, only })) {
    // The window knows which text is really unsaved; a save of the statistics alone is not worth a question.
    if (item.kind === 'text' && (!hung || item.statisticsOnly)) continue
    items.set(item.key, item.kind === 'worksheet' && !item.path ? { ...item, path: report?.activePath ?? '' }
      : item.kind === 'ink' ? item.error?.message.includes(ANOTHER_NOTE) ? { ...item, base: unsavedWork.APART, why: 'replaced' } : withInkBase(item) : item)
  }
  for (const note of Array.isArray(report?.notes) ? report.notes : []) {
    if (typeof note?.path !== 'string' || typeof note.content !== 'string') continue
    const context = note.unsaved !== true
    if (context && ![...items.values()].some((item) => item.path === note.path)) continue
    const failed = writeCapture.items().find((item) => item.kind === 'text' && item.path === note.path)
    items.set(`text\0${note.path}`, { kind: 'text', key: `text\0${note.path}`, path: note.path, data: { content: stripFamdPayload(note.content) }, base: typeof note.base === 'string' ? stripFamdPayload(note.base) : undefined, error: failed?.error ?? null, ...(context ? { context: true } : {}) })
  }
  for (const payload of [report, only ? null : bookReport].flatMap((from) => (Array.isArray(from?.ink) ? from.ink : []))) {
    const [item, ...along] = unsavedInkItems(payload)
    if (!item) continue
    for (const covered of item.covers ?? []) items.delete(covered)
    const apart = payload.apart === true
    if (!apart && inkVersions.isOwn(payload.inkBase) && unsavedWork.isSavedInk(item)) continue
    // Strokes drawn while a save hangs are only in the window's page.
    const known = items.get(item.key)
    if (apart || !known || unsavedWork.isLaterInk(item, known)) items.set(item.key, { ...item, error: known?.error ?? null })
    for (const one of along) items.set(one.key, one)
  }
  // The window knows all pages beside a PDF that wait, a failed write only its own.
  const beside = new Map()
  for (const pages of Array.isArray(report?.sidePages) ? report.sidePages : []) {
    const item = unsavedSideItem(pages)
    if (!item) continue
    const earlier = pages.apart === true ? undefined : beside.get(item.key)
    beside.set(item.key, { ...item, data: earlier ? unsavedWork.joinSidePages(earlier.data, item.data) : item.data, error: items.get(item.key)?.error ?? null })
  }
  for (const [key, item] of beside) items.set(key, item)
  for (const file of Array.isArray(report?.stories) ? report.stories : []) {
    const item = describeUnsavedWrite(IPC.storyWrite, [file?.path, file?.content])
    if (item) items.set(item.key, { ...item, error: items.get(item.key)?.error ?? null })
  }
  return [...items.values()]
}

const unsavedTitle = (itemPath) => {
  const story = /^(.+?\.story)(?:\/|$)/iu.exec(itemPath)?.[1]
  return splitName((story ?? itemPath).split('/').pop() ?? itemPath).stem
}

/** Stores the unsaved work and describes it for the dialog. Null when there is nothing to ask about. */
async function describeUnsavedClose(report, packFailures = [], only = undefined) {
  const items = collectUnsaved(report, { only })
  const stored = unsavedStore.save({ vaultPath: currentVaultPath, items, owner: only })
  const vaultReachable = await vaultAnswers()
  const notes = new Map()
  const add = (itemPath, reason, message = '') => {
    const key = /^(.+?\.story)\//iu.exec(itemPath)?.[1] ?? itemPath
    const known = notes.get(key)
    // One line per note; a concrete reason wins over "still saving".
    if (known && (known.reason !== 'slow' || reason === 'slow')) return
    notes.set(key, { path: key, title: unsavedTitle(key), reason, ...(message ? { message } : {}) })
  }
  for (const item of items) if (!item.context) add(item.path, item.why ?? unsavedWork.failureReason(item.error, { vaultReachable }))
  for (const failure of Array.isArray(report?.failed) ? report.failed : []) {
    if (typeof failure?.path === 'string') add(failure.path, unsavedWork.failureReason(new Error(String(failure.message ?? '')), { vaultReachable }), String(failure.message ?? '').slice(0, 400))
  }
  for (const failure of packFailures) add(failure.path, unsavedWork.failureReason(new Error(failure.error), { vaultReachable }))
  const settings = report?.settings === true
  if (!notes.size && !settings) return null
  // A dialog naming a reason nobody can act on ("still saving") is better than none, but a missing item kept nowhere is said so.
  const keeps = items.some((item) => !item.context)
  return { notes: [...notes.values()], settings, stored: keeps ? stored : packFailures.length > 0, exportable: keeps, vaultPath: currentVaultPath, vaultReachable }
}

/** The window shows the dialog now: no watchdog meanwhile, and the window comes to the front so that the question is seen. */
function closeDialogOpened(win) {
  if (win === mainWindow) {
    if (updateRestartRequestedAt > 0) closeDialogRestart = true
    closeDialogOpen = true
    invalidateCloseWarningState()
  } else if (popoutCloseTimer) {
    clearTimeout(popoutCloseTimer)
    popoutCloseTimer = null
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** The work stays in the store for the next start; this session's later saves no longer touch it. `only`: that of this window. */
function keepUnsavedForNextStart(only) {
  unsavedStore.sealSession(only)
  writeCapture.disarm()
}

/**
 * While the sync brings a file of the name, the handwriting of a PDF is not shown. That does not mean it has none: strokes that go back
 * wait for that file, and stay stored for the next time when it takes longer than `waitMs`.
 */
async function inkIsSettled(notePath, waitMs) {
  for (const until = Date.now() + waitMs; ;) {
    const asked = await inkSideOf(notePath)
    if (!asked?.entry.pending || asked.row.show !== 'none') return
    if (Date.now() >= until) throw unsureNoteError(path.basename(notePath), 'NOTE_WAITS')
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

/** Reads and writes for putting recovered notes back: the same handlers the window uses, so every rule of a save applies. */
function unsavedRestoreIo({ waitMs = 0 } = {}) {
  const call = (channel, ...args) => ipcListeners.get(channel)({}, ...args)
  const day = new Date()
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  const textPath = (notePath) => noteMarkdownSourcePath(notePath)
  return {
    copyName: (stem) => `${stem} (${localizeText('wiederhergestellt', currentUiLanguage())} ${date})`,
    noteExists: (notePath) => (externalMarkdown().lookup(notePath) ? externalMarkdown().exists(externalMarkdown().lookup(notePath)) : resolveVaultPath(notePath, { expected: 'file' }).then(() => true, () => false)),
    readText: (notePath) => call(IPC.readFile, textPath(notePath)),
    writeText: (notePath, text) => call(IPC.writeFile, textPath(notePath), text),
    readInk: async (notePath) => {
      await inkIsSettled(notePath, waitMs)
      return call(IPC.readFamdInk, notePath)
    },
    saveInk: (payload) => call(IPC.saveDrawing, payload),
    noteFacts,
    readInkRecord: async (id) => {
      const { title, drawingJson } = await call(IPC.readDrawing, id)
      return { title, drawingJson }
    },
    readSidePages: (notePath) => call(IPC.readPdfSidePages, notePath),
    writeSidePages: (notePath, source, known) => call(IPC.writePdfSidePages, notePath, source, known),
    mergeTextFields: (notePath, ops) => call(IPC.mergeNoteTextFields, notePath, ops),
    createNote: async (parent, name) => (await call(IPC.createNote, parent, name)).relativePath,
    readPdf: readUnsavedPdf,
    createPdf: async (parentPath, name, bytes) => (await call(IPC.createPdfNoteFromBytes, { parentPath, name, bytes })).relativePath,
    copyPdfFrame: async (from, to) => {
      const { frame } = await call(IPC.resolvePdfFrame, from)
      await call(IPC.resolvePdfFrame, to, frame)
    },
    readWorksheet: async (id) => call(IPC.readWorksheet, id),
    saveWorksheet: (document) => call(IPC.saveWorksheet, document),
  }
}

async function readUnsavedPdf(notePath) {
  const { target } = await resolveVaultPath(notePath, { expected: 'file' })
  return readRegularFileNoFollow(target, WORKSHEET_FORMATS.get('.pdf').maxBytes)
}

/** "Save a copy": the user picks a folder; resolves to it, or null when the choice was cancelled. */
async function exportUnsaved(win, items) {
  const result = await dialog.showOpenDialog(win, localizedDialog({
    title: 'Ordner für die Kopie auswählen',
    buttonLabel: 'Hier speichern',
    defaultPath: app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  }))
  if (result.canceled || result.filePaths.length !== 1) return null
  const stamp = new Date()
  const two = (value) => String(value).padStart(2, '0')
  const directory = await unsavedWork.exportBatch(items, result.filePaths[0], {
    folderName: `FaNotes ${stamp.getFullYear()}-${two(stamp.getMonth() + 1)}-${two(stamp.getDate())} ${two(stamp.getHours())}.${two(stamp.getMinutes())}`,
    serializeFamd,
    stripPayload: stripFamdPayload,
    // A PDF on a drive that hangs must not hang the copy of everything else.
    readPdf: (notePath) => Promise.race([readUnsavedPdf(notePath), new Promise((_resolve, reject) => setTimeout(() => reject(new Error('ETIMEDOUT')), 5_000))]),
  })
  return { directory }
}

function registerUnsavedHandlers() {
  const senderWindow = (event) => BrowserWindow.fromWebContents(event.sender)

  // Saving failed (or takes long) while a window closes. Stored first, asked afterwards: the answer describes the dialog.
  handle(IPC.unsavedReport, async (event, report) => {
    const win = senderWindow(event)
    if (!isPlainObject(report) || !win) return null
    if (report.stage === 'saving') {
      // Saves that still run, or text of a paused tab: kept in memory for the case that the window hangs.
      if (win === mainWindow) {
        closeSnapshot = report
        // A slow insertion can still be handing strokes to the new board. Keep the native choice to wait or quit.
        if (report.waitingForInsert === true && closeFallbackTimer && !sessionEnding) {
          clearTimeout(closeFallbackTimer)
          closeFallbackTimer = null
          scheduleCloseWarning(60_000)
        }
      }
      return null
    }
    // The main window is closing and asked its pop-out to save: what failed is captured and asked about once, there.
    if (report.quiet === true) { bookReport = report; popoutFlushed?.(); return null }
    const only = windowOf(event.sender) === BOOK_WINDOW ? BOOK_WINDOW : undefined
    lastUnsavedReport = report
    const summary = await describeUnsavedClose(report, [], only)
    if (sessionEnding) { finishSessionEnd({ stored: true }); return null }
    if (summary) closeDialogOpened(win)
    return summary
  })

  // Everything the window knows of is saved. The archives of open .fanote notes and what a pop-out could not save remain.
  handle(IPC.closeCheck, async (event) => {
    const win = senderWindow(event)
    const results = await packFanoteSessions('quit', sessionEnding ? SESSION_END_PACK_MS : undefined)
    if (sessionEnding) {
      if (bookReport?.ink?.length) { await describeUnsavedClose({ notes: [] }); finishSessionEnd({ stored: true }) }
      return null
    }
    // A write that is still on its way (an autosave of the pop-out) is not a failure yet.
    await writeCapture.idle()
    const packFailures = results.filter((item) => item.error).map((item) => ({ path: fanoteArchiveIdentity(currentVaultPath, item.archivePath) ?? path.basename(item.archivePath), error: item.error }))
    const summary = packFailures.length || bookReport?.ink?.length || writeCapture.items().some((item) => item.kind !== 'text') ? await describeUnsavedClose({ notes: [] }, packFailures) : null
    if (summary && win) closeDialogOpened(win)
    return summary
  })

  // One page that waits, at once and not only when the app closes: nothing else has it, and the power can fail. `page` null: it is
  // saved. Answers whether it is stored; the window says so only then.
  handle(IPC.unsavedKeep, async (event, key, page) => {
    if (typeof key !== 'string' || !key) return false
    const side = page && isPlainObject(page.side) ? unsavedSideItem(page.side) : null
    return unsavedStore.keep(key, { vaultPath: currentVaultPath, owner: windowOf(event.sender), items: side ? [side] : isPlainObject(page) ? unsavedInkItems(page) : [] })
  })

  handle(IPC.unsavedExport, async (event, ids) => {
    const wanted = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : unsavedStore.sessionIds(windowOf(event.sender) === BOOK_WINDOW ? BOOK_WINDOW : undefined)
    const stored = wanted.flatMap((id) => unsavedStore.read(id).items)
    // Nothing could be stored (the profile disk is full too): the copy is made from memory.
    const items = stored.length ? stored : Array.isArray(ids) ? [] : collectUnsaved(lastUnsavedReport)
    if (!items.length) throw new Error('Es gibt keine ungespeicherten Änderungen mehr.')
    return exportUnsaved(senderWindow(event) ?? mainWindow, items)
  })

  handle(IPC.unsavedList, async () => {
    const batches = unsavedStore.list()
    if (!batches.length) return []
    // The vault may be the very thing that is missing: the stored work is listed all the same.
    await ensureBootstrap({ allowOnboarding: true }).catch(() => {})
    const reachable = await vaultAnswers()
    const out = []
    for (const batch of batches) {
      const sameVault = batch.vaultPath === currentVaultPath
      if (sameVault && reachable && await unsavedWork.batchIsSettled(batch, unsavedRestoreIo()).catch(() => false)) {
        unsavedStore.remove(batch.id)
        continue
      }
      const paths = [...new Set(batch.items.filter((item) => !item.context).map((item) => /^(.+?\.story)\//iu.exec(item.path)?.[1] ?? item.path))]
      out.push({ id: batch.id, at: batch.at, vaultPath: batch.vaultPath, sameVault, reachable: sameVault && reachable, notes: paths.map((notePath) => ({ path: notePath, title: unsavedTitle(notePath) })) })
    }
    return out
  })

  handle(IPC.unsavedRestore, async (_event, ids) => {
    await ensureBootstrap()
    await assertCurrentVaultRoot()
    const result = { notes: [], stories: [] }
    for (const id of Array.isArray(ids) ? ids : []) {
      const batch = unsavedStore.read(id)
      if (batch.vaultPath !== currentVaultPath) continue
      const restored = await unsavedWork.restoreBatch(batch, unsavedRestoreIo({ waitMs: 20_000 }))
      result.notes.push(...restored.notes)
      result.stories.push(...restored.stories)
      // Story files stay stored until the window reports them merged (unsavedDiscard with their keys).
      unsavedStore.replace(batch, restored.left)
    }
    treeScanCache.bump()
    vaultSearchIndex?.markDirty()
    vaultWatcher?.nudge()
    importWatcher?.nudge()
    return result
  })

  // `keys`: only these items of any batch (merged story files); otherwise whole batches the user does not want.
  handle(IPC.unsavedDiscard, async (_event, request) => {
    const keys = Array.isArray(request?.keys) ? new Set(request.keys) : null
    for (const batch of unsavedStore.list()) {
      if (keys) {
        const left = batch.items.filter((item) => !keys.has(item.key))
        if (batch.vaultPath === currentVaultPath && left.length < batch.items.length) unsavedStore.replace(batch, left)
      } else if (Array.isArray(request?.ids) && request.ids.includes(batch.id)) unsavedStore.remove(batch.id)
    }
    return true
  })
}

/** Lets a pop-out window save before the main window closes; bounded, and what it cannot save is captured here. */
async function flushPopoutBeforeClose() {
  const win = subjectBookWindow
  bookReport = null
  if (!win || win.isDestroyed() || win.webContents.isDestroyed() || closeAllowedWindows.has(win)) return
  await new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); popoutFlushed = null; resolve() }
    const timer = setTimeout(finish, sessionEnding ? 1_000 : POPOUT_FLUSH_MS)
    popoutFlushed = finish
    win.webContents.send(IPC.beforeClose, { quiet: true })
  })
}

/** Asks the main window to save and answer (confirm, report what failed, cancel). */
async function requestMainWindowClose() {
  if (closeDialogOpen) {
    // The question is already on screen; a second click on X does not stack another one.
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    return
  }
  writeCapture.arm()
  scheduleCloseWarning()
  await flushPopoutBeforeClose()
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
  mainWindow.webContents.send(IPC.beforeClose, { sessionEnding })
}

/** Ends the window for good. `kept`: something could not be saved and waits in the store for the next start. */
function closeMainWindowNow({ kept }) {
  if (kept) keepUnsavedForNextStart()
  else { unsavedStore.discardSession(); writeCapture.disarm() }
  closeSnapshot = null
  closeDialogOpen = false
  allowWindowClose = true
  invalidateCloseWarningState()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
}

/**
 * Logoff, shutdown or SIGTERM: save like a normal close, but never ask and never wait for long. What cannot be saved in
 * time goes into the store, and the next start offers it.
 */
function endSession() {
  if (sessionEnding) return
  sessionEnding = true
  closedByOwner = true
  auditAccess.quit()
  quitRequested = true
  // Whatever hangs below (a dead network drive, a helper process): the app is gone before the OS loses patience.
  setTimeout(() => app.exit(0), SESSION_END_EXIT_MS)
  if (!mainWindow || mainWindow.isDestroyed() || allowWindowClose) { app.quit(); return }
  if (closeDialogOpen) { finishSessionEnd({ stored: true }); return }
  invalidateCloseWarningState()
  setTimeout(() => finishSessionEnd({ stored: false }), SESSION_END_SAVE_MS)
  void requestMainWindowClose()
}

/** Stores what is still unsaved and ends the window without asking it again (it may be hung). */
function finishSessionEnd({ stored }) {
  if (!mainWindow || mainWindow.isDestroyed() || allowWindowClose) return
  // A report has stored everything already; without one there are the running and failed writes and the last snapshot.
  if (!stored) unsavedStore.save({ vaultPath: currentVaultPath, items: collectUnsaved(closeSnapshot, { hung: true }) })
  const win = mainWindow
  closeMainWindowNow({ kept: true })
  // A hung renderer never finishes its unload.
  setTimeout(() => { if (!win.isDestroyed()) win.destroy() }, 800)
}

function invalidateCloseWarningState() {
  if (closeFallbackTimer) clearTimeout(closeFallbackTimer)
  if (closeWarningDialogAbortController) closeWarningDialogAbortController.abort()
  closeFallbackTimer = null
  closeWarningDialogOpen = false
  closeWarningDialogAbortController = null
  closeWarningCycle += 1
}

async function showCloseWarning(windowForDialog, cycle) {
  if (
    cycle !== closeWarningCycle ||
    closeWarningDialogOpen ||
    allowWindowClose ||
    !mainWindow ||
    mainWindow !== windowForDialog ||
    windowForDialog.isDestroyed()
  ) {
    return
  }

  closeWarningDialogOpen = true
  const abortController = new AbortController()
  closeWarningDialogAbortController = abortController
  let response = 0
  try {
    const result = await dialog.showMessageBox(windowForDialog, localizedDialog({
      type: 'warning',
      title: 'Speichern dauert länger als erwartet',
      message: 'FaNotes wartet noch darauf, deine Änderungen sicher zu speichern.',
      detail: 'Du kannst weiter warten. Wenn du ohne Speichern beendest, hebt FaNotes auf, was das Fenster schon übergeben hat, und bietet es beim nächsten Start an. Der Rest geht verloren.',
      buttons: ['Weiter warten', 'Ohne Speichern beenden'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: abortController.signal,
    }))
    response = result.response
  } catch (error) {
    if (!abortController.signal.aborted) {
      console.warn('Der Hinweis zum ausstehenden Speichern konnte nicht angezeigt werden:', error?.message ?? error)
    }
  }

  if (closeWarningDialogAbortController === abortController) closeWarningDialogAbortController = null
  if (cycle !== closeWarningCycle) return
  closeWarningDialogOpen = false
  if (
    allowWindowClose ||
    !mainWindow ||
    mainWindow !== windowForDialog ||
    windowForDialog.isDestroyed()
  ) {
    return
  }

  if (response === 1) {
    unsavedStore.save({ vaultPath: currentVaultPath, items: collectUnsaved(closeSnapshot, { hung: true }) })
    closeMainWindowNow({ kept: true })
    // A hung window never finishes its unload.
    setTimeout(() => { if (!windowForDialog.isDestroyed()) windowForDialog.destroy() }, 1_500)
    return
  }

  if (!windowForDialog.webContents.isDestroyed()) {
    windowForDialog.webContents.send(IPC.beforeClose, { sessionEnding })
  }
  scheduleCloseWarning()
}

function scheduleCloseWarning(delay = CLOSE_WARNING_DELAY_MS) {
  if (
    closeFallbackTimer ||
    closeWarningDialogOpen ||
    allowWindowClose ||
    sessionEnding ||
    !mainWindow ||
    mainWindow.isDestroyed()
  ) {
    return
  }

  const windowForDialog = mainWindow
  const cycle = closeWarningCycle
  const timer = setTimeout(() => {
    if (closeFallbackTimer === timer) closeFallbackTimer = null
    void showCloseWarning(windowForDialog, cycle)
  }, delay)
  closeFallbackTimer = timer
}

async function openExternalSafely(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 4096) throw new Error('Ungültiger externer Link.')
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Ungültiger externer Link.')
  }
  // mailto: is accepted by the note link parser, so it must open too (no credentials; the address is the opaque path).
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Nur sichere HTTP(S)-Links ohne Zugangsdaten sind erlaubt.')
  }
  await shell.openExternal(parsed.href, { activate: true })
}

/** Closes the window through the normal save-everything path, then restarts into the staged update. */
function requestUpdateRestart() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  updateRestartRequestedAt = Date.now()
  allowWindowClose = false
  mainWindow.close()
}

function ensureUpdateManager() {
  if (updateManager) return Promise.resolve(updateManager)
  if (!updateManagerPromise) {
    updateManagerPromise = Promise.resolve().then(() => {
      // updater.cjs contains crypto, streaming and delta-installation code.
      // Loading it only after the first interactive frame keeps it completely
      // outside the Linux critical startup path.
      const { createUpdateManager } = require('./updater.cjs')
      updateManager = createUpdateManager({
        app,
        getWindow: () => mainWindow,
        getSettings: () => currentSettings,
        onOutcome: (outcome, reason) => { diagnosticsService()?.recordUpdate(outcome, reason); audit.update(outcome, reason) },
      })
      return updateManager
    }).catch((error) => {
      updateManagerPromise = null
      throw error
    })
  }
  return updateManagerPromise
}

/** <userData>/updates locks shared with the background updater (see update-lock.cjs). */
function desktopUpdateLocks() {
  updateLocks ??= require('./update-lock.cjs').createUpdateLocks(path.join(app.getPath('userData'), 'updates'))
  return updateLocks
}

/** True only for the packaged, installed app started without an isolated profile (QA-019). */
function shouldRegisterProtocolClient() {
  if (!app.isPackaged) return false
  if (process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR) return false
  if (process.env.FANOTES_TEST || process.env.FANOTES_E2E || process.env.FANOTES_USER_DATA_DIR) return false
  if (process.argv.some((arg) => typeof arg === 'string' && arg.startsWith('--user-data-dir'))) return false
  return true
}

/**
 * Background updates need a stable program path for the OS scheduler: the
 * per-user NSIS installation on Windows, the AppImage on Linux. A portable
 * .exe (often on a USB stick) and development runs update only while open.
 */
function backgroundUpdateTarget(manager) {
  if (!manager?.isSupported() || !app.isPackaged) return null
  if (process.platform === 'win32' && manager.installationKind === 'windows-installer') return { executable: process.execPath }
  const appImage = process.env.APPIMAGE
  if (process.platform === 'linux' && typeof appImage === 'string' && path.isAbsolute(appImage)) return { appImage }
  return null
}

async function readBackgroundStatus() {
  const { readStatus } = require('./background-update.cjs')
  return readStatus(path.join(app.getPath('userData'), 'updates'))
}

/** Registers, refreshes or removes the Scheduled Task / systemd timer to match the setting. */
function syncBackgroundUpdates(manager) {
  const run = async () => {
    const target = backgroundUpdateTarget(manager)
    if (!target) {
      // Development and portable builds neither register nor remove: the
      // installed copy of the same user owns the registration.
      manager.setBackgroundInfo({ supported: false, enabled: false, registered: false, scheduler: null, registrationError: null, lastRunAt: null, lastCheckAt: null, lastResult: null, lastMessage: null })
      return
    }
    const enabled = Boolean(currentSettings.backgroundUpdates && currentSettings.autoCheckUpdates)
    const { createUpdateScheduler } = require('./update-scheduler.cjs')
    const scheduler = createUpdateScheduler({
      platform: process.platform,
      env: process.env,
      homeDir: app.getPath('home'),
      updaterRoot: path.join(app.getPath('userData'), 'updates'),
      executable: target.executable ?? null,
      appImage: target.appImage ?? null,
    })
    const registration = await scheduler.sync(enabled)
    const status = await readBackgroundStatus()
    manager.setBackgroundInfo({
      supported: true,
      enabled,
      registered: Boolean(registration.registered),
      scheduler: registration.kind ?? null,
      registrationError: registration.error ?? null,
      lastRunAt: status.lastRunAt ?? null,
      lastCheckAt: status.lastCheckAt ?? null,
      lastResult: status.checkResult ?? null,
      lastMessage: status.checkMessage ?? null,
    })
  }
  // One sync at a time; a toggle during a sync queues one more.
  backgroundSchedulerSync = (backgroundSchedulerSync ?? Promise.resolve()).then(run, run)
    .catch((error) => console.warn('FaNotes-Hintergrund-Updates konnten nicht eingerichtet werden:', error?.message ?? error))
  return backgroundSchedulerSync
}

/**
 * Marks this app as running (the background updater then only stages) and,
 * if a background install is swapping files right now, waits for it and
 * starts the installed version instead of the half-replaced one.
 */
async function coordinateWithBackgroundUpdater() {
  if (!['linux', 'win32'].includes(process.platform)) return
  try {
    const locks = desktopUpdateLocks()
    locks.markAppRunning({ version: app.getVersion() })
    const waited = await require('./update-lock.cjs').waitForInstallToFinish(locks)
    if (!waited) return
    let result = null
    try {
      result = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'updates', 'install-result.json'), 'utf8').replace(/^\uFEFF/u, ''))
    } catch {
      result = null
    }
    if (result?.ok !== true || typeof result.version !== 'string' || result.version === app.getVersion()) return
    locks.clearAppRunning()
    // With the files this start was asked to open: nothing has opened them yet.
    relaunchSelf(app, { keepFiles: true })
    app.exit(0)
    // The exit is not immediate: no window may open meanwhile.
    await new Promise(() => {})
  } catch (error) {
    console.warn('FaNotes konnte sich nicht mit dem Hintergrund-Updater abstimmen:', error?.message ?? error)
  }
}

/** Tells the install helper, which still watches this start, that the window is there. */
function noteStartAfterUpdate() {
  if (process.platform !== 'linux' || !require('./update-lock.cjs').startedByUpdate()) return
  try { desktopUpdateLocks().markStartedAfterUpdate({ version: app.getVersion() }) } catch { /* the helper then judges by the running time alone */ }
}

async function reportAnonymousDesktopAppOpen() {
  if (testRun || !app.isPackaged || !['linux', 'win32'].includes(process.platform)) return
  // The anonymous launch counter is a usage statistic: it follows the "Daten senden" switches.
  if (!diagnostics.policyFromSettings(currentSettings).usage || !diagnostics.mayReport(currentSettings)) return
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  timeout.unref?.()
  try {
    await fetch('https://fanotes.fasrv.ch/api/v1/analytics/event', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `FaNotes/${app.getVersion()} ${process.platform === 'win32' ? 'Windows' : 'Linux'} anonymous launch counter`,
      },
      body: JSON.stringify({
        type: 'desktop_app_open',
        platform: process.platform === 'win32' ? 'windows' : 'linux',
        version: app.getVersion(),
      }),
      redirect: 'error',
      signal: controller.signal,
    })
  } catch {
    // Statistics must never delay startup or surface a network error to users.
  } finally {
    clearTimeout(timeout)
  }
}

function schedulePostStartupWork() {
  if (['linux', 'win32'].includes(process.platform)) {
    const timer = setTimeout(() => { void assertCurrentVaultRoot().then(root => require('./handwriting-learning.cjs').request(root, app.getPath('userData'), 'scan')).catch(() => {}) }, 12000)
    timer.unref()
  }
  if (postStartupWorkStarted) return
  postStartupWorkStarted = true

  const analyticsTimer = setTimeout(() => { void reportAnonymousDesktopAppOpen() }, 45_000)
  analyticsTimer.unref?.()

  // Start the updater soon after the first frame so a finished background
  // download from the previous session can install before the user settles in.
  // Still deferred enough to stay outside the critical Linux cold-start path.
  const updaterTimer = setTimeout(() => {
    void startupPreparationPromise
      .then(() => readConfig())
      .then(() => ensureUpdateManager())
      .then(async (manager) => {
        await manager.start()
        void syncBackgroundUpdates(manager)
        if (!currentSettings.installUpdatesOnQuit || !currentSettings.autoCheckUpdates) return
        // Only a package that was already staged and verified restarts the app
        // here; a fresh download waits for the next quit. The restart saves
        // open work first, like every other close.
        const launch = await manager.applyPendingInstallOnLaunch({ prepare: false })
        if (launch?.ready) requestUpdateRestart()
      })
      .catch((error) => console.warn('FaNotes-Auto-Updater konnte nicht gestartet werden:', error?.message ?? error))
  }, 5_000)
  updaterTimer.unref?.()

  // Updating the untouched legacy welcome note is maintenance, not a
  // prerequisite for opening the editor. Keep its NAS reads outside the
  // interactive startup window.
  const welcomeUpgradeTimer = setTimeout(() => {
    void upgradeWelcomeNoteIfUntouched(currentVaultPath, currentVaultGeneration)
  }, 70_000)
  welcomeUpgradeTimer.unref?.()
}

function registerIpcHandlers() {
  handle(IPC.handwritingLearning, async (_event, op = 'snapshot', value) => {
    if (!['linux', 'win32'].includes(process.platform)) return null
    if (!['snapshot', 'scan', 'enabled', 'templates', 'retrieve'].includes(op)) throw new Error('Invalid learning operation')
    if (op === 'retrieve' && (typeof value?.text !== 'string' || value.text.length > 8000)) throw new Error('Invalid handwriting text query')
    if (op === 'templates' && (!Array.isArray(value) || JSON.stringify(value).length > 12 * 1024 * 1024)) throw new Error('Training library is too large')
    const root = await assertCurrentVaultRoot()
    return require('./handwriting-learning.cjs').request(root, app.getPath('userData'), op, value)
  })
  // The renderer has no clipboard permission (installSecurityPolicy), so the editor's touch menu
  // asks for the same native edit commands that Ctrl+X, Ctrl+C and Ctrl+V run.
  handle(IPC.editCommand, (event, command) => {
    if (command === 'cut') event.sender.cut()
    else if (command === 'copy') event.sender.copy()
    else if (command === 'paste') event.sender.paste()
    else throw new Error('Unbekannter Bearbeitungsbefehl.')
  })
  handle(IPC.bootstrap, async () => {
    const data = await ensureQuickBootstrap()
    return data
  })

  ipcMain.on(IPC.diagnosticsRecord, (event, payload) => {
    if (!isTrustedIpcSender(event)) return
    diagnosticsService()?.recordRenderer(payload)
  })
  ipcMain.on(IPC.auditRecord, (event, payload) => { if (isTrustedIpcSender(event)) audit.fromWindow(payload) })
  ipcMain.on(IPC.auditAnswer, (event, id, text) => {
    if (isTrustedIpcSender(event) && mainWindow && !mainWindow.isDestroyed() && event.senderFrame === mainWindow.webContents.mainFrame) auditLive.fromWindow(id, text)
  })
  handle(IPC.auditJournal, (_event, action) => audit.control(action, (folder) => shell.openPath(folder)))
  // Any window may look and stop. Only the main one may ask for the access, and what it gets is the question to the owner.
  handle(IPC.auditAccess, async (event, action, minutes) => {
    if (action === 'state') return auditAccess.state()
    if (action === 'stop') return auditAccess.stop()
    if (action === 'status') return auditAccess.status()
    if (!['ask', 'open-files', 'clear-files'].includes(action)) throw new TypeError('Unknown action.')
    if (!mainWindow || mainWindow.isDestroyed() || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Nicht vertrauenswürdiger IPC-Aufruf wurde blockiert.')
    if (action === 'clear-files') return auditAccess.clearFiles()
    if (action === 'open-files') { if (await shell.openPath(keptFolder(app.getPath('userData')))) throw new Error('Der Ordner ließ sich nicht öffnen.'); return undefined }
    try { await auditAccess.begin(minutes) } catch (error) { return { ...await auditAccess.status(), failed: typeof error?.code === 'string' && /^[a-z-]{1,20}$/u.test(error.code) ? error.code : 'error' } }
    return auditAccess.status()
  })
  handle(IPC.diagnosticsStatus, async () => { await ensureBootstrap(); return diagnosticsService()?.status() ?? null })
  handle(IPC.diagnosticsPreview, async () => { await ensureBootstrap(); return diagnosticsService()?.preview() ?? null })
  handle(IPC.diagnosticsResetId, async () => diagnosticsService()?.resetInstallId() ?? '')
  handle(IPC.diagnosticsDeleteRemote, async () => diagnosticsService()?.deleteRemote((url) => net.fetch(url, { method: 'DELETE', redirect: 'error', cache: 'no-store', credentials: 'omit' })) ?? false)

  // A link that started FaNotes waits here until the renderer asks, so a late listener does not miss it.
  handle(IPC.shareOpenPending, (event) => {
    if (!isTrustedIpcSender(event)) return ''
    // From now on the renderer listens, so later links are pushed to it directly.
    shareOpenListening = true
    const id = pendingShareOpenId
    pendingShareOpenId = ''
    return id
  })

  // System search: the renderer's document index pushes changed notes; the sidecars follow.
  handle(IPC.osSearchSync, async (_event, payload) => {
    await ensureBootstrap()
    return osSearch().sync(payload, currentSettings, currentVaultPath)
  })
  handle(IPC.osSearchSetup, async () => {
    await ensureBootstrap()
    return osSearch().setup()
  })
  handle(IPC.getOsSearchStatus, async () => {
    await ensureBootstrap()
    return osSearch().status(currentSettings, currentVaultPath)
  })
  // A note link that started FaNotes waits here until the renderer asks.
  handle(IPC.noteOpenPending, (event) => {
    if (!isTrustedIpcSender(event)) return []
    noteOpenListening = true
    return takePendingNoteOpenPaths()
  })
  // "Notizdatei öffnen": one or several .fanote files, each in its own tab (outside the vault each is offered for import or viewing).
  handle(IPC.pickFanoteFiles, async (event) => {
    if (!isTrustedIpcSender(event)) return 0
    await ensureBootstrap()
    // Test harness only: the files the native dialog would return (path-delimited), since Xvfb has no one to click it.
    const scripted = process.env.FANOTES_TEST_PICK_FILES
    const picked = scripted
      ? { canceled: false, filePaths: scripted.split(path.delimiter).filter(Boolean) }
      : await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'FaNotes-Notizen öffnen',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'FaNotes-Notizen', extensions: ['fanote'] }, { name: 'Markdown', extensions: ['md', 'markdown'] }],
    }))
    if (picked.canceled) return 0
    const files = picked.filePaths.filter((file) => path.isAbsolute(file)).slice(0, 16)
    for (const file of files) {
      if (require('./external-md.cjs').isMarkdownName(file)) await handleMarkdownLaunch(file)
      else await handleFanoteLaunch(file, { showContents: false })
    }
    return files.length
  })
  // .fanote files dropped on the window: the renderer sends the paths it got from the files.
  handle(IPC.openFanotePaths, async (event, paths) => {
    if (!isTrustedIpcSender(event)) return 0
    if (!Array.isArray(paths)) return 0
    await ensureBootstrap()
    const absolute = paths.filter((entry) => typeof entry === 'string' && path.isAbsolute(entry))
    const launch = fanoteOpen().parseLaunchArguments(absolute, { cwd: '' })
    for (const file of launch.open) await handleFanoteLaunch(file, { showContents: false })
    // Markdown files dropped on the window open in place (or as their vault note), they are not imported.
    const markdown = require('./external-md.cjs').parseMarkdownLaunchArguments(absolute, { cwd: '' })
    for (const file of markdown) await handleMarkdownLaunch(file)
    return launch.open.length + markdown.length
  })

  ipcMain.on(IPC.rendererReady, (event) => {
    if (!isTrustedIpcSender(event)) return
    if (!startupMeasured) {
      startupMeasured = true
      testDiag('start-phases', JSON.stringify({ ...startPhases, shell: process.uptime() * 1000 }))
      const service = diagnosticsService()
      if (service?.policy().perf) service.recordStartup(process.uptime() * 1000, startPhases, service.startKind(Math.round((Date.now() - os.uptime() * 1000) / 60_000) * 60_000, app.getVersion()))
    }
    schedulePostStartupWork()
    deliverShareOpen()
  })

  handle(IPC.completeOnboarding, async (_event, rawSelection) => {
    const selectedNames = validateStarterSubjectSelection(rawSelection)
    await ensureBootstrap({ allowOnboarding: true })

    return queueConfigMutation(async () => {
      if (!currentOnboardingRequired) return bootstrapData()

      const root = await assertCurrentVaultRoot()
      const vaultGeneration = currentVaultGeneration
      const language = currentUiLanguage()
      const selected = new Set(selectedNames)
      const localizedSubjects = starterFoldersForLanguage(language)
      const folders = [
        ...requiredStarterFoldersForLanguage(language),
        ...localizedSubjects.filter(({ name }) => selected.has(name)),
      ]

      for (const { name } of folders) {
        assertVaultWriteContext(root, vaultGeneration)
        await ensureStarterFolder(root, name)
      }

      assertVaultWriteContext(root, vaultGeneration)
      const colors = await readFolderColors(root)
      for (const { name, color } of folders) colors.set(name, color)
      await writeFolderColors(root, colors)
      assertVaultWriteContext(root, vaultGeneration)

      // Both writes are atomic. If the process exits between them, repeating
      // the setup is safe because prepared folders are verified and reused.
      await writeOnboardingStatus(root, 'complete')
      if (language === 'en') {
        currentSettings = {
          ...currentSettings,
          defaultFolder: currentSettings.defaultFolder === 'Eingang' ? 'Inbox' : currentSettings.defaultFolder,
          recognitionLanguage: currentSettings.recognitionLanguage === 'de' ? 'en' : currentSettings.recognitionLanguage,
        }
      }
      await persistConfig({
        vaultPath: root,
        settings: currentSettings,
        onboardingCompleted: true,
      })
      assertVaultWriteContext(root, vaultGeneration)
      currentOnboardingRequired = false
      return bootstrapData()
    })
  })

  handle(IPC.selectVault, async () => {
    await ensureQuickBootstrap()
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'FaNotes-Vault auswählen',
      defaultPath: validatedVaultGeneration === currentVaultGeneration ? currentVaultPath : app.getPath('documents'),
      buttonLabel: 'Als Vault verwenden',
      properties: ['openDirectory', 'createDirectory'],
    }))
    if (result.canceled || result.filePaths.length !== 1) return null
    const selectedVaultPath = result.filePaths[0]

    return queueConfigMutation(async () => {
      const previousVaultPath = currentVaultPath
      const previousVaultGeneration = currentVaultGeneration
      const previousSettings = { ...currentSettings }
      const previousOnboardingRequired = currentOnboardingRequired
      let configPointsToCandidate = false

      try {
        const validatedVaultPath = await validateVaultRoot(selectedVaultPath)
        // The onboarding flag lives in the vault, not in the previous profile.
        // Copying the old flag would skip setup on a pending vault, or create
        // starter folders in a vault that was already set up.
        const onboardingRequired = onboardingRequiredFromVaultStatus(await readOnboardingStatus(validatedVaultPath))
        // Persist the complete candidate snapshot first. Main-process state is
        // committed only after the atomic config write succeeds, so renderer
        // and main can never observe a half-applied vault switch.
        // The old vault keeps its exclusion lists; the new vault brings its own (empty when it never had any).
        vaultExclusions = vaultExclusionLists.recordFor(vaultExclusions, previousVaultPath, previousSettings)
        const candidateSettings = vaultExclusionLists.applyFor(vaultExclusions, validatedVaultPath, previousSettings)
        await persistConfig({
          vaultPath: validatedVaultPath,
          settings: candidateSettings,
          onboardingCompleted: !onboardingRequired,
        })
        configPointsToCandidate = true
        setCurrentVaultPath(validatedVaultPath, { reopened: true })
        markCurrentVaultValidated()
        currentSettings = candidateSettings
        currentOnboardingRequired = onboardingRequired
        return bootstrapData()
      } catch (error) {
        currentVaultPath = previousVaultPath
        if (previousVaultPath) lastKnownVaultPath = previousVaultPath
        currentVaultGeneration = previousVaultGeneration
        currentSettings = previousSettings
        currentOnboardingRequired = previousOnboardingRequired
        // The config already named the new vault: put the old one back, or the next start opens a vault this
        // session never switched to.
        if (configPointsToCandidate) {
          await persistConfig({
            vaultPath: previousVaultPath,
            settings: previousSettings,
            onboardingCompleted: !previousOnboardingRequired,
          }).catch(() => {})
        }
        throw error
      }
    })
  })

  handle(IPC.getCachedTree, async () => {
    const { vaultPath } = await ensureQuickBootstrap()
    // This cache lives in Electron's local userData profile and is keyed by
    // the configured absolute vault path. It contains metadata only; actual
    // note I/O below still performs the full vault validation.
    return readTreeCache(vaultPath)
  })

  handle(IPC.getFastTree, async () => {
    const { vaultPath } = await ensureBootstrap()
    const root = await assertCurrentVaultRoot()
    if (vaultPath !== root) throw new Error('Der Vault wurde während des Ladens verändert.')
    const epoch = treeCacheEpoch(root)
    const folderColors = await readFolderColors(root)
    const entries = applyFormerPaths(applyFileColors(await readFastTreeDirectory(root, root, 0, folderColors), await readFileColorsForTree(root)), await readFormerPaths(root))
    setImmediate(() => { writeTreeCache(root, entries, epoch) })
    ensureVaultWatch(root)
    return entries
  })

  handle(IPC.getTree, async (_event, options) => {
    const { vaultPath } = await ensureBootstrap()
    const root = await assertCurrentVaultRoot()
    if (vaultPath !== root) throw new Error('Der Vault wurde während des Ladens verändert.')
    // The root was read for its identity before the window hears what is in it (it writes a first note into an empty one).
    await vaultRootRecording
    // Only the refresh that answers a watcher event may reuse its walk (once, and only while fresh).
    // `fresh`: the window found a listed file missing; no earlier walk may answer this one.
    const fresh = options?.fresh === true
    const reusable = fresh ? null : treeScanCache.take(root, { fromWatcher: options?.fromWatcher === true })
    // After a move or deletion no list is stored: this one is from after it, or it would not be offered.
    const keep = (entries) => { if (treeCacheWriter.isEmpty(treeCachePath(root))) writeTreeCache(root, entries); return entries }
    if (reusable) return keep(reusable)
    // The watcher knows of no change and no own change happened since the last full walk: that walk, kept current by
    // the watcher's folder passes, is the tree (the document search asks for it after every save).
    if (!fresh && vaultWatcher && vaultWatcherRoot === root && vaultWatcher.isSettled()) {
      const live = treeScanCache.liveTree(root)
      if (live) return keep(live)
    }
    const generation = treeScanCache.begin()
    const epoch = treeCacheEpoch(root)
    const folderColors = await readFolderColors(root)
    const entries = applyFormerPaths(applyFileColors(await readTreeDirectory(root, root, 0, folderColors), await readFileColorsForTree(root)), await readFormerPaths(root))
    treeScanCache.setLive(generation, root, entries)
    // A drive mounted inside the vault since it was opened is learnt here.
    await innerMounts.remember(root)
    // The verified local cache makes subsequent starts independent of a full
    // NAS/disk traversal. Refreshing it must never delay the live tree result.
    setImmediate(() => { writeTreeCache(root, entries, epoch) })
    ensureVaultWatch(root)
    // What the sidebar shows is the watcher's baseline: a later change back to the earlier state is then a change.
    // Only a tree that is shown: the document search, the statistics and the sharing pages ask too, and a new file they
    // saw first would never be reported to the sidebar.
    if (vaultWatcherRoot === root && (options?.shown === true || options?.fromWatcher === true)) vaultWatcher?.adopt(entries)
    // A change adopted here never reaches the watcher's diff: an open archive copy checks its file now (one lstat
    // each) and reloads if sync or another program replaced it.
    if (fanoteVaultInstance) void fanoteVaultInstance.checkArchives(root).catch(() => {})
    // The first full listing: the note list is complete now.
    markStartPhase('vault')
    return entries
  })

  // An upload that happens by itself asks first which file stands for a shared path (share-source.cjs): facts only, the
  // window decides (shareSource.ts). The answer names the vault it is about.
  handle(IPC.shareSource, async (_event, relativePath, archivePath, held, files, wanted) => {
    await ensureBootstrap()
    const root = await assertCurrentVaultRoot()
    const logical = normalizeRelativePath(relativePath).split(path.sep).join('/')
    const archive = typeof archivePath === 'string' && archivePath ? normalizeRelativePath(archivePath).split(path.sep).join('/') : ''
    const answer = await lookUpShareSource({
      logical, archive, held: typeof held === 'string' && held.length <= 4096 ? held : '', ...(Array.isArray(files) ? { files } : {}), ...(typeof wanted === 'string' ? { wanted } : {}), root, vaultId: vaultIdOf(root),
      locate: (candidate, expected) => resolveVaultPathPhysical(candidate, { expected }),
      openIdentity: (target) => fanoteVault().openIdentity(root, target),
      links: folderLocations.isUnreadableStore(folderLocationStoreNow()) ? null : folderLocationMap(root),
      samePlace: async (place) => (linkedPlaceIdentities.has(place) ? isStillFolder(linkedPlaceIdentities.get(place), place) : undefined),
    })
    if (root !== currentVaultPath) throw new Error('Der Vault wurde gewechselt.')
    return answer
  })

  handle(IPC.entryMissing, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string' || !relativePath) return false
    let logical
    try { logical = normalizeRelativePath(relativePath).split(path.sep).join('/') } catch { return false }
    return entryStaysMissing(logical, () => resolveVaultEntry(logical).then(() => false, (error) => error?.code === 'ENOENT'))
  })

  handle(IPC.readFile, async (_event, relativePath) => {
    // A Markdown file outside the vault (external-md.cjs): read as it is, nothing is written.
    const outside = externalMarkdown().lookup(relativePath)
    if (outside) return externalMarkdownRead(outside)
    await ensureBootstrap()
    assertMarkdownPath(relativePath)
    // `X.famd` beside `X.pdf` is asked for as the PDF's text: a note's or an unclear one is not shown there.
    if (/\.famd$/iu.test(relativePath) && await inkIsForeign(normalizeRelativePath(relativePath).split(path.sep).join('/'))) return ''
    try {
      const { target } = await resolveVaultPath(relativePath, { expected: 'file' })
      const buffer = await readRegularFileNoFollow(target, noteByteLimit(relativePath))
      // The app works on LF; writeFile restores the file's own ending.
      return toLf(stripFamdPayload(stripBom(buffer.toString('utf8'))))
    } catch (error) {
      // A PDF without handwriting has no .famd sidecar yet; that is normal and not an error.
      // A missing .famd of a real handwriting note must still throw, so a save cannot recreate it as empty.
      if (error?.code === 'ENOENT' && /\.famd$/iu.test(String(relativePath))) {
        const pdfSibling = String(relativePath).replace(/\.famd$/iu, '.pdf')
        const sibling = await resolveVaultPath(pdfSibling, { expected: 'file' }).then(() => true, () => false)
        if (sibling) return ''
      }
      throw error
    }
  })

  handle(IPC.readNoteTagSources, async (_event, paths) => {
    await ensureBootstrap()
    if (!currentVaultPath || !Array.isArray(paths) || paths.length > 64 || !paths.every((item) => typeof item === 'string')) return []
    return noteTags().sources(currentVaultPath, paths)
  })
  handle(IPC.rememberNoteTags, async (_event, records) => {
    if (!currentVaultPath || !Array.isArray(records) || records.length > 64) return
    await noteTags().remember(currentVaultPath, records)
  })

  handle(IPC.writeFile, (_event, relativePath, content, guard) => {
    // The versions of the text the window's save was made from (fingerprints): the file must hold one of them.
    const expect = expectedVersions(guard)
    const statisticsOnly = guard?.statisticsOnly === true
    // A Markdown file outside the vault: written in place, never copied into the vault (external-md.cjs).
    const outside = externalMarkdown().lookup(relativePath)
    if (outside) return externalMarkdownWrite(outside, content, {})
    // Normalize, validate and enqueue synchronously at IPC-handler entry. This
    // preserves call order even when later realpath/lstat operations resolve
    // with different latency.
    const normalizedRelativePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertMarkdownPath(normalizedRelativePath)
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > noteByteLimit(normalizedRelativePath)) {
      throw new Error('Der Notizinhalt ist ungültig oder zu groß.')
    }

    const requestedVaultPath = currentVaultPath
    const requestedVaultGeneration = currentVaultGeneration
    if (!requestedVaultPath) throw new Error('Der Vault ist noch nicht initialisiert.')

    return queueLogicalFileWrites(
      requestedVaultPath,
      requestedVaultGeneration,
      writtenWith(normalizedRelativePath),
      async () => {
        await ensureBootstrap()
        assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)
        const allowCreateFamd = path.extname(normalizedRelativePath).toLocaleLowerCase('en-US') === '.famd'
        const asked = allowCreateFamd ? await inkSideOf(normalizedRelativePath) : null
        if (asked && asked.row.write !== 'famd') {
          // The PDF of this name has no file of its own: its statistics stay on this device, nothing else is taken.
          const kept = await keepPdfViewStatsLocal(normalizedRelativePath, content)
          if (kept) return kept
          throw blockedInk(asked)
        }
        const { root: resolvedRoot, target } = await resolveVaultPath(normalizedRelativePath, {
          allowMissing: allowCreateFamd,
          expected: 'file',
        })
        if (resolvedRoot !== requestedVaultPath) {
          throw new Error('Die Notiz gehört nicht mehr zum aktiven Vault.')
        }
        assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)

        /** The `.famd` part of this save, once its text is written; null when nothing was. */
        let writeCompanion = null
        let saved = null
        let newInk = false
        const answer = await queueFileWrite(target, () => savingSeenFile(requestedVaultPath, normalizedRelativePath, async () => {
          assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)
          const parent = path.dirname(target)
          const realParent = await fsp.realpath(parent)
          assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)
          const root = await assertCurrentVaultRoot()
          if (root !== requestedVaultPath || (!folderLocations.allowsPhysical(root, realParent, folderLocationMap(root)) && !fanoteVaultInstance?.isWorkPath(target))) {
            throw new Error('Der Zielordner liegt außerhalb des ursprünglichen Vaults.')
          }
          const existing = await fsp.lstat(target).catch((error) => {
            if (allowCreateFamd && error?.code === 'ENOENT') return null
            throw error
          })
          if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
            throw new Error('Die Notiz ist keine sichere reguläre Datei.')
          }
          // Only viewing a PDF (page statistics, no ink, no text) must not create a `.famd` beside it that is then
          // synced and shared (QA D-40): the statistics go to the local store until the first real annotation.
          if (!existing && allowCreateFamd) {
            const kept = await keepPdfViewStatsLocal(normalizedRelativePath, content)
            if (kept) return kept
            // Statistics alone make no note: the file is gone, or has another name by now.
            if (statisticsOnly) throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
          }
          // Saving replaces the file through a temporary file in its folder, which would silently
          // bypass a read-only flag (chmod 444 / the Windows read-only attribute): refuse instead.
          if (existing && (existing.mode & 0o222) === 0) {
            throw Object.assign(new Error('EPERM: Die Datei ist schreibgeschützt.'), { code: 'EPERM' })
          }
          assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)
          // Whose the handwriting beside it is shows in the text it was written with: asked before that text changes.
          await inkIsForeign(normalizedRelativePath)
          const was = (await inkSideOf(normalizedRelativePath))?.entry.notes.find((note) => note.file === path.basename(normalizedRelativePath))?.text
          if (path.extname(normalizedRelativePath).toLocaleLowerCase('en-US') === '.famd') {
            invalidateFamdCompanion(normalizedRelativePath)
          }
          /** The text of the note as this save found it, or as another program has left it since. */
          let textBefore = null
          try {
            const previous = await readRegularFileNoFollow(target, noteByteLimit(normalizedRelativePath))
            textBefore = stripFamdPayload(stripBom(previous.toString('utf8')))
            const extension = path.extname(normalizedRelativePath).toLocaleLowerCase('en-US')
            const companion = extension === '.famd'
              ? undefined
              : await readNoteInkFile(normalizedRelativePath)
            const { losesMuch, recordNoteHistorySnapshot } = require('./note-history.cjs')
            // The text alone: the ink is not in what the window saves.
            const force = losesMuch(stripFamdPayload(stripBom(previous.toString('utf8'))), stripFamdPayload(content))
            await recordNoteHistorySnapshot(requestedVaultPath, normalizedRelativePath, previous.toString('utf8'), { companion, force, ...await textNoteAt(requestedVaultPath, normalizedRelativePath) })
          } catch (error) {
            if (error?.code !== 'ENOENT') {
              console.warn('FaNotes: Verlauf konnte nicht gesichert werden:', error?.message ?? error)
            }
          }
          const isFamdFile = path.extname(normalizedRelativePath).toLocaleLowerCase('en-US') === '.famd'
          // The text files that say the same as this `.famd` does now, before its new text is in it.
          const alike = isFamdFile && existing ? await proseAlike(normalizedRelativePath) : []
          let written
          let unchanged = false
          let sameText = false
          const rewrite = async (since, attempt = 1) => {
            sameText = false
            // Another program wrote the note since it was read, and this save knows nothing of that: its text goes to the history first.
            // A `.famd` holds the ink as well, which is written far more often: only when its text is another one.
            if (attempt > 1 && isFamdFile) {
              const now = stripFamdPayload(stripBom((await readOptionalNoteFile(normalizedRelativePath)) ?? ''))
              if (now.trim() && now !== textBefore && now !== stripFamdPayload(content)) await snapshotNoteHistory(normalizedRelativePath, { force: true, strict: true })
              textBefore = now
            }
            if (attempt > 1 && !isFamdFile) await snapshotNoteHistory(normalizedRelativePath, { force: true, strict: true })
            if (isFamdFile) {
              const markdownBody = stripFamdPayload(content)
              // A large note is rewritten in the famd worker. This thread also
              // forwards pen and key input to the window, so a long rewrite here
              // was a stall on every autosave.
              const size = await statRegularFileNoFollow(target, MAX_FAMD_BYTES)
                .then((info) => info.size)
                .catch((error) => {
                  if (error?.code === 'ENOENT') return 0
                  throw error
                })
              // A guarded save (`expect`) is checked on the text read here for the rewrite: in the worker for a large note.
              // A refusal (NOTE_STALE) from the worker reaches the window with that word in its message.
              const guardOf = expect && existing ? expect : null
              written = size >= FAMD_ASYNC_CHARS
                ? await rewriteFamdTextOffThread(target, markdownBody, MAX_FAMD_BYTES, guardOf)
                : rewriteFamdText(assertHeldVersion(await readOptionalNoteFile(normalizedRelativePath), guardOf, target), markdownBody)
              // An edit nearly always changes the length: a large note is seldom read for this.
              if (existing && size && Buffer.byteLength(written, 'utf8') === size) sameText = (await readRegularFileNoFollow(target, MAX_FAMD_BYTES)).equals(Buffer.from(written, 'utf8'))
              // Written by another program it can say the same in other bytes. Nobody edited it: it gets the statistics, nothing else.
              if (existing && guard?.untouched === true && textBefore !== null && noteTextFingerprint(textBefore) === noteTextFingerprint(stripFamdPayload(content))) sameText = true
            } else {
              const existingMd = existing ? await readOptionalNoteFile(normalizedRelativePath, noteByteLimit(normalizedRelativePath)) : null
              // A large note is composed in the famd worker: line endings and the famd scan took seconds here (QA D-36).
              const guardOf = expect && existing ? expect : null
              // So is one that holds a large page inside.
              written = (existingMd?.length ?? 0) >= FAMD_ASYNC_CHARS || content.length >= FAMD_ASYNC_CHARS
                ? await composeMarkdownOffThread(existingMd, content, guardOf, target, guard?.untouched === true)
                : composeMarkdownSave(assertHeldVersion(existingMd, guardOf, target), content, undefined, guard?.untouched === true)
              sameText = written === existingMd
            }
            // The statistics are not in a `.md`. Written again with a new time, the text would look edited: it would go to the
            // server once more, and the importer would leave the note alone for another 15 s each time.
            unchanged = statisticsOnly && sameText
            // Whatever the window calls it: a save that changes the text is an edit, also one that took in what was typed since.
            if (!unchanged) {
              const info = await atomicWrite(target, written, { encoding: 'utf8', mode: 0o600, keepAttributes: true, ...(since || isFamdFile ? { unchangedSince: since } : {}) })
              if (isFamdFile) inkVersions.sameInk(target, since, info)
              else inkVersions.noteWritten(target, since ?? existing, { file: fileFacts(target, info), ...proseFacts(written) })
              rememberNoteWrite(normalizedRelativePath)
              lastTextSaveAt = Date.now()
            }
          }
          // A guarded save (`expect`) goes back to the window when the file was replaced since; any other one that rewrites the
          // text of a `.famd` starts again, so it never puts back the handwriting it read before.
          if (expect) await rewrite(existing)
          else await rewriteAsRead((withBytes) => famdFileState(target, withBytes), rewrite)
          // A failed companion write has to fail the save. The markdown is
          // already on disk; the renderer stays dirty and writes it again.
          // A page-stats save carries ink:null and must leave the companion
          // handwriting alone. A real ink object (the note-standard upgrade)
          // is the new handwriting and has to replace it.
          const incomingInk = incomingPayload(content)?.ink
          const companionInk = incomingInk && typeof incomingInk === 'object' ? incomingInk : undefined
          writeCompanion = (heldQueueTarget) => writeFamdCompanion(normalizedRelativePath, content, companionInk, {
            held: true,
            heldQueueTarget,
            alike,
            statisticsOnly: unchanged,
            was,
            // Also when a tab is closed or the app quits: those saves carry the statistics of a note nobody typed in.
            unedited: sameText && companionInk === undefined,
            ...(expect && isFamdFile ? { versions: [...expect, heldVersion(written)] } : {}),
            // Handwriting that arrived since the window read it stays, as for a save of the board.
            ...(companionInk && typeof guard?.inkBase === 'string' ? { inkBase: guard.inkBase } : {}),
          })
          if (isFamdFile) await writeCompanion(target)
          newInk = companionInk !== undefined
          saved = await fsp.stat(target)
          return null
        }))
        if (answer) return answer
        // The `.famd` beside the note has a lock of its own, and the sync writes it under that one: without it another device's
        // strokes could land between this save's last look at the file and its rename, and be written away. Taken after the note's
        // (the order of file-write-coordinator.cjs) and after the text is on the disk: text never waits for an ink save that hangs.
        // The note's file is queued as well, so a rename or a delete of the note waits for this part too.
        if (!allowCreateFamd) await queueLogicalFileWrite(requestedVaultPath, requestedVaultGeneration, companionNotePath(normalizedRelativePath, '.famd'), async () => {
          assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)
          const { target: companion } = await noteInkFile(normalizedRelativePath)
          await queueFileWrite(target, () => {
            assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)
            return companion ? queueFileWrite(companion, () => writeCompanion(companion)) : writeCompanion(null)
          })
        }).catch(async (error) => {
          // Another window renamed or deleted the note between the two parts. Its text went along, so nothing failed: the statistics
          // go with the next save. Only handwriting that came with this save has to be reported.
          const gone = await fsp.lstat(target).then(() => false, (missing) => missing?.code === 'ENOENT')
          if (newInk || !gone) throw error
        })
        assertVaultWriteContext(requestedVaultPath, requestedVaultGeneration)
        return { modifiedAt: saved.mtime.toISOString() }
      },
    )
  })

  handle(IPC.convertFamdNotes, async () => {
    await ensureBootstrap()
    const root = await assertCurrentVaultRoot()
    return convertFamdDirectory(root)
  })

  handle(IPC.createNote, async (_event, rawParentPath, rawPreferredName, rawOptions) => {
    await ensureBootstrap()
    const parentPath = typeof rawParentPath === 'string' ? rawParentPath : ''
    const preferredName = typeof rawPreferredName === 'string' && rawPreferredName.trim()
      ? rawPreferredName
      : localizeText('Unbenannte Notiz', currentUiLanguage())
    const normalizedParent = parentPath ? normalizeRelativePath(parentPath, { allowRoot: true }).split(path.sep).join('/') : ''
    const { root, target: parentTarget } = await resolveVaultPath(normalizedParent, {
      allowRoot: true,
      expected: 'directory',
      asContent: true,
    })
    let desiredName = safeEntryName(preferredName, localizeText('Unbenannte Notiz', currentUiLanguage()), windowsEntry)
    const requestedExtension = path.extname(desiredName).toLocaleLowerCase('en-US')
    // As for a rename: only a known suffix is an extension; in "1.2 Kinematik" or "Dr. Meier" the dot belongs to the name.
    if (!TREE_EXTENSIONS.has(requestedExtension)) desiredName += '.md'
    else if (!MARKDOWN_EXTENSIONS.has(requestedExtension)) throw new Error('Der Name einer neuen Notiz darf nicht auf diese Endung enden.')

    const exact = rawOptions?.exact === true
    const noteRoots = folderLocations.contentRoots(folderLocationMap(root), root, normalizedParent)
    if (fanoteFormatEnabled() && await newNoteAsArchiveFor(root, normalizedParent)) {
      // New notes are .fanote archives once the format is on and the vault may hold them (docs/FANOTE_FORMAT.md 11.1;
      // review 2: a local vault or a converted account, never in a share), else legacy files that convert later.
      return createFanoteTextNote(root, parentTarget, noteRoots.mapped ? noteRoots.roots : parentTarget, normalizedParent, desiredName, null, { exact })
    }
    let candidate = await availableName(noteRoots.mapped ? noteRoots.roots : parentTarget, desiredName)
    for (let attempt = 0; attempt < 10000; attempt += 1) {
      if (exact && candidate !== desiredName) throw nameTakenError(desiredName)
      const absolutePath = path.join(parentTarget, candidate)
      if (exceedsWindowsPathBudget(absolutePath)) throw new Error('Der Pfad wird für Windows zu lang. Wähle einen kürzeren Namen oder Ordner.')
      let fileHandle
      let created = false
      try {
        const title = splitName(originalName(candidate)).stem
        fileHandle = await fsp.open(
          absolutePath,
          fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
          0o600,
        )
        created = true
        await fileHandle.writeFile(`# ${title}\n\n`, 'utf8')
        await fileHandle.sync()
        await fileHandle.close()
        fileHandle = null
        const info = await fsp.lstat(absolutePath)
        const entry = folderLocations.assignLogical(entryFromStat(root, absolutePath, info), normalizedParent, candidate)
        try {
          await writeFamdCompanion(entry.relativePath, `# ${title}\n\n`)
        } catch (error) {
          console.warn('FaNotes: .famd-Begleiter zur neuen Notiz fehlte:', error?.message ?? error)
        }
        return { relativePath: entry.relativePath, entry }
      } catch (error) {
        if (fileHandle) await fileHandle.close().catch(() => {})
        if (created) await fsp.rm(absolutePath, { force: true }).catch(() => {})
        if (error?.code !== 'EEXIST') throw error
        candidate = await availableName(noteRoots.mapped ? noteRoots.roots : parentTarget, desiredName)
      }
    }
    throw new Error('Es konnte kein eindeutiger Notizname erzeugt werden.')
  })

  handle(IPC.createFolder, async (_event, parentPath = '', preferredName = localizeText('Neuer Ordner', currentUiLanguage())) => {
    await ensureBootstrap()
    const normalizedParent = typeof parentPath === 'string' && parentPath
      ? normalizeRelativePath(parentPath, { allowRoot: true }).split(path.sep).join('/')
      : ''
    const { root, target: parentTarget } = await resolveVaultPath(normalizedParent, {
      allowRoot: true,
      expected: 'directory',
      asContent: true,
    })
    const desiredName = safeEntryName(preferredName, localizeText('Neuer Ordner', currentUiLanguage()), windowsEntry)
    const folderRoots = folderLocations.contentRoots(folderLocationMap(root), root, normalizedParent)
    let candidate = await availableName(folderRoots.mapped ? folderRoots.roots : parentTarget, desiredName)
    for (let attempt = 0; attempt < 10000; attempt += 1) {
      const absolutePath = path.join(parentTarget, candidate)
      if (exceedsWindowsPathBudget(absolutePath)) throw new Error('Der Pfad wird für Windows zu lang. Wähle einen kürzeren Namen oder Ordner.')
      try {
        await fsp.mkdir(absolutePath, { mode: 0o700 })
        const info = await fsp.lstat(absolutePath)
        const entry = folderLocations.assignLogical(entryFromStat(root, absolutePath, info, []), normalizedParent, candidate)
        return { relativePath: entry.relativePath, entry }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        candidate = await availableName(folderRoots.mapped ? folderRoots.roots : parentTarget, desiredName)
      }
    }
    throw new Error('Es konnte kein eindeutiger Ordnername erzeugt werden.')
  })

  handle(IPC.setFolderColor, async (_event, relativePath, color) => {
    await ensureBootstrap()
    const normalizedRelativePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    if (color !== null && (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color))) {
      throw new Error('Ungültige Ordnerfarbe.')
    }
    const requestedVaultGeneration = currentVaultGeneration
    const { root } = await resolveVaultPath(normalizedRelativePath, { expected: 'directory' })
    await mutateFolderColors(root, requestedVaultGeneration, (colors) => {
      if (color === null) colors.delete(normalizedRelativePath)
      else colors.set(normalizedRelativePath, color.toLowerCase())
    })
    return { color: color?.toLowerCase() ?? null }
  })

  handle(IPC.setFileColor, async (_event, relativePath, color) => {
    await ensureBootstrap()
    const normalizedRelativePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    if (color !== null && (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color))) {
      throw new Error('Ungültige Dokumentfarbe.')
    }
    const requestedVaultGeneration = currentVaultGeneration
    const { root } = await resolveVaultPath(normalizedRelativePath, { expected: 'file' })
    await mutateFileColors(root, requestedVaultGeneration, (colors) => {
      if (color === null) return colors.delete(normalizedRelativePath)
      colors.set(normalizedRelativePath, color.toLowerCase())
      return true
    })
    return { color: color?.toLowerCase() ?? null }
  })

  const storyFile = (relativePath) => {
    const logical = normalizeRelativePath(relativePath).split(path.sep).join('/')
    const match = STORY_FILE.exec(logical)
    if (!match) throw new Error('Nur Dateien in einem .story-Ordner können so gelesen oder geschrieben werden.')
    return { logical, storyRoot: match[1] }
  }

  handle(IPC.storyRead, async (_event, relativePath) => {
    await ensureBootstrap()
    const { logical } = storyFile(relativePath)
    let resolved
    try {
      resolved = await resolveVaultPath(logical, { expected: 'file' })
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
    return (await readRegularFileNoFollow(resolved.target, MAX_STORY_FILE_BYTES)).toString('utf8')
  })

  handle(IPC.storyWrite, async (_event, relativePath, content, guard) => {
    // The versions the window merged its text with: a newer one is not replaced, the window merges again.
    const expect = expectedVersions(guard)
    await ensureBootstrap()
    const { logical, storyRoot } = storyFile(relativePath)
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_STORY_FILE_BYTES) throw new Error('Der Inhalt ist ungültig oder zu gross.')
    if (logical.toLowerCase().endsWith('.json')) JSON.parse(content)
    await resolveVaultPath(storyRoot, { expected: 'directory' })
    const { target } = await resolveVaultPath(logical, { allowMissing: true })
    await makeFolders(path.dirname(target))
    // The folders just created are checked again: no link may lead out of the vault.
    await resolveVaultPath(logical, { allowMissing: true })
    if (!expect) return void await atomicWrite(target, content, { encoding: 'utf8' })
    await queueFileWrite(target, async () => {
      const since = await famdFileState(target)
      if (since && !expect.includes(noteTextFingerprint((await readRegularFileNoFollow(target, MAX_STORY_FILE_BYTES)).toString('utf8')))) throw staleNoteError(target)
      await atomicWrite(target, content, { encoding: 'utf8', unchangedSince: since })
    })
  })

  handle(IPC.storyList, async (_event, storyPath) => {
    await ensureBootstrap()
    const logical = normalizeRelativePath(storyPath).split(path.sep).join('/')
    if (!STORY_FOLDER.test(logical)) throw new Error('Kein .story-Ordner.')
    const { target } = await resolveVaultPath(logical, { expected: 'directory' })
    const out = []
    const walk = async (directory, prefix, depth) => {
      if (depth > 4 || out.length > 20000) return
      for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || hiddenEntry(entry.name)) continue
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) await walk(path.join(directory, entry.name), relative, depth + 1)
        else if (entry.isFile() && /\.(?:json|md)$/iu.test(entry.name)) out.push(relative)
      }
    }
    await walk(target, '', 0)
    return out
  })

  /** The files of a new story, `story.json` last (a story that has it is complete), or null. */
  const storyFilesOf = (value) => {
    if (!isPlainObject(value) || typeof value['story.json'] !== 'string') return null
    const files = Object.entries(value)
    if (files.length > 20_000) throw new Error('Der Inhalt ist ungültig oder zu gross.')
    for (const [file, content] of files) {
      storyFile(`x.story/${file}`)
      if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_STORY_FILE_BYTES) throw new Error('Der Inhalt ist ungültig oder zu gross.')
      if (file.toLowerCase().endsWith('.json')) JSON.parse(content)
    }
    return files.sort(([a], [b]) => Number(a === 'story.json') - Number(b === 'story.json')).map(([file, content]) => [file, new TextEncoder().encode(content)])
  }

  handle(IPC.storyCreate, async (_event, rawParent, rawName, rawFiles) => {
    await ensureBootstrap()
    const parent = typeof rawParent === 'string' && rawParent ? normalizeRelativePath(rawParent, { allowRoot: true }).split(path.sep).join('/') : ''
    const name = safeEntryName(typeof rawName === 'string' ? rawName : '', 'Geschichte.story')
    if (!STORY_FOLDER.test(name)) throw new Error('Ein Geschichten-Ordner endet auf .story.')
    const { target: parentTarget } = await resolveVaultPath(parent, { allowRoot: true, expected: 'directory', asContent: true })
    // `files`: what the new story holds. An archive is written whole; without them (an older caller) there is nothing to put in one.
    const files = storyFilesOf(rawFiles)
    const root = await assertCurrentVaultRoot()
    if (files && await newNotesAreArchives(root, parent)) {
      const created = await createFanoteArchive(root, parentTarget, occupiedRootsOf(root, parent, parentTarget), parent, {
        stems: [name.slice(0, -'.story'.length)], kind: 'story', entriesFor: () => files,
      })
      return created.relativePath
    }
    const candidate = await availableName(parentTarget, name)
    const target = path.join(parentTarget, candidate)
    await fsp.mkdir(target)
    for (const [file, data] of files ?? []) {
      await makeFolders(path.dirname(path.join(target, file)))
      await atomicWrite(path.join(target, file), data)
    }
    return parent ? `${parent}/${candidate}` : candidate
  })

  handle(IPC.getFolderLocations, async (_event, relativePath) => {
    await ensureBootstrap()
    const logical = normalizeRelativePath(relativePath).split(path.sep).join('/')
    await resolveVaultPath(logical, { expected: 'directory' })
    const paths = folderLocations.exactPaths(folderLocationMap(await assertCurrentVaultRoot()), logical) || []
    return { paths }
  })

  handle(IPC.pickFolderLocation, async () => {
    await ensureBootstrap()
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'Ordnerpfad für FaNotes wählen',
      buttonLabel: 'Ordner verwenden',
      properties: ['openDirectory', 'createDirectory'],
    }))
    if (result.canceled || result.filePaths.length !== 1) return null
    pickedFolderLocations.add(path.resolve(result.filePaths[0]))
    return result.filePaths[0]
  })

  handle(IPC.setFolderLocations, async (_event, relativePath, rawPaths, moveContents) => {
    await ensureBootstrap()
    const logical = normalizeRelativePath(relativePath).split(path.sep).join('/')
    const { root, target } = await resolveVaultPath(logical, { expected: 'directory' })
    const info = await fsp.lstat(target)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Der gewählte Pfad ist kein Ordner.')
    if (!Array.isArray(rawPaths) || rawPaths.length > folderLocations.MAX_PATHS) {
      throw new Error('Die Ordnerpfade sind ungültig.')
    }
    const map = { ...folderLocationMap(root) }
    if (Object.keys(map).length > folderLocations.MAX_FOLDERS) throw new Error('Zu viele Ordnerpfade.')
    const previous = Array.isArray(map[logical]) ? map[logical] : []
    const validated = []
    for (const candidate of rawPaths) {
      const real = await folderLocations.validateLocation(root, candidate, validated, map, logical)
      // A new folder must be a sensible one, and a path the renderer only typed is confirmed in a native dialog
      // the page cannot answer itself (QA D-33). Paths already linked and paths from the folder picker pass.
      const known = previous.some((entry) => samePhysicalPath(entry, real))
      if (!known) {
        const reason = folderLocations.sensitiveLocationReason(real, { home: app.getPath('home'), userData: app.getPath('userData') })
        if (reason) throw new Error(reason)
        const picked = pickedFolderLocations.has(path.resolve(candidate)) || pickedFolderLocations.has(real)
        if (!picked) {
          const { response } = await dialog.showMessageBox(...[mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, localizedDialog({
            type: 'question',
            title: 'Ordner verbinden?',
            message: 'FaNotes soll diesen Ordner als Speicherort eines Vault-Ordners verwenden und darin Notizen lesen und schreiben.',
            detail: real,
            buttons: ['Ordner verbinden', 'Abbrechen'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          })].filter(Boolean))
          if (response !== 0) throw new Error('Der Ordnerpfad wurde nicht verbunden.')
        }
      }
      validated.push(real)
    }
    const oldPrimary = previous[0] || target
    const newPrimary = validated[0] || target
    let moved = 0
    let conflicts = []
    if (moveContents === true && path.resolve(oldPrimary) !== path.resolve(newPrimary)) {
      const report = await folderLocations.moveContents(oldPrimary, newPrimary)
      moved = report.moved
      conflicts = report.conflicts
    }
    if (validated.length) map[logical] = validated
    else delete map[logical]
    rememberFolderLocationMap(root, map)
    return { paths: validated, moved, conflicts }
  })

  /** The window changes an entry of the vault it had open (`vaultId`): another one, perhaps a copy with the same names, stays as it is. */
  const assertSameVault = (root, vaultId) => {
    if (typeof vaultId === 'string' && vaultId && vaultIdOf(root) !== vaultId) throw new Error('Der Vault wurde gewechselt. Es wurde nichts geändert.')
  }

  handle(IPC.filesGoneWith, (_event, relativePath) => (typeof relativePath === 'string' ? goneFiles.take(relativePath) : null))
  // With an `operation` ('share', 'duplicate') the conflict copy is kept first where the table wants one, and it is refused while
  // a file of the name cannot be read or is of a later version. `copyTo`: the duplicate gets a damaged file byte for byte.
  handle(IPC.famdOwner, async (_event, relativePath, operation, copyTo) => {
    if (typeof relativePath !== 'string' || !isNoteExtension(path.extname(relativePath).toLocaleLowerCase('en-US'))) return null
    await ensureBootstrap()
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    if (operation === 'share' || operation === 'duplicate') await holdingNote(companionNotePath(notePath, '.famd'), async () => {
      const plan = await famdOwners.before(operation, notePath)
      if (operation !== 'duplicate' || !plan?.follow || plan.asked.answer.outcome !== 'damaged' || typeof copyTo !== 'string') return
      assertNotePath(copyTo)
      const from = await looseFile(plan.asked.famdPath)
      const { target: to } = await resolveVaultPathPhysical(companionNotePath(normalizeRelativePath(copyTo).split(path.sep).join('/'), '.famd'), { allowMissing: true, expected: 'file' })
      await atomicWrite(to, await readRegularFileNoFollow(from, MAX_FAMD_BYTES), { mode: 0o600, exclusive: true })
    })
    const asked = await inkSideOf(notePath)
    if (!asked) return null
    const { answer, row, pdfPath } = asked
    const says = row.write === 'famd' || row.write === 'copy-then-famd' ? null
      : asked.file === asked.entry.pdf ? answer.pdfSays
      : ['damaged', 'newer', 'unreadable'].includes(answer.outcome) ? answer.outcome
        : answer.outcome === 'pdf-not-here' ? 'pdf-not-here' : answer.owner === 'pdf' ? 'pdf-has-name' : 'note-has-name'
    return { outcome: answer.outcome, says, withFamd: row.share.endsWith('with-famd'), pdfPath, ...(asked.entry.pending ? { waits: true } : {}) }
  })
  handle(IPC.pdfOwnName, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string' || path.extname(relativePath).toLocaleLowerCase('en-US') !== '.pdf') return null
    return famdOwners.pdfNameFor(normalizeRelativePath(relativePath).split(path.sep).join('/'))
  })
  handle(IPC.renameEntry, (_event, relativePath, nextName, vaultId) => goneFiles.during(relativePath, async () => {
    await ensureBootstrap()
    const requestedVaultGeneration = currentVaultGeneration
    const initial = await resolveVaultEntry(relativePath)
    assertSameVault(initial.root, vaultId)
    const mutationBarrier = beginFileMutationBarrier(initial.target, { recursive: true })

    try {
      await mutationBarrier.waitForPrecedingOperations()

      // Resolve again after queued writes and earlier mutations. This prevents
      // operating on a stale absolute path when another action moved it first.
      const resolvedEntry = await resolveVaultEntry(relativePath)
      const { root, target } = resolvedEntry
      if (root !== initial.root || target !== initial.target) {
        throw new Error('Der Vault wurde während des Umbenennens verändert.')
      }
      const archived = resolvedEntry.fanote ?? null
      const looseInk = await hasLooseCompanion(archived, 'rename')
      // Handwriting of the name that is not this note's stays where it is.
      const companionsFollow = archived ? looseInk : await companionsGoWith('rename', logicalIdentity(root, target))
      // Working copies at or below the entry are packed and closed first: the archive must hold every edit.
      await releaseFanoteSessions(root, target)

      const info = await fsp.lstat(target)
      if (!info.isFile() && !info.isDirectory()) throw new Error('Dieser Eintrag kann nicht umbenannt werden.')
      const parentTarget = path.dirname(target)
      const currentName = path.basename(target)
      let desiredName = safeEntryName(nextName, currentName, windowsEntry)

      if (archived) {
        // A note in an archive keeps its kind: `Neu.md` or `Neu` renames `X.fanote` to `Neu.fanote`.
        desiredName = `${fanoteStemFromName(safeEntryName(nextName, path.basename(archived.logical), windowsEntry))}${fanoteLayout.FANOTE_EXTENSION}`
      } else if (info.isFile()) {
        const oldExtension = path.extname(currentName).toLocaleLowerCase('en-US')
        const newExtension = path.extname(desiredName).toLocaleLowerCase('en-US')
        // A typed suffix is an extension only when it is a known one; in "Kapitel 1.2" or "Dr. Meier" the dot belongs to the name.
        // A file of a type FaNotes does not know (`Abgabe.zip`) keeps its own.
        if (newExtension !== oldExtension && !TREE_EXTENSIONS.has(newExtension)) desiredName += oldExtension
        const resultingExtension = path.extname(desiredName).toLocaleLowerCase('en-US')
        if (resultingExtension !== oldExtension && !TREE_EXTENSIONS.has(resultingExtension)) throw new Error('Dieser Dateityp wird nicht unterstützt.')
        // A text note keeps a text extension and a file (PDF, Office, picture, audio) does not become one: `X.md` renamed
        // to `X.docx` is no longer readable as a note, and `X.docx` renamed to `X.md` would be opened and saved as text.
        const textNote = MARKDOWN_EXTENSIONS.has(oldExtension)
        if (textNote && !MARKDOWN_EXTENSIONS.has(resultingExtension)) throw new Error('Eine Notiz behält beim Umbenennen ihre Endung.')
        if (!textNote && MARKDOWN_EXTENSIONS.has(resultingExtension)) throw new Error('Eine Datei wird durch Umbenennen nicht zur Notiz. Importiere sie stattdessen.')
      }

      // Also when only the name on this disk differs: for the other devices it is the same one.
      if (originalName(desiredName) === originalName(currentName)) return relativePath
      const currentExtension = path.extname(currentName).toLocaleLowerCase('en-US')
      const guardCompanions = info.isFile() && isNoteExtension(currentExtension)
      const uniqueName = archived
        ? freeFanoteName(desiredName.slice(0, -fanoteLayout.FANOTE_EXTENSION.length), await siblingNames(parentTarget, currentName), { folder: archived.logical.split('/').slice(0, -1).join('/'), kind: archived.kind, legacyExtension: archived.legacyExtension })
        : await availableName(parentTarget, desiredName, currentName, guardCompanions ? {
          currentName,
          ownCompanionNames: new Set((companionsFollow ? companionPaths(currentName) : []).map((item) => lowerName(path.basename(item)))),
        } : null)
      const destination = path.join(parentTarget, uniqueName)
      if (!physicalAllowed(root, destination)) throw new Error('Das Umbenennungsziel liegt außerhalb des Vaults.')
      if (exceedsWindowsPathBudget(destination)) throw new Error('Der Pfad wird für Windows zu lang. Wähle einen kürzeren Namen oder Ordner.')
      await relocatePath(target, destination)
      mutationBarrier.invalidateQueuedWrites()
      await inkFollows(root, target, destination, info.isDirectory())
      const oldRelativePath = archived ? archived.logical : logicalIdentity(root, target)
      const nextRelativePath = archived
        ? fanoteLayout.logicalPathFor(logicalIdentity(root, destination), archived.kind, archived.legacyExtension)
        : logicalIdentity(root, destination)
      if (archived) await relocateHistoryFor(root, logicalIdentity(root, target), logicalIdentity(root, destination), false)
      if (info.isFile() && companionsFollow) await relocateNoteWithCompanions(root, oldRelativePath, nextRelativePath, path.dirname(destination), target, destination)
      if (info.isFile()) await retargetOfficeLinks(oldRelativePath, nextRelativePath, false)
      await relocatePdfSidePages(root, oldRelativePath, nextRelativePath, info.isDirectory())
      await relocateHistoryFor(root, oldRelativePath, nextRelativePath, info.isDirectory(), companionsFollow || Boolean(archived))
      if (info.isDirectory()) {
        const map = folderLocationMap(root)
        const renamed = folderLocations.retargetMap(map, oldRelativePath, nextRelativePath)
        if (renamed !== map) rememberFolderLocationMap(root, renamed)
      }
      try {
        await mutateFolderColors(root, requestedVaultGeneration, (colors) => retargetColorEntries(colors, oldRelativePath, nextRelativePath))
      } catch (error) {
        console.warn('Ordnerfarben konnten nach dem Umbenennen nicht verschoben werden:', error?.message ?? error)
      }
      try {
        await mutateFileColors(root, requestedVaultGeneration, (colors) => retargetColorEntries(colors, oldRelativePath, nextRelativePath))
      } catch (error) {
        console.warn('Dokumentfarben konnten nach dem Umbenennen nicht verschoben werden:', error?.message ?? error)
      }
      if (info.isDirectory()) {
        await mutateToolbarProfiles(root, requestedVaultGeneration, (doc) => toolbarProfiles.retargetToolbarFolders(doc, originalPath(oldRelativePath), originalPath(nextRelativePath))).catch((error) => {
          console.warn('Werkzeugleisten-Profile konnten nach dem Umbenennen nicht verschoben werden:', error?.message ?? error)
        })
        await mutateSchoolSubjects(root, requestedVaultGeneration, (doc) => schoolSubjects.retargetSubjectFolders(doc, originalPath(oldRelativePath), originalPath(nextRelativePath))).catch((error) => {
          console.warn('Fächerzuordnung konnte nach dem Umbenennen nicht nachgeführt werden:', error?.message ?? error)
        })
      }
      await rewritePdfOcrSidecars(root, oldRelativePath, nextRelativePath).catch((error) => {
        console.warn('FaNotes: PDF-Texterkennung konnte nicht mit umbenannt werden:', error?.message ?? error)
      })
      await rewritePageTextSidecars(root, oldRelativePath, nextRelativePath).catch((error) => {
        console.warn('FaNotes: Seitentext konnte nicht nachgeführt werden:', error?.message ?? error)
      })
      return nextRelativePath
    } finally {
      mutationBarrier.release()
    }
  }))

  handle(IPC.duplicateFolder, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string' || !relativePath.trim()) throw new Error('Ungültiger Ordnerpfad.')
    const requestedVaultGeneration = currentVaultGeneration
    const initial = await resolveVaultPath(relativePath, { expected: 'directory' })
    const mutationBarrier = beginFileMutationBarrier(initial.target, { recursive: true })
    try {
      await mutationBarrier.waitForPrecedingOperations()
      const { root, target } = await resolveVaultPath(relativePath, { expected: 'directory' })
      // Archives in the folder are copied as they are on disk: pack their working copies first.
      await releaseFanoteSessions(root, target)
      if (root !== initial.root || target !== initial.target) throw new Error('Der Vault wurde während des Duplizierens verändert.')
      const copyWord = localizeText('Kopie', currentUiLanguage())
      const copyName = changedName(path.basename(target), (whole) => {
        let base = whole
        for (const word of new Set([copyWord, 'Kopie', 'Copy'])) {
          const stripped = base.replace(new RegExp(` ${word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?: \\d+)?$`, 'u'), '').trim()
          if (stripped) base = stripped
        }
        return `${base} ${copyWord}`
      })
      let destination = ''
      let files = 0
      // Every copied note is a note of its own: no two get the same moment of creation.
      const copiedAt = Date.now()
      const copyTree = async (from, to) => {
        for (const item of await fsp.readdir(from, { withFileTypes: true })) {
          // Symbolic links and half-written temp files are never copied.
          if (item.isSymbolicLink() || /\.tmp$/iu.test(item.name)) continue
          const source = path.join(from, item.name)
          const copy = path.join(to, item.name)
          if (item.isDirectory()) {
            await fsp.mkdir(copy, { mode: 0o700 })
            await copyTree(source, copy)
          } else if (item.isFile()) {
            if (++files > 20000) throw new Error('Der Ordner ist zu groß zum Duplizieren.')
            if (fanoteLayout.isFanotePath(item.name)) await fanoteStore.copyFanoteAsNewNote(source, copy, new Date(copiedAt + files).toISOString(), (input) => fanoteZipPool.writeFanote(fanoteStore.core, input))
            else await fsp.copyFile(source, copy, fs.constants.COPYFILE_EXCL)
          }
        }
      }
      // The destination is created without `recursive`, so it fails when the name was taken meanwhile; only a
      // folder this call created is ever removed.
      let created = false
      for (let attempt = 0; attempt < 50 && !created; attempt += 1) {
        const candidate = path.join(path.dirname(target), await availableName(path.dirname(target), copyName))
        if (!physicalAllowed(root, candidate)) throw new Error('Das Ziel liegt außerhalb des Vaults.')
        if (candidate === target || candidate.startsWith(`${target}${path.sep}`)) throw new Error('Der Ordner kann nicht in sich selbst kopiert werden.')
        try {
          await fsp.mkdir(candidate, { mode: 0o700 })
          created = true
          destination = candidate
        } catch (error) {
          if (error?.code !== 'EEXIST') throw error
        }
      }
      if (!created) throw new Error('Es konnte kein freier Ordnername erzeugt werden.')
      try {
        await copyTree(target, destination)
      } catch (error) {
        await fsp.rm(destination, { recursive: true, force: true }).catch(() => {})
        throw error
      }
      if (requestedVaultGeneration !== currentVaultGeneration) throw new Error('Der Vault wurde während des Duplizierens gewechselt.')
      const copiedPath = logicalIdentity(root, destination)
      await copyFolderCompanions(root, logicalIdentity(root, target), copiedPath, requestedVaultGeneration)
      return { relativePath: copiedPath }
    } finally {
      mutationBarrier.release()
    }
  })

  handle(IPC.moveEntry, (_event, relativePath, destFolder, vaultId, restoreName) => goneFiles.during(relativePath, async () => {
    await ensureBootstrap()
    const requestedVaultGeneration = currentVaultGeneration
    const initial = await resolveVaultEntry(relativePath)
    assertSameVault(initial.root, vaultId)
    const mutationBarrier = beginFileMutationBarrier(initial.target, { recursive: true })

    try {
      await mutationBarrier.waitForPrecedingOperations()
      const resolvedEntry = await resolveVaultEntry(relativePath)
      const { root, target } = resolvedEntry
      if (root !== initial.root || target !== initial.target) {
        throw new Error('Der Vault wurde während des Verschiebens verändert.')
      }
      const archived = resolvedEntry.fanote ?? null
      const looseInk = await hasLooseCompanion(archived, 'move')
      // Handwriting of the name that is not this note's stays where it is.
      const companionsFollow = archived ? looseInk : await companionsGoWith('move', logicalIdentity(root, target))
      await releaseFanoteSessions(root, target)

      const info = await fsp.lstat(target)
      if (!info.isFile() && !info.isDirectory()) throw new Error('Dieser Eintrag kann nicht verschoben werden.')

      const destRelative = typeof destFolder === 'string' && destFolder.trim()
        ? normalizeRelativePath(destFolder).split(path.sep).join('/')
        : ''
      const destResolved = destRelative
        ? await resolveVaultPath(destRelative, { expected: 'directory', asContent: true })
        : await resolveVaultPath('', { allowRoot: true, expected: 'directory' })
      if (destResolved.root !== root) throw new Error('Das Ziel liegt außerhalb des Vaults.')

      const destDir = destResolved.target
      const oldRelativePath = archived ? archived.logical : logicalIdentity(root, target)
      if (info.isDirectory() && (destRelative === oldRelativePath || destRelative.startsWith(`${oldRelativePath}/`))) {
        throw new Error('Ein Ordner kann nicht in sich selbst verschoben werden.')
      }
      if (samePhysicalPath(path.dirname(target), destDir)) return oldRelativePath

      const currentName = path.basename(target)
      const destContent = folderLocations.contentRoots(folderLocationMap(root), root, destRelative)
      const occupied = await siblingNames(destContent.mapped ? destContent.roots : destDir)
      const noteExtension = info.isFile() ? path.extname(currentName).toLocaleLowerCase('en-US') : ''
      const guardCompanions = info.isFile() && isNoteExtension(noteExtension)
      let desiredName = currentName
      if (restoreName !== undefined) {
        const restored = safeEntryName(restoreName, '', windowsEntry)
        if (originalName(restored) !== originalName(restoreName) || (info.isFile() && path.extname(restoreName) !== path.extname(oldRelativePath))) {
          throw new Error('Dieser Name ist nicht erlaubt.')
        }
        desiredName = archived ? `${fanoteStemFromName(restored)}${fanoteLayout.FANOTE_EXTENSION}` : restored
      }
      const uniqueName = archived
        ? freeFanoteName(desiredName.slice(0, -fanoteLayout.FANOTE_EXTENSION.length), occupied, { folder: destRelative, kind: archived.kind, legacyExtension: archived.legacyExtension })
        : firstFreeName(desiredName, occupied, (candidate) => guardCompanions && entryNameBlocked(currentName, candidate, occupied, null))
      if (restoreName !== undefined && uniqueName !== desiredName) {
        throw new Error(info.isDirectory() ? 'Einen Ordner mit diesem Namen gibt es schon.' : 'Eine Notiz mit diesem Namen gibt es schon.')
      }

      const destination = path.join(destDir, uniqueName)
      if (!physicalAllowed(root, destination)) throw new Error('Das Verschiebeziel liegt außerhalb des Vaults.')
      await relocatePath(target, destination)
      mutationBarrier.invalidateQueuedWrites()
      await inkFollows(root, target, destination, info.isDirectory())
      const nextRelativePath = archived
        ? fanoteLayout.logicalPathFor(logicalIdentity(root, destination), archived.kind, archived.legacyExtension)
        : logicalIdentity(root, destination)

      if (archived) await relocateHistoryFor(root, logicalIdentity(root, target), logicalIdentity(root, destination), false)
      if (info.isFile() && companionsFollow) await relocateNoteWithCompanions(root, oldRelativePath, nextRelativePath, destDir, target, destination)
      if (info.isFile()) await retargetOfficeLinks(oldRelativePath, nextRelativePath, false)
      await relocatePdfSidePages(root, oldRelativePath, nextRelativePath, info.isDirectory())
      await relocateHistoryFor(root, oldRelativePath, nextRelativePath, info.isDirectory(), companionsFollow || Boolean(archived))
      if (info.isDirectory()) {
        const map = folderLocationMap(root)
        const moved = folderLocations.retargetMap(map, oldRelativePath, nextRelativePath)
        if (moved !== map) rememberFolderLocationMap(root, moved)
      }

      try {
        await mutateFolderColors(root, requestedVaultGeneration, (colors) => retargetColorEntries(colors, oldRelativePath, nextRelativePath))
      } catch (error) {
        console.warn('Ordnerfarben konnten nach dem Verschieben nicht mitgezogen werden:', error?.message ?? error)
      }
      try {
        await mutateFileColors(root, requestedVaultGeneration, (colors) => retargetColorEntries(colors, oldRelativePath, nextRelativePath))
      } catch (error) {
        console.warn('Dokumentfarben konnten nach dem Verschieben nicht mitgezogen werden:', error?.message ?? error)
      }
      if (info.isDirectory()) {
        await mutateToolbarProfiles(root, requestedVaultGeneration, (doc) => toolbarProfiles.retargetToolbarFolders(doc, originalPath(oldRelativePath), originalPath(nextRelativePath))).catch((error) => {
          console.warn('Werkzeugleisten-Profile konnten nach dem Verschieben nicht mitgezogen werden:', error?.message ?? error)
        })
        await mutateSchoolSubjects(root, requestedVaultGeneration, (doc) => schoolSubjects.retargetSubjectFolders(doc, originalPath(oldRelativePath), originalPath(nextRelativePath))).catch((error) => {
          console.warn('Fächerzuordnung konnte nach dem Verschieben nicht nachgeführt werden:', error?.message ?? error)
        })
      }
      await rewritePdfOcrSidecars(root, oldRelativePath, nextRelativePath).catch((error) => {
        console.warn('FaNotes: PDF-Texterkennung konnte nicht mit verschoben werden:', error?.message ?? error)
      })
      await rewritePageTextSidecars(root, oldRelativePath, nextRelativePath).catch((error) => {
        console.warn('FaNotes: Seitentext konnte nicht nachgeführt werden:', error?.message ?? error)
      })
      return nextRelativePath
    } finally {
      mutationBarrier.release()
    }
  }))

  handle(IPC.trashEntry, (_event, relativePath, vaultId) => goneFiles.during(relativePath, async () => {
    await ensureBootstrap()
    const requestedVaultGeneration = currentVaultGeneration
    const initial = await resolveVaultEntry(relativePath)
    assertSameVault(initial.root, vaultId)
    const mutationBarrier = beginFileMutationBarrier(initial.target, { recursive: true })
    let undoToken = null

    try {
      await mutationBarrier.waitForPrecedingOperations()
      const resolvedEntry = await resolveVaultEntry(relativePath)
      const { root, target } = resolvedEntry
      if (root !== initial.root || target !== initial.target) {
        throw new Error('Der Vault wurde während des Löschens verändert.')
      }
      const archived = resolvedEntry.fanote ?? null
      await releaseFanoteSessions(root, target)
      // An archive note: colours, sidecars and history use its logical path; the file itself is the archive.
      const trashedRelativePath = archived ? archived.logical : logicalIdentity(root, target)
      const trashedFileRelativePath = logicalIdentity(root, target)
      const trashedInfo = await fsp.lstat(target)
      const looseInk = await hasLooseCompanion(archived, 'trash')
      // Handwriting of the name that is not this note's stays where it is.
      const companionsFollow = archived ? looseInk : await companionsGoWith('trash', logicalIdentity(root, target))
      // Keep a private copy for a short undo window (null when too large: no undo is offered).
      // The PDF side pages and the folder/file colours go with the entry, so undo brings them back too.
      const undoItems = []
      if (!archived && (trashedInfo.isDirectory() || isPdfNoteExtension(path.extname(trashedRelativePath).toLocaleLowerCase('en-US')))) {
        try {
          const sideTarget = pdfSideTarget(root, trashedRelativePath, !trashedInfo.isDirectory())
          const sideInfo = await fsp.lstat(sideTarget).catch(() => null)
          if (sideInfo && !sideInfo.isSymbolicLink()) undoItems.push({ relativePath: path.relative(root, sideTarget).split(path.sep).join('/'), absolutePath: sideTarget, internal: true })
        } catch { /* no side pages to keep */ }
      }
      undoItems.push(...await trashSidecarUndoItems(root, trashedRelativePath, trashedInfo.isDirectory(), companionsFollow || Boolean(archived)))
      const undoMeta = { folderColors: [], fileColors: [], folderLocations: [], textVersions: null }
      try { undoMeta.textVersions = { path: trashedRelativePath, folder: trashedInfo.isDirectory(), companions: companionsFollow || Boolean(archived), kept: await require('./note-history.cjs').versionIdsOf(await historyOwnedBy(root, trashedRelativePath, trashedInfo.isDirectory(), companionsFollow || Boolean(archived))) } } catch { /* the history stays as it is then */ }
      // A linked (external) folder keeps its mapping through undo.
      if (trashedInfo.isDirectory()) undoMeta.folderLocations = folderLocations.entriesWithin(folderLocationMap(root), trashedRelativePath)
      try {
        const trashedName = originalPath(trashedRelativePath)
        const inside = (candidate) => candidate === trashedName || candidate.startsWith(`${trashedName}/`)
        undoMeta.folderColors = [...(await readFolderColors(root)).entries()].filter(([candidate]) => inside(candidate))
        undoMeta.fileColors = [...(await readFileColors(root)).entries()].filter(([candidate]) => inside(candidate))
      } catch { /* colours are cosmetic */ }
      undoToken = await trashUndo.snapshot(trashUndoDir(), [
        { relativePath: trashedFileRelativePath, absolutePath: target },
        ...(companionsFollow && trashedInfo.isFile() && isNoteExtension(path.extname(trashedRelativePath).toLocaleLowerCase('en-US'))
          ? (await Promise.all((await companionsHere(trashedRelativePath)).map(async (rel) => {
            try { return { relativePath: rel, absolutePath: (await resolveVaultPathPhysical(rel, { expected: 'file' })).target } } catch { return null }
          }))).filter(Boolean)
          : []),
        ...undoItems,
      ], undoMeta)
      // A trash that reports an error although the file is gone (a locked companion, a moved-out drive) is a trash.
      try {
        await shell.trashItem(target)
      } catch (trashError) {
        // Only a certain absence counts as trashed: ENOENT, from a vault root that is still the opened one, in folders that answer.
        // A drive that vanished, an I/O error, a locked file: the entry may still be there, so the error stands.
        const absent = () => fsp.lstat(target).then(() => false, (error) => error?.code === 'ENOENT')
        if (!(await entryStaysMissing(trashedFileRelativePath, absent))) throw trashError
        console.warn('FaNotes: Papierkorb meldete einen Fehler, die Datei ist trotzdem weg:', trashError?.message ?? trashError)
      }
      // From here on the entry is gone. Nothing below may fail the call: the window must hear that it is trashed
      // (it drops the row, marks the sync delete and keeps the undo), whatever clean-up after it throws.
      // Every clean-up step has its own catch: one that fails must not skip the others (a companion that stays behind,
      // the ink of a note, would show up in a new note of the same name).
      const cleanup = async (label, fn) => {
        try { await fn() } catch (error) { console.warn(`FaNotes: Aufräumen nach dem Löschen (${label}) fehlgeschlagen:`, error?.message ?? error) }
      }
      await cleanup('cache', async () => { discardTreeCache(root) })
      await cleanup('folder links', async () => {
        if (!trashedInfo.isDirectory()) return
        const map = folderLocationMap(root)
        const forgotten = folderLocations.forgetMap(map, trashedRelativePath)
        if (forgotten !== map) rememberFolderLocationMap(root, forgotten)
      })
      await cleanup('queued writes', async () => { mutationBarrier.invalidateQueuedWrites() })
      await cleanup('companions', async () => { if (trashedInfo.isFile() && companionsFollow) await trashNoteCompanions(trashedRelativePath) })
      await cleanup('side pages', async () => { if (!archived) await trashPdfSidePages(root, trashedRelativePath, trashedInfo.isDirectory()) })
      // The version history stays: for the undo, for a note taken back out of the system trash, and in the list of histories
      // without a note. It may also hold versions of an earlier note of that name.
      await cleanup('folder colours', () => mutateFolderColors(root, requestedVaultGeneration, (colors) => retargetColorEntries(colors, trashedRelativePath, null)))
      await cleanup('file colours', () => mutateFileColors(root, requestedVaultGeneration, (colors) => retargetColorEntries(colors, trashedRelativePath, null)))
      await cleanup('subjects', () => mutateSchoolSubjects(root, requestedVaultGeneration, (doc) => schoolSubjects.retargetSubjectFolders(doc, originalPath(trashedRelativePath), null)))
      await cleanup('PDF text', () => rewritePdfOcrSidecars(root, trashedRelativePath, null))
      await cleanup('page text', () => rewritePageTextSidecars(root, trashedRelativePath, null))
      return undoToken
    } finally {
      mutationBarrier.release()
    }
  }))
  handle(IPC.restoreTrashed, async (_event, token) => {
    await ensureBootstrap()
    const generation = currentVaultGeneration
    const restoredToken = await trashUndo.restore(
      trashUndoDir(),
      token,
      // The trashed files themselves: never into the working copy of an archive that has the name.
      async (relativePath) => (await resolveVaultPathPhysical(relativePath, { allowMissing: true, allowInternal: relativePath.startsWith(`${INTERNAL_VAULT_DIRECTORY}/`) })).target,
      async (meta, restoredPaths) => {
        const root = await assertCurrentVaultRoot()
        // Another note may have had the name meanwhile: its versions are not this note's.
        if (meta?.textVersions) {
          const { path: trashed, folder, kept, companions = true } = meta.textVersions
          try {
            for (const { notePath } of await historyOwnedBy(root, trashed, folder, companions)) await require('./note-history.cjs').setLaterApart(root, notePath, kept.find((item) => item.path === notePath)?.ids ?? [])
          } catch (error) {
            console.warn('FaNotes: Verlauf konnte nach dem Rückgängigmachen nicht getrennt werden:', error?.message ?? error)
          }
        }
        // Restored copies carry a new mtime: bring the OCR sidecars' size/mtime in line with them.
        for (const restoredPath of Array.isArray(restoredPaths) ? restoredPaths : []) {
          if (/\.(md|markdown|famd)$/iu.test(restoredPath)) continue
          await rewritePdfOcrSidecars(root, restoredPath, restoredPath).catch(() => {})
        }
        const pairs = (list) => (Array.isArray(list) ? list.filter((pair) => Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') : [])
        const bring = (mutate, list) => {
          const entries = pairs(list)
          if (entries.length) return mutate(root, generation, (colors) => {
            let changed = false
            for (const [candidate, color] of entries) if (!colors.has(candidate)) { colors.set(candidate, color); changed = true }
            return changed
          })
        }
        await bring(mutateFolderColors, meta?.folderColors)
        await bring(mutateFileColors, meta?.fileColors)
      },
      Date.now(),
      // Before anything is copied back: a linked folder must resolve to its external location again.
      async (meta) => {
        const entries = Array.isArray(meta?.folderLocations) ? meta.folderLocations : []
        if (!entries.length) return null
        const root = await assertCurrentVaultRoot()
        const before = folderLocationMap(root)
        let next = before
        for (const [key] of entries) if (typeof key === 'string') next = folderLocations.restoreEntries(next, key, entries.filter((entry) => entry?.[0] === key))
        if (next === before) return null
        rememberFolderLocationMap(root, next)
        return () => rememberFolderLocationMap(root, before)
      },
    )
    if (currentVaultPath) discardTreeCache(currentVaultPath)
    return restoredToken
  })

  const RECOGNITION_MODEL_RELATIVE = '.fanotes/recognition-model.json'
  const MAX_RECOGNITION_MODEL_BYTES = 20 * 1024 * 1024

  handle(IPC.readRecognitionModel, async () => {
    await ensureBootstrap()
    const { target } = await resolveVaultPath(RECOGNITION_MODEL_RELATIVE, { allowMissing: true, allowInternal: true, expected: 'file' })
    try {
      return (await readRegularFileNoFollow(target, MAX_RECOGNITION_MODEL_BYTES)).toString('utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
  })

  handle(IPC.writeRecognitionModel, async (_event, content) => {
    await ensureBootstrap()
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_RECOGNITION_MODEL_BYTES) {
      throw new Error('Das Handschriftmodell ist ungültig oder zu groß.')
    }
    const { root, target } = await resolveVaultPath(RECOGNITION_MODEL_RELATIVE, { allowMissing: true, allowInternal: true, expected: 'file' })
    await makeFoldersInside(root, path.dirname(target))
    // Every start publishes the model with a new `exportedAt`; unchanged samples are not a new version for sync.
    await writeDataFileIfChanged(target, content, { ignored: ['exportedAt'], maxBytes: MAX_RECOGNITION_MODEL_BYTES })
    const info = await fsp.stat(target)
    return { modifiedAt: info.mtime.toISOString() }
  })

  const pdfOcrFileIdentity = async (relativePath) => {
    const normalized = normalizeRelativePath(relativePath).split(path.sep).join('/')
    if (!isPdfNoteExtension(path.extname(normalized).toLocaleLowerCase('en-US'))) return null
    const resolved = await resolveVaultPath(normalized, { expected: 'file' })
    const { root, target } = resolved
    const info = await fsp.lstat(target)
    if (!info.isFile() || info.isSymbolicLink()) return null
    // A PDF inside an archive: its working-copy file is new on every open, so the stamp comes from its content.
    const archived = resolved.fanote?.entry === 'document.pdf' ? fanoteVault().sessions(root).get(resolved.fanote.archivePath) : null
    const documentSha = archived?.baseEntries?.['document.pdf']
    if (documentSha) return { root, normalized, size: info.size, mtimeMs: fanoteStore.stableDocumentMtime(documentSha) }
    return { root, normalized, size: info.size, mtimeMs: Math.round(info.mtimeMs) }
  }

  handle(IPC.readPdfOcr, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') return null
    try {
      const identity = await pdfOcrFileIdentity(relativePath)
      if (!identity) return null
      const target = (await resolveVaultPath(pdfOcrStore.sidecarRelative(identity.normalized), {
        allowInternal: true,
        allowMissing: true,
        expected: 'file',
      })).target
      const raw = (await readRegularFileNoFollow(target, pdfOcrStore.MAX_BYTES)).toString('utf8')
      return pdfOcrStore.currentDocument(raw, {
        path: identity.normalized,
        size: identity.size,
        mtimeMs: identity.mtimeMs,
      })
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      return null
    }
  })

  handle(IPC.writePdfOcr, async (_event, payload) => {
    await ensureBootstrap()
    if (!isPlainObject(payload) || typeof payload.path !== 'string') {
      throw new Error('Die lokale PDF-Texterkennung ist ungültig.')
    }
    const identity = await pdfOcrFileIdentity(payload.path)
    if (!identity) throw new Error('Nur PDF-Notizen werden lokal gelesen.')
    const document = pdfOcrStore.buildDocument(
      { path: identity.normalized, size: payload.size, stamp: payload.stamp, pages: payload.pages },
      { path: identity.normalized, size: identity.size, mtimeMs: identity.mtimeMs },
    )
    if (!document) return null
    const directory = await ensurePdfOcrDirectory(identity.root)
    const destination = path.join(directory, pdfOcrStore.sidecarName(identity.normalized))
    await writeDataFileIfChanged(destination, `${JSON.stringify(document)}\n`, { maxBytes: pdfOcrStore.MAX_BYTES })
    return document
  })

  handle(IPC.readPageText, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') return null
    try {
      const identity = await pdfOcrFileIdentity(relativePath)
      if (!identity) return null
      const target = (await resolveVaultPath(pageTextStore.sidecarRelative(identity.normalized), {
        allowInternal: true,
        allowMissing: true,
        expected: 'file',
      })).target
      const raw = (await readRegularFileNoFollow(target, pageTextStore.MAX_BYTES)).toString('utf8')
      return pageTextStore.recordForFile(raw, { path: identity.normalized, size: identity.size })
    } catch {
      return null
    }
  })

  handle(IPC.writePageText, async (_event, payload) => {
    await ensureBootstrap()
    if (!isPlainObject(payload) || typeof payload.path !== 'string') throw new Error('Der Seitentext ist ungültig.')
    const identity = await pdfOcrFileIdentity(payload.path)
    if (!identity) throw new Error('Seitentext gibt es nur für PDF-Notizen.')
    const built = pageTextStore.buildForWrite(payload, { path: identity.normalized, size: identity.size })
    if (!built) return null
    const directory = await ensurePageTextDirectory(identity.root)
    // Every extraction builds the record again with a new `createdAt` (and this device as `producer`): the same text
    // is not written again, so two devices that index the same PDF do not clash over it.
    await writeDataFileIfChanged(path.join(directory, pageTextStore.sidecarName(identity.normalized)), built.serialized, { ignored: ['createdAt', 'producer'], maxBytes: pageTextStore.MAX_BYTES })
    return built.record
  })

  handle(IPC.search, async (_event, rawQuery, options) => {
    await ensureBootstrap()
    if (typeof rawQuery !== 'string') throw new Error('Ungültige Suchanfrage.')
    const query = rawQuery.trim().slice(0, 500)
    if (!query) return []
    const root = await assertCurrentVaultRoot()
    // A newer query with the same `supersede` key replaces one still running (typing); that one answers [].
    const supersede = typeof options?.supersede === 'string' ? options.supersede.slice(0, 40) : undefined
    return getVaultSearchIndex(root).search(query, { supersede, quick: options?.quick === true })
  })

  handle(IPC.saveDrawing, async (_event, payload) => {
    await ensureBootstrap()
    if (!isPlainObject(payload)) throw new Error('Ungültige Zeichnung.')
    const id = safeDrawingId(payload.id)
    const title = safeEntryName(payload.title, 'Zeichnung', { hidden: 'strip' })
    const png = payload.imageData === undefined ? null : decodePngDataUrl(payload.imageData)
    // A large drawing is parsed in the famd worker; only its top-level fields
    // come back. Parsing 320k samples here took about 0.25 s per save.
    const largeDrawing = typeof payload.drawingJson === 'string' && payload.drawingJson.length >= FAMD_ASYNC_CHARS
    const drawingDocument = largeDrawing
      ? await inspectDrawingJsonOffThread(payload.drawingJson)
      : validateDrawingJson(payload.drawingJson)
    const metadata = drawingLibraryMetadata(drawingDocument, id, new Date().toISOString())
    if (metadata.title !== title) {
      throw new Error('Der Zeichnungstitel stimmt nicht mit den Zeichnungsdaten überein.')
    }
    const { root, assetsDirectory } = await ensureInternalAssetsDirectory()
    const imagePath = path.join(assetsDirectory, `${id}.png`)
    const dataPath = path.join(assetsDirectory, `${id}.json`)
    const savedResult = () => ({
      ...metadata,
      imageRelativePath: toRelativePosix(root, imagePath),
      dataRelativePath: toRelativePosix(root, dataPath),
    })
    // An empty page with no undo step is what a board sends when the stored
    // page never loaded into it. Over a record or companion that still has
    // strokes, nothing is written; the renderer gets the usual result.
    if (refusesEmptyInkSave({
      document: drawingDocument,
      large: largeDrawing,
      ...(isUnexplainedEmptyPage(drawingDocument) ? await storedInkTexts(dataPath, payload.noteRelativePath) : {}),
    })) {
      console.warn('FaNotes: an empty handwriting page was not written over stored strokes.')
      return savedResult()
    }
    // Before the record of the drawing: where the file is not certainly this note's or PDF's, nothing of it is written.
    if (typeof payload.noteRelativePath === 'string' && payload.noteRelativePath.trim()) {
      const notePath = normalizeRelativePath(payload.noteRelativePath).split(path.sep).join('/')
      await beforeInkChange(notePath, undefined, () => assertInkPage(notePath, payload))
      await keepPdfFrame(notePath)
    }
    if (png) await queueFileWrite(imagePath, async () => atomicWrite(imagePath, png, { mode: 0o600 }))
    await queueFileWrite(dataPath, async () => {
      if (await keepOtherRecord(dataPath, payload.noteRelativePath)) await atomicWrite(dataPath, payload.drawingJson, { encoding: 'utf8', mode: 0o600 })
    })
    let inkSaved = {}
    if (typeof payload.noteRelativePath === 'string' && payload.noteRelativePath.trim()) {
      // The note opens its ink from the .famd first, so a failed embed is a
      // failed save: the renderer keeps the page dirty and writes it again.
      try {
        const notePath = normalizeRelativePath(payload.noteRelativePath).split(path.sep).join('/')
        assertNotePath(notePath)
        const famdRelativePath = companionNotePath(notePath, '.famd')
        await holdingNotes(notePath === famdRelativePath ? writtenWith(notePath) : [famdRelativePath], async () => {
          const { target: famdTarget } = await writableNoteInkFile(notePath)
          // Read the note text inside the companion queue, at every attempt. A snapshot
          // taken before is already stale once a text save or the sync lands first,
          // and writing it back would drop that text. Of a PDF or a `.famd` it is the
          // text in the very file that is rewritten: that one simply stays.
          const markdownPath = noteMarkdownSourcePath(notePath)
          const ownText = markdownPath === famdRelativePath
          inkSaved = await queueFileWrite(famdTarget, () => writeFamdCompanion(notePath, ownText ? null : async () => {
            const prose = await readOptionalNoteFile(markdownPath, noteByteLimit(markdownPath))
            // The text file is gone: the text in the companion is the last copy of it, and stays.
            return prose === null ? null : stripFamdPayload(prose)
          }, drawingDocument, {
            held: true,
            heldQueueTarget: famdTarget,
            ...(largeDrawing ? { inkJson: payload.drawingJson } : {}),
            ...(typeof payload.inkBase === 'string' ? { inkBase: payload.inkBase, late: payload.late === true, board: typeof payload.pageKey === 'string' } : {}),
            ...(isPlainObject(payload.grownMarks) ? { grownMarks: payload.grownMarks } : {}),
          }))
        })
      } catch (error) {
        throw new Error(`Handschrift konnte nicht in die Notiz geschrieben werden: ${error?.message ?? error}`)
      }
    }
    if (['linux', 'win32'].includes(process.platform) && typeof payload.noteRelativePath === 'string') {
      void require('./handwriting-learning.cjs').request(root, app.getPath('userData'), 'changed', payload.noteRelativePath).catch(() => {})
    }
    return { ...savedResult(), ...inkSaved }
  })

  handle(IPC.listDrawings, async () => {
    await ensureBootstrap()
    const { assetsDirectory } = await ensureInternalAssetsDirectory()
    const entries = await fsp.readdir(assetsDirectory, { withFileTypes: true })
    const drawings = []

    for (const entry of entries) {
      if (!entry.isFile() || path.extname(entry.name).toLocaleLowerCase('en-US') !== '.json') continue

      let id
      try {
        id = assertDrawingId(path.basename(entry.name, path.extname(entry.name)))
      } catch {
        continue
      }

      const dataPath = path.join(assetsDirectory, `${id}.json`)
      try {
        const [dataInfo, drawingJson] = await Promise.all([
          statRegularFileNoFollow(dataPath, MAX_DRAWING_JSON_BYTES),
          readRegularFileNoFollow(dataPath, MAX_DRAWING_JSON_BYTES).then((buffer) => buffer.toString('utf8')),
        ])
        const document = validateDrawingJson(drawingJson)
        drawings.push(drawingLibraryMetadata(document, id, dataInfo.mtime.toISOString()))
      } catch {
        // Ignore incomplete, oversized, linked or malformed records while
        // preserving all healthy drawings in the library.
      }
    }

    return drawings.sort(
      (left, right) =>
        Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
        left.title.localeCompare(right.title, 'de', { numeric: true, sensitivity: 'base' }),
    )
  })

  handle(IPC.readDrawing, async (_event, rawId) => {
    await ensureBootstrap()
    const id = assertDrawingId(rawId)
    const { assetsDirectory } = await ensureInternalAssetsDirectory()
    const dataPath = path.join(assetsDirectory, `${id}.json`)

    try {
      const [dataInfo, drawingJson] = await Promise.all([
        statRegularFileNoFollow(dataPath, MAX_DRAWING_JSON_BYTES),
        readRegularFileNoFollow(dataPath, MAX_DRAWING_JSON_BYTES).then((buffer) => buffer.toString('utf8')),
      ])
      const document = validateDrawingJson(drawingJson)
      return {
        ...drawingLibraryMetadata(document, id, dataInfo.mtime.toISOString()),
        drawingJson,
      }
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('Die gespeicherte Zeichnung wurde nicht gefunden.')
      throw new Error('Die gespeicherte Zeichnung ist beschädigt oder kann nicht sicher gelesen werden.')
    }
  })

  handle(IPC.readPdfSidePages, async (_event, relativePath) => {
    await ensureBootstrap()
    const notePath = assertPdfSideNotePath(relativePath)
    const root = await assertCurrentVaultRoot()
    const { target, archived } = await pdfSideFileFor(root, notePath)
    try {
      if (!archived && !isInsideRoot(root, await fsp.realpath(path.dirname(target)))) throw new Error('outside')
      return (await readRegularFileNoFollow(target, MAX_FAMD_BYTES)).toString('utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw new Error('Die leeren PDF-Seiten konnten nicht gelesen werden.')
    }
  })

  // Which frame a PDF note's ink lives in (see src/lib/pdfFrame.ts). A note written before the rotation fix has ink
  // without a marker and stays in the legacy frame; `record` stores the frame in the note once, so it is not
  // re-guessed after the first stroke of a blank note is saved.
  /** PDF -> the frame its page is shown in, while its file does not say it. It is written with the first ink, box or mark (`keepPdfFrame`). */
  const framesNotKept = new Map()
  const holdsPlaced = (payload) => Boolean(payload) && (
    inkHasMarks(payload.ink)
    || payloadHoldsPlacedText(payload) // the renderer's noteHoldsPlacedContent uses the same check
  )
  const writePdfFrame = (notePath, frame) => mutateFamdCompanion(notePath, () => ({ payload: { pdfFrame: frame === 'legacy' ? 1 : 2 } }))
  /** Before something somebody drew or set is saved on a PDF. Opening one writes nothing. */
  const keepPdfFrame = async (notePath) => {
    const frame = framesNotKept.get(notePath)
    if (!frame) return
    const source = await readNoteInkFile(notePath)
    const payload = source ? parseFamd(source, { unpack: false }).payload : null
    const known = payload?.pdfFrame === 1 || payload?.pdfFrame === 2
    // Ink that came from elsewhere meanwhile and does not say its frame is in the old one.
    if (!known && !(frame === 'page' && holdsPlaced(payload))) await writePdfFrame(notePath, frame)
    framesNotKept.delete(notePath)
  }

  // `later`: the window shows the PDF in the frame `record`; nothing is written until something is placed on it.
  handle(IPC.resolvePdfFrame, async (_event, relativePath, record, later) => {
    await ensureBootstrap()
    const notePath = assertPdfSideNotePath(relativePath)
    const root = await assertCurrentVaultRoot()
    // Without handwriting of its own (a note has the name) there is no frame to keep.
    const asked = await inkSideOf(notePath)
    if (asked && asked.row.show !== 'famd') return { frame: 'page', marked: false }
    // Loose handwriting beside the archive of the PDF is not what the page shows (`inkOfArchiveBeside`).
    const source = await readNoteInkFile(notePath).catch(() => null)
    const payload = source ? parseFamd(source, { unpack: false }).payload : null
    if (payload?.pdfFrame === 1 || payload?.pdfFrame === 2) return { frame: payload.pdfFrame === 1 ? 'legacy' : 'page', marked: true }
    let sideExists = false
    try { sideExists = (await fsp.lstat((await pdfSideFileFor(root, notePath)).target)).isFile() } catch { /* no side pages */ }
    const holds = holdsPlaced(payload)
    const frame = record === 'legacy' || record === 'page' ? record : (holds || sideExists ? 'legacy' : 'page')
    // Drawn on before the window had looked at every page of the PDF: then it is written now.
    if (later === true && (record === 'legacy' || (record === 'page' && !holds && !sideExists))) {
      framesNotKept.set(notePath, record)
      return { frame, marked: false }
    }
    if (record === 'legacy' || record === 'page') await writePdfFrame(notePath, record)
    return { frame, marked: record === 'legacy' || record === 'page' }
  })

  // `known`: the text of the file these pages come from (null: there was none). What the file has gained since stays (side-pages-save.cjs).
  // Answers with the text of the file when that is not `source`.
  handle(IPC.writePdfSidePages, async (_event, relativePath, source, known, of) => {
    await ensureBootstrap()
    const notePath = assertPdfSideNotePath(relativePath)
    if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > MAX_FAMD_BYTES) {
      throw new Error('Die leeren PDF-Seiten sind ungültig oder zu groß.')
    }
    const parsed = parseFamd(source)
    if (!parsed.payload || parsed.payload.ink?.kind !== PDF_SIDE_PAGES_KIND || !Array.isArray(parsed.payload.ink.ink)) {
      throw new Error('Die leeren PDF-Seiten sind ungültig.')
    }
    // Side pages without a frame of the PDF would stand for the old one. They are the PDF's also where `X.famd` is not.
    if (framesNotKept.has(notePath)) await assertInkNote(notePath, of?.inkBase, of?.late === true, true)
    await keepPdfFrame(notePath).catch((error) => { if (error?.code !== 'famd-owner') throw error })
    // The conversion holds the PDF while it takes its side pages along.
    return holdingNote(notePath, async () => {
      const root = await assertCurrentVaultRoot()
      await resolveVaultPath(notePath, { expected: 'file' })
      const side = await pdfSideFileFor(root, notePath)
      if (!side.archived) {
        const segments = pdfSideSegments(notePath)
        await ensurePdfSideDirectory(root, segments.slice(0, -1).join('/'))
      }
      const target = side.target
      return queueFileWrite(target, async () => {
        // `of`: the PDF these pages were drawn beside, as an ink save says it (`inkBase`, `late`).
        await assertInkNote(notePath, of?.inkBase, of?.late === true, true)
        let text = source
        const existing = await readRegularFileNoFollow(target, MAX_FAMD_BYTES).then((bytes) => bytes.toString('utf8'), (error) => { if (error?.code === 'ENOENT') return null; throw error })
        if (known !== null && typeof known !== 'string') assertReplaceable(existing)
        else {
          const next = composeSidePages({ existing, source, known })
          text = next.text
          if (Buffer.byteLength(text, 'utf8') > MAX_FAMD_BYTES) throw new Error('Die leeren PDF-Seiten sind ungültig oder zu groß.')
          if (!next.changed) return text === source ? true : text
        }
        await atomicWrite(target, text, { encoding: 'utf8', mode: 0o600 })
        return text === source ? true : text
      })
    })
  })

  // The search's reading of a page, named by its ink. It stays on this device and changes no note.
  handle(IPC.hasInkReading, async (_event, key) => inkReadings().has(key))
  handle(IPC.saveInkReading, async (_event, key, text) => {
    await inkReadings().save(key, text)
    await vaultSearchIndex?.readingSaved(key)
  })
  // The next page of the vault whose handwriting this device has not read (see useBackgroundReading.ts). Null: none left.
  handle(IPC.nextUnreadInk, async (event, failed) => {
    await ensureBootstrap()
    if (otherWindowInUse(event.sender)) return { wait: 5_000 }
    // One window reads for all, or two would read the same page.
    if (backgroundInkReader && backgroundInkReader !== event.sender && !backgroundInkReader.isDestroyed()) return { wait: 60_000 }
    backgroundInkReader = event.sender
    const skip = new Set(Array.isArray(failed) ? failed : [])
    const index = getVaultSearchIndex(await assertCurrentVaultRoot())
    return inkReadingsModule.nextUnreadPage(index, inkReadings(), (key) => skip.has(key))
  })

  // The name of a note without handwriting, or (`unread`) of one whose handwriting is still on its way.
  handle(IPC.readBareInk, async (_event, relativePath, unread) => {
    await ensureBootstrap()
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const note = await openedNoteFacts(notePath)
    if (note && unread === true) return inkVersions.addUnread(note)
    return note && !(await loadFamdCompanion(notePath))?.ink ? inkVersions.addBare(note) : null
  })
  handle(IPC.readInkJudgement, async (_event, relativePath, base) => {
    await ensureBootstrap()
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    return typeof base === 'string' ? (await judgeInkNote(notePath, base, true)).verdict : 'unsure'
  })
  // The open tab shows the text of this file now (`shown`: its fingerprint; null for a PDF). `seen`: the versions of its pages without unsaved strokes.
  handle(IPC.inkNoteTaken, async (_event, relativePath, shown, seen) => {
    await ensureBootstrap()
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    let text = null
    const note = await noteFacts(notePath, (source) => { text = noteTextFingerprint(stripFamdPayload(stripBom(source))) })
    // As a rule every page is on this version already: then its handwriting is not read.
    if (!note || text !== shown || !inkVersions.knowsOlder(note)) return
    inkVersions.noteTaken(await inkNoteNow(notePath, note), Array.isArray(seen) ? seen.filter((name) => typeof name === 'string') : [])
  })

  handle(IPC.readFamdInk, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const famdRelative = companionNotePath(notePath, '.famd')
    const { loaded, inkVersion } = await loadCompanionVersion(notePath)
    if (!loaded?.ink) {
      const asked = await inkSideOf(notePath)
      if (asked?.row.show === 'none') return null
      const markdownPath = noteMarkdownSourcePath(notePath)
      return recordInkOfNote(notePath, null, noteInkMarkerId(loaded?.markdown ?? await readOptionalNoteFile(markdownPath, noteByteLimit(markdownPath))))
    }
    // The embedded ink is the note's own page. Report it under the library id
    // the note's ink marker points at, so the renderer's next save updates
    // that record instead of a `famd-ink` record shared by every note.
    const parsed = { markdown: loaded.markdown, payload: loaded }
    const markerId = noteInkMarkerId(parsed.markdown)
    const document = (companionInkNeedsRecord(loaded) ? await recordInkOfNote(notePath, loaded.ink, markerId) : null) ?? readCompanionInkDocument(loaded, famdRelative, markerId ?? null)
    return document && { ...document, inkVersion }
  })

  // Account statistics: one file per device in `.fanotes/stats/` (see src/lib/accountStats.ts). Synced like any vault file.
  handle(IPC.readAccountStats, async () => {
    await ensureBootstrap()
    const root = await assertCurrentVaultRoot()
    const directory = path.join(await ensureInternalVaultDirectory(root), 'stats')
    let names = []
    try {
      names = await fsp.readdir(directory)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
      throw error
    }
    const out = []
    for (const name of names.filter((entry) => ACCOUNT_STATS_NAME.test(entry)).sort().slice(0, 200)) {
      try {
        const text = (await readRegularFileNoFollow(path.join(directory, name), ACCOUNT_STATS_MAX_BYTES)).toString('utf8')
        out.push({ device: name.slice(0, -'.json'.length), text })
      } catch {
        // Too big, a link or unreadable: statistics only, the other devices still count. It is reported so that a
        // device never replaces its own unreadable file with an empty one.
        out.push({ device: name.slice(0, -'.json'.length), text: '', unreadable: true })
      }
    }
    return out
  })

  handle(IPC.writeAccountStats, async (_event, device, text) => {
    await ensureBootstrap()
    if (typeof device !== 'string' || !ACCOUNT_STATS_NAME.test(`${device}.json`)) throw new Error('Ungültige Geräte-ID für die Statistik.')
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > ACCOUNT_STATS_MAX_BYTES) throw new Error('Die Statistik ist zu groß.')
    let parsed = null
    try { parsed = JSON.parse(text) } catch { parsed = null }
    if (!parsed || parsed.format !== 'fanotes-account-stats' || parsed.device !== device) throw new Error('Die Statistik ist ungültig.')
    const root = await assertCurrentVaultRoot()
    const directory = path.join(await ensureInternalVaultDirectory(root), 'stats')
    const info = await fsp.lstat(directory).catch((error) => {
      if (error?.code === 'ENOENT') return null
      throw error
    })
    if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error('Der Statistik-Ordner ist unsicher.')
    if (!info) await makeFolders(directory, { mode: 0o700 })
    await atomicWrite(path.join(directory, `${device}.json`), text, { encoding: 'utf8', mode: 0o600 })
    return true
  })

  handle(IPC.readNotePageStats, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    // The statistics page asks for every note. A stat is cheap; parsing a companion with ink is not.
    const famdRelative = companionNotePath(notePath, '.famd')
    let signature = null
    const lone = await loneInkFile(notePath).catch(() => null)
    try {
      const { target } = lone ?? await noteInkFile(notePath)
      const info = target ? await statRegularFileNoFollow(target, MAX_FAMD_BYTES) : null
      if (info) signature = `${info.mtimeMs}:${info.size}`
    } catch { signature = null }
    if (!signature) return currentVaultPath ? localPageStats().get(currentVaultPath, notePath) : null
    const known = signature ? pageStatsByCompanion.get(famdRelative) : null
    if (lone && known?.signature === signature) return known.pageStats
    const alone = lone && await loadFamdCompanion(notePath, { target: lone.target, apart: false })
    // Handwriting on a PDF that is not here under this very name: that is asked.
    const plain = alone && (path.extname(notePath) === '.pdf' || !alone.ink?.pdfLayout) ? alone : null
    // Of a note whose file may be a PDF's they are kept on this device (`keepStatsBeside`).
    const beside = !plain && (await inkSideOf(notePath))?.row.writeText === 'md' ? localPageStats().get(currentVaultPath, notePath) : null
    if (beside) return beside
    if (!plain && known && known.signature === signature) return known.pageStats
    const loaded = plain ?? await loadFamdCompanion(notePath)
    const pageStats = loaded?.pageStats ?? null
    if (signature) {
      pageStatsByCompanion.delete(famdRelative)
      pageStatsByCompanion.set(famdRelative, { signature, pageStats })
      while (pageStatsByCompanion.size > 20000) pageStatsByCompanion.delete(pageStatsByCompanion.keys().next().value)
    }
    return pageStats
  })

  // Which file a PDF note has now: the same words after a rename, others once a file was put in its place or rewritten.
  handle(IPC.notePdfFile, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string' || path.extname(relativePath).toLocaleLowerCase('en-US') !== '.pdf') throw new Error('Ungültiger Dateipfad.')
    const { target } = await resolveVaultPath(relativePath, { expected: 'file' })
    const info = await fsp.lstat(target)
    return `${info.ino}:${info.size}:${info.mtimeMs}`
  })

  handle(IPC.readNotePaperStyle, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const loaded = await loadFamdCompanion(notePath)
    return isPaperStyle(loaded?.paperStyle) ? loaded.paperStyle : null
  })

  handle(IPC.setNotePaperStyle, async (_event, relativePath, paperStyle) => {
    await ensureBootstrap()
    if (!isPaperStyle(paperStyle)) throw new Error('Diese Papierart wird nicht unterstützt.')
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    return mutateFamdCompanion(notePath, ({ payload }) => {
      const ink = payload.ink && typeof payload.ink === 'object'
        ? { ...payload.ink, paperStyle }
        : payload.ink ?? null
      return { payload: { ink, paperStyle }, result: paperStyle }
    })
  })

  handle(IPC.readNoteLinks, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const loaded = await loadFamdCompanion(notePath)
    return loaded?.noteLinks ?? []
  })

  // `rawBase`: the list the window knew. What another device or window added since stays (listMerge.mjs). Without it the list
  // adds and changes entries, and none is removed.
  handle(IPC.writeNoteLinks, async (_event, relativePath, rawLinks, rawBase) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const own = (list) => parseNoteLinks(list).map((link) => ({ ...link, sourcePath: sharedEntryPath(notePath) }))
    const links = own(rawLinks)
    return mutateFamdCompanion(notePath, ({ payload }) => {
      const next = own(mergeListById(own(rawBase), links, own(payload.noteLinks), { moves: LINK_PLACE_FIELDS }))
      return { payload: { noteLinks: next }, result: next }
    })
  })

  handle(IPC.readNoteBackups, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const loaded = await loadFamdCompanion(notePath)
    return backupsWith(notePath, loaded?.noteBackups)
  })

  handle(IPC.readNoteBackupSummary, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const summaryOf = (list) => {
      const entries = list.map((snapshot) => ({ id: snapshot.id, createdAt: snapshot.createdAt, ...(snapshot.label ? { label: snapshot.label } : {}), chars: snapshot.content.length }))
      return entries.length ? { notePath, entries } : null
    }
    if (currentVaultPath && (await localNoteBackups().read(currentVaultPath, notePath).catch(() => [])).length) {
      return summaryOf(await backupsWith(notePath, (await loadFamdCompanion(notePath).catch(() => null))?.noteBackups))
    }
    const famdRelative = companionNotePath(notePath, '.famd')
    let signature = null
    try {
      const { target } = await noteInkFile(notePath)
      const info = target ? await statRegularFileNoFollow(target, MAX_FAMD_BYTES) : null
      if (info) signature = `${info.mtimeMs}:${info.size}`
    } catch { signature = null }
    if (!signature) return null
    const known = backupSummaryByCompanion.get(famdRelative)
    if (known && known.signature === signature) return known.summary
    let summary = null
    // Cheap precheck: most companions hold only ink or statistics. Skip the parse for them.
    const raw = await readNoteInkFile(notePath).catch(() => null)
    if (raw && raw.includes('noteBackups')) {
      const loaded = await loadFamdCompanion(notePath)
      summary = summaryOf(loaded?.noteBackups ?? [])
    }
    backupSummaryByCompanion.delete(famdRelative)
    backupSummaryByCompanion.set(famdRelative, { signature, summary })
    while (backupSummaryByCompanion.size > 20000) backupSummaryByCompanion.delete(backupSummaryByCompanion.keys().next().value)
    return summary
  })

  // `whole` (shares): handwriting that is there but cannot be read is an error, not "none".
  handle(IPC.readNoteCompanion, async (_event, relativePath, whole) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const { loaded, inkVersion } = await loadCompanionVersion(notePath)
    if (whole === true && !loaded?.updatedAt) {
      // No payload was found: there is no such file, or it is damaged (also emptied or filled with zeros by a power cut).
      const source = await readNoteInkFile(notePath)
      const companion = path.extname(notePath).toLocaleLowerCase('en-US') !== '.famd'
      if (typeof source === 'string' && (loaded?.damaged || newerFamd(source) || famdIsDamaged(source, { parseFamd, companion }))) throw new Error('The handwriting of the note is damaged.')
    }
    if (!loaded) {
      const localStats = currentVaultPath ? localPageStats().get(currentVaultPath, notePath) : null
      const kept = await backupsWith(notePath, []).catch(() => [])
      return localStats || kept.length
        ? { ink: null, pageStats: localStats, paperStyle: null, noteLinks: [], noteBackups: kept, textFields: [], annotations: [] }
        : null
    }
    const famdRelative = companionNotePath(notePath, '.famd')
    let ink = null
    if (loaded.ink) {
      try {
        ink = (companionInkNeedsRecord(loaded) ? await recordInkOfNote(notePath, loaded.ink, noteInkMarkerId(loaded.markdown)) : null)
          ?? readCompanionInkDocument(loaded, famdRelative)
      } catch (error) {
        if (whole === true) throw error
        ink = null
      }
    }
    return {
      ink: ink && { ...ink, inkVersion },
      pageStats: ((await inkSideOf(notePath))?.row.writeText === 'md' ? localPageStats().get(currentVaultPath, notePath) : null) ?? loaded.pageStats ?? null,
      paperStyle: isPaperStyle(loaded.paperStyle) ? loaded.paperStyle : null,
      noteLinks: loaded.noteLinks ?? [],
      noteBackups: await backupsWith(notePath, loaded.noteBackups).catch(() => loaded.noteBackups ?? []),
      textFields: loaded.textFields ?? [],
      annotations: loaded.annotations ?? [],
    }
  })

  handle(IPC.writeNoteBackups, async (_event, relativePath, rawBackups, rawBase) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const own = (list) => parseNoteBackups(list).map((snapshot) => ({ ...snapshot, notePath }))
    const backups = own(rawBackups)
    const vault = currentVaultPath
    const kept = own(await localNoteBackups().read(vault, notePath))
    // A backup is text: it needs no place in a file that is, or may be, the handwriting of a PDF.
    const asked = await inkSideOf(notePath)
    if (asked && (asked.row.write !== 'famd' || asked.row.writeText === 'md')) {
      return holdingNote(companionNotePath(notePath, '.famd'), async () => {
        const loaded = await loadFamdCompanion(notePath).catch(() => null)
        const next = own(mergeListById(own(rawBase), backups, own(await backupsWith(notePath, loaded?.noteBackups))))
        await localNoteBackups().write(vault, notePath, next)
        return next
      })
    }
    const written = await mutateFamdCompanion(notePath, ({ payload }) => {
      const known = new Set((payload.noteBackups ?? []).map((item) => item.id))
      const next = own(mergeListById(own(rawBase), backups, own([...(payload.noteBackups ?? []), ...kept.filter((item) => !known.has(item.id))])))
      return { payload: { noteBackups: next }, result: next }
    })
    if (kept.length) await localNoteBackups().write(vault, notePath, [])
    return written
  })

  handle(IPC.writeNoteTextFields, async (_event, relativePath, rawFields) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const fields = parseNoteTextFields(rawFields)
    await keepPdfFrame(notePath)
    return mutateFamdCompanion(notePath, () => ({ payload: { textFields: fields }, result: fields }))
  })

  // One window's text box changes (adds, edits, deletes), merged box by box into
  // what is on disk right now. The read happens inside the per-file write queue,
  // so two windows, or a sync that landed a moment ago, never lose each other's
  // boxes. Without changes it only reads the stored boxes (null: no companion yet).
  handle(IPC.mergeNoteTextFields, async (_event, relativePath, rawOps) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const ops = parseNoteTextFieldOps(rawOps)
    if (!ops.upserts.length && !ops.deletes.length) {
      const loaded = await loadFamdCompanion(notePath)
      return loaded ? (loaded.textFields ?? []) : null
    }
    await keepPdfFrame(notePath)
    return mutateFamdCompanion(notePath, ({ payload }) => {
      const merged = applyNoteTextFieldOps(payload.textFields, payload.textFieldTombstones, ops, Date.now())
      return { payload: { textFields: merged.fields, textFieldTombstones: merged.tombstones }, result: merged.fields }
    })
  })

  handle(IPC.writeNoteAnnotations, async (_event, relativePath, rawList, rawBase) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Notizpfad.')
    const notePath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(notePath)
    const list = parseNoteAnnotations(rawList)
    await keepPdfFrame(notePath)
    return mutateFamdCompanion(notePath, ({ payload }) => {
      const next = parseNoteAnnotations(mergeAnnotations(parseNoteAnnotations(rawBase), list, parseNoteAnnotations(payload.annotations)))
      return { payload: { annotations: next }, result: next }
    })
  })

  handle(IPC.readSubjectBooks, async () => {
    // The renderer asks before first-run onboarding is done; there are no books yet, so answer empty instead of throwing.
    await ensureBootstrap({ allowOnboarding: true })
    if (currentOnboardingRequired) return []
    const root = await assertCurrentVaultRoot()
    return booksWithPaths(await readSubjectBooksFromVault(root), localEntryPath)
  })

  handle(IPC.writeSubjectBooks, async (_event, rawBooks) => {
    await ensureBootstrap()
    const root = await assertCurrentVaultRoot()
    return booksWithPaths(await writeSubjectBooksToVault(root, rawBooks), localEntryPath)
  })

  handle(IPC.readToolbarProfiles, async () => {
    await ensureBootstrap({ allowOnboarding: true })
    if (currentOnboardingRequired) return { version: 1 }
    const root = await assertCurrentVaultRoot()
    return toolbarWithPaths(await readToolbarProfilesFromVault(root), localEntryPath)
  })

  handle(IPC.writeToolbarProfiles, async (_event, rawDocument) => {
    await ensureBootstrap()
    if (typeof rawDocument !== 'object' || rawDocument === null || Array.isArray(rawDocument)) throw new Error('Ungültige Werkzeugleisten-Profile.')
    const requestedVaultGeneration = currentVaultGeneration
    const root = await assertCurrentVaultRoot()
    const document = toolbarWithPaths({ ...rawDocument, version: 1 }, sharedEntryPath)
    return toolbarWithPaths(await mutateToolbarProfiles(root, requestedVaultGeneration, () => document), localEntryPath)
  })

  handle(IPC.readSchoolSubjects, async () => {
    await ensureBootstrap({ allowOnboarding: true })
    if (currentOnboardingRequired) return schoolSubjects.normalizeSubjects(null)
    return subjectsWithPaths(await readSchoolSubjectsFromVault(await assertCurrentVaultRoot()), localEntryPath)
  })

  // The renderer sends the entries it changed; the file's other entries (other devices, Kanti+) stay as they are.
  handle(IPC.writeSchoolSubjects, async (_event, rawEntries) => {
    await ensureBootstrap()
    if (typeof rawEntries !== 'object' || rawEntries === null || Array.isArray(rawEntries)) throw new Error('Ungültige Fächerzuordnung.')
    const requestedVaultGeneration = currentVaultGeneration
    const root = await assertCurrentVaultRoot()
    const incoming = subjectsWithPaths(schoolSubjects.normalizeSubjects({ subjects: rawEntries }), sharedEntryPath).subjects
    return subjectsWithPaths(await mutateSchoolSubjects(root, requestedVaultGeneration, (doc) => {
      if (!Object.keys(incoming).length) return null
      const subjects = { ...doc.subjects }
      for (const [key, entry] of Object.entries(incoming)) subjects[key] = { ...(subjects[key] || {}), ...entry }
      return { ...doc, subjects }
    }), localEntryPath)
  })

  handle(IPC.importSubjectBook, async (_event, rawSubjectPath) => {
    await ensureBootstrap()
    if (typeof rawSubjectPath !== 'string' || !rawSubjectPath.trim()) {
      throw new Error('Wähle zuerst ein Fach für das Buch.')
    }
    const subjectPath = normalizeRelativePath(rawSubjectPath).split(path.sep).join('/')
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'PDF-Buch zum Fach hinzufügen',
      buttonLabel: 'Buch hinzufügen',
      properties: ['openFile'],
      filters: [{ name: 'PDF-Dokumente', extensions: ['pdf'] }],
    }))
    if (result.canceled || result.filePaths.length !== 1) return null
    const selectedPath = result.filePaths[0]
    if (path.extname(selectedPath).toLocaleLowerCase('en-US') !== '.pdf') {
      throw new Error('Es können nur PDF-Dateien als Buch hinzugefügt werden.')
    }
    const format = WORKSHEET_FORMATS.get('.pdf')
    if (!format) throw new Error('PDF-Bücher sind in dieser Version nicht verfügbar.')
    const source = await readRegularFileNoFollow(selectedPath, format.maxBytes)
    if (!source.length) throw new Error('Die ausgewählte PDF-Datei ist leer.')
    validateWorksheetBytes(source, '.pdf')
    const { root, target: parentTarget } = await resolveVaultPath(subjectPath, { expected: 'directory', asContent: true })
    const title = safeEntryName(splitName(path.basename(selectedPath)).stem, localizeText('Buch', currentUiLanguage()), { hidden: 'strip' })
    if (await newNotesAreArchives(root, subjectPath)) return createFanotePdfNote(root, parentTarget, occupiedRootsOf(root, subjectPath, parentTarget), subjectPath, title, source)
    const desiredName = `${title}.pdf`
    const occupied = await siblingNames(parentTarget)
    let candidate = desiredName
    for (let number = 1; number <= 10000; number += 1) {
      candidate = numberedName(desiredName, number)
      const famdName = `${splitName(candidate).stem}.famd`
      const candidateKey = candidate.normalize('NFC').toLocaleLowerCase('de-DE')
      const famdKey = famdName.normalize('NFC').toLocaleLowerCase('de-DE')
      if (occupied.has(candidateKey) || occupied.has(famdKey) || stemGroupTaken(candidate, occupied)) continue
      const absolutePath = path.join(parentTarget, candidate)
      try {
        await queueFileWrite(absolutePath, async () => atomicWrite(absolutePath, source, { mode: 0o600, exclusive: true }))
        const info = await fsp.lstat(absolutePath)
        const entry = folderLocations.assignLogical(entryFromStat(root, absolutePath, info), subjectPath, candidate)
        try {
          await writeFamdCompanion(entry.relativePath, '')
        } catch (error) {
          console.warn('FaNotes: .famd-Begleiter zum Fachbuch fehlte:', error?.message ?? error)
        }
        return { relativePath: entry.relativePath, entry }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
    }
    throw new Error('Es konnte kein eindeutiger Buchname erzeugt werden.')
  })

  handle(IPC.openSubjectBookPopout, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Buchpfad.')
    const bookPath = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertNotePath(bookPath)
    if (path.extname(bookPath).toLocaleLowerCase('en-US') !== '.pdf') {
      throw new Error('Nur ein PDF-Buch kann auspoppen.')
    }
    if (subjectBookWindow && !subjectBookWindow.isDestroyed()) {
      subjectBookWindow.focus()
      const current = subjectBookWindow.webContents.getURL()
      const nextHash = `#subject-book=${encodeURIComponent(bookPath)}`
      if (!current.includes(nextHash)) await subjectBookWindow.loadURL(`${current.split('#')[0]}${nextHash}`)
      return { open: true, bookPath }
    }
    subjectBookWindow = new BrowserWindow({
      width: 980,
      height: 1080,
      minWidth: 420,
      minHeight: 360,
      show: true,
      backgroundColor: '#f7f6f3',
      title: localizeText('Buch', currentUiLanguage()),
      ...linuxWindowFrameOptions(),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: true,
        spellcheck: false,
      },
    })
    subjectBookWindow.setMenuBarVisibility(false)
    auditTitles.follow(subjectBookWindow, { page: true })
    if (tilingSession) applyTilingPageLayout(subjectBookWindow)
    forwardLockedSheetZoom(subjectBookWindow.webContents)
    subjectBookWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
    subjectBookWindow.webContents.on('will-navigate', (event, navigationUrl) => {
      if (!isTrustedRendererNavigation(navigationUrl)) event.preventDefault()
    })
    subjectBookWindow.webContents.setWindowOpenHandler(({ url }) => {
      void openExternalSafely(url).catch(() => {})
      return { action: 'deny' }
    })
    const popoutWindow = subjectBookWindow
    // The pop-out saves its ink before it goes, like the main window, and asks itself when it cannot.
    popoutWindow.on('close', (event) => {
      if (closeAllowedWindows.has(popoutWindow) || popoutWindow.webContents.isDestroyed() || popoutWindow.webContents.isCrashed()) return
      event.preventDefault()
      writeCapture.arm()
      popoutWindow.webContents.send(IPC.beforeClose, {})
      if (popoutCloseTimer) clearTimeout(popoutCloseTimer)
      // No answer (hung, or still loading): what it handed over is kept, then it closes.
      popoutCloseTimer = setTimeout(() => {
        popoutCloseTimer = null
        if (popoutWindow.isDestroyed()) return
        unsavedStore.save({ vaultPath: currentVaultPath, items: collectUnsaved(null, { hung: true, only: BOOK_WINDOW }), owner: BOOK_WINDOW })
        // Also the pages it had stored before.
        keepUnsavedForNextStart(BOOK_WINDOW)
        closeAllowedWindows.add(popoutWindow)
        popoutWindow.destroy()
      }, POPOUT_CLOSE_TIMEOUT_MS)
    })
    popoutWindow.on('closed', () => {
      if (popoutCloseTimer) { clearTimeout(popoutCloseTimer); popoutCloseTimer = null }
      popoutFlushed?.()
      if (subjectBookWindow !== popoutWindow && subjectBookWindow) return
      subjectBookWindow = null
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('fanotes:subject-book-popout-closed')
      }
    })
    const hash = `#subject-book=${encodeURIComponent(bookPath)}`
    const devUrl = trustedDevUrl()
    if (devUrl) await subjectBookWindow.loadURL(`${devUrl}${hash}`)
    else await subjectBookWindow.loadURL(`${pathToFileURL(rendererFilePath()).href}${hash}`)
    return { open: true, bookPath }
  })

  handle(IPC.closeSubjectBookPopout, async () => {
    closeSubjectBookPopoutWindow()
    return { open: false }
  })

  handle(IPC.importWorksheet, async () => {
    await ensureBootstrap()
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'Bild oder PDF als Arbeitsblatt importieren',
      buttonLabel: 'Arbeitsblatt importieren',
      properties: ['openFile'],
      filters: [
        { name: 'Arbeitsblätter', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif'] },
        { name: 'PDF-Dokumente', extensions: ['pdf'] },
        { name: 'Bilder', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
      ],
    }))
    if (result.canceled || result.filePaths.length !== 1) return null
    const selectedPath = result.filePaths[0]
    const extension = path.extname(selectedPath).toLocaleLowerCase('en-US')
    const format = WORKSHEET_FORMATS.get(extension)
    if (!format) throw new Error('Es werden PDF-, PNG-, JPEG-, WebP- und GIF-Arbeitsblätter unterstützt.')
    const source = await readRegularFileNoFollow(selectedPath, format.maxBytes)
    return createWorksheetFromBuffer(source, extension, path.basename(selectedPath))
  })

  const createWorksheetFromBuffer = async (source, extension, titleHint) => {
    const format = WORKSHEET_FORMATS.get(extension)
    if (!format) throw new Error('Es werden PDF-, PNG-, JPEG-, WebP- und GIF-Arbeitsblätter unterstützt.')
    if (!source.length) throw new Error('Das ausgewählte Arbeitsblatt ist leer.')
    validateWorksheetBytes(source, extension)
    const id = crypto.randomUUID()
    const title = safeEntryName(splitName(titleHint || `Bild-${id.slice(0, 8)}`).stem, 'Arbeitsblatt', { hidden: 'strip' })
    const { root, worksheetsDirectory } = await ensureInternalWorksheetsDirectory()
    const sourcePath = path.join(worksheetsDirectory, `${id}${extension}`)
    const dataPath = path.join(worksheetsDirectory, `${id}.json`)
    const now = new Date().toISOString()
    const document = validateWorksheetDocument({
      schemaVersion: 1,
      id,
      title,
      kind: format.kind,
      mimeType: format.mimeType,
      sourceRelativePath: toRelativePosix(root, sourcePath),
      dataRelativePath: toRelativePosix(root, dataPath),
      createdAt: now,
      updatedAt: now,
      textBoxes: [],
      highlights: [],
    }, id)
    const serialized = `${JSON.stringify(document, null, 2)}\n`
    try {
      await queueFileWrite(sourcePath, async () => atomicWrite(sourcePath, source, { mode: 0o600 }))
      await queueFileWrite(dataPath, async () => atomicWrite(dataPath, serialized, { encoding: 'utf8', mode: 0o600 }))
    } catch (error) {
      await fsp.rm(sourcePath, { force: true }).catch(() => {})
      await fsp.rm(dataPath, { force: true }).catch(() => {})
      throw error
    }
    return document
  }

  handle(IPC.importPdfNote, async (_event, rawParentPath) => {
    await ensureBootstrap()
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'PDF als Notiz importieren',
      buttonLabel: 'PDF importieren',
      properties: ['openFile'],
      filters: [{ name: 'PDF-Dokumente', extensions: ['pdf'] }],
    }))
    if (result.canceled || result.filePaths.length !== 1) return null
    const selectedPath = result.filePaths[0]
    const extension = path.extname(selectedPath).toLocaleLowerCase('en-US')
    if (extension !== '.pdf') throw new Error('Es können nur PDF-Dateien als PDF-Notiz importiert werden.')
    const format = WORKSHEET_FORMATS.get('.pdf')
    if (!format) throw new Error('PDF-Notizen sind in dieser Version nicht verfügbar.')
    const source = await readRegularFileNoFollow(selectedPath, format.maxBytes)
    if (!source.length) throw new Error('Die ausgewählte PDF-Datei ist leer.')
    validateWorksheetBytes(source, '.pdf')
    return createPdfNoteFromSource(source, rawParentPath, path.basename(selectedPath))
  })

  handle(IPC.createPdfNoteFromBytes, async (_event, payload) => {
    await ensureBootstrap()
    const format = WORKSHEET_FORMATS.get('.pdf')
    if (!format) throw new Error('PDF-Notizen sind in dieser Version nicht verfügbar.')
    const source = coerceWorksheetBytes(payload?.bytes, format.maxBytes)
    if (!source.length) throw new Error('Das PDF ist leer.')
    validateWorksheetBytes(source, '.pdf')
    const name = typeof payload?.name === 'string' && payload.name.trim() ? payload.name : 'PDF-Notiz.pdf'
    return createPdfNoteFromSource(source, payload?.parentPath, name)
  })

  // ---- "Insert PDF" into an existing note (renderer: src/lib/pdfInsert.ts) ----
  // Asks for one PDF and returns its bytes; the renderer shows the page dialog before anything is stored.
  handle(IPC.pickPdfToInsert, async () => {
    await ensureBootstrap()
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'PDF in die Notiz einfügen',
      buttonLabel: 'PDF einfügen',
      properties: ['openFile'],
      filters: [{ name: 'PDF-Dokumente', extensions: ['pdf'] }],
    }))
    if (result.canceled || result.filePaths.length !== 1) return null
    const selectedPath = result.filePaths[0]
    if (path.extname(selectedPath).toLocaleLowerCase('en-US') !== '.pdf') throw new Error('Es können nur PDF-Dateien eingefügt werden.')
    const source = await readRegularFileNoFollow(selectedPath, MAX_PDF_FILE_BYTES, 'Das PDF ist größer als 512 MB und kann nicht eingefügt werden.')
    if (!source.length) throw new Error('Die ausgewählte PDF-Datei ist leer.')
    validateWorksheetBytes(source, '.pdf')
    return { name: path.basename(selectedPath), bytes: source }
  })

  const pdfAppendBackupDirectory = (root, relativePath) => path.join(
    root, INTERNAL_VAULT_DIRECTORY, 'history', crypto.createHash('sha1').update(relativePath.replace(/\\/gu, '/')).digest('hex'),
  )
  const sha256Of = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

  // Replaces the PDF of a PDF note by the same PDF with pages appended. The write only happens when the file on disk is
  // still the one the renderer read (sync or another window may have changed it), and the old bytes are kept next to
  // the note's history (not synced) so the step can be taken back.
  handle(IPC.appendPdfNoteBytes, async (_event, payload) => {
    await ensureBootstrap()
    if (!isPlainObject(payload) || typeof payload.relativePath !== 'string' || !/^[a-f0-9]{64}$/u.test(payload.expectedSha256 ?? '')) {
      throw new Error('Ungültige Anfrage zum Anhängen von PDF-Seiten.')
    }
    if (path.extname(payload.relativePath).toLocaleLowerCase('en-US') !== '.pdf') throw new Error('Nur PDF-Notizen können PDF-Seiten aufnehmen.')
    const next = coerceWorksheetBytes(payload.bytes, MAX_PDF_FILE_BYTES)
    if (!next.length) throw new Error('Das PDF ist leer.')
    validateWorksheetBytes(next, '.pdf')
    const logical = normalizeRelativePath(payload.relativePath).split(path.sep).join('/')
    return holdingNote(logical, async () => {
      const { root, target } = await resolveVaultPath(payload.relativePath, { expected: 'file', asContent: true })
      return queueFileWrite(target, async () => {
        const current = await readRegularFileNoFollow(target, MAX_PDF_FILE_BYTES, 'Das PDF ist größer als 512 MB.')
        if (sha256Of(current) !== payload.expectedSha256) {
          throw new Error('Das PDF hat sich inzwischen geändert (zum Beispiel durch die Synchronisierung). Es wurde nichts verändert; füge die Seiten bitte noch einmal ein.')
        }
        const directory = pdfAppendBackupDirectory(root, logical)
        await makeFolders(directory, { mode: 0o700 })
        const backupId = `append-${Date.now()}-${payload.expectedSha256.slice(0, 8)}.pdf`
        await atomicWrite(path.join(directory, backupId), current, { mode: 0o600 })
        await atomicWrite(target, next, { mode: 0o600 })
        // Keep the last few pre-append copies; they can be large.
        const kept = (await fsp.readdir(directory).catch(() => [])).filter((name) => /^append-\d+-[a-f0-9]{8}\.pdf$/u.test(name)).sort()
        for (const name of kept.slice(0, Math.max(0, kept.length - 3))) await fsp.rm(path.join(directory, name), { force: true }).catch(() => {})
        return { sha256: sha256Of(next), backupId, size: next.length }
      })
    })
  })

  // Takes an append back: only when the PDF on disk is still exactly the result of that append.
  handle(IPC.restorePdfNoteBytes, async (_event, payload) => {
    await ensureBootstrap()
    if (!isPlainObject(payload) || typeof payload.relativePath !== 'string' || !/^append-\d+-[a-f0-9]{8}\.pdf$/u.test(payload.backupId ?? '') || !/^[a-f0-9]{64}$/u.test(payload.expectedSha256 ?? '')) {
      throw new Error('Ungültige Anfrage zum Zurücknehmen.')
    }
    const logical = normalizeRelativePath(payload.relativePath).split(path.sep).join('/')
    return holdingNote(logical, async () => {
      const { root, target } = await resolveVaultPath(payload.relativePath, { expected: 'file', asContent: true })
      const backupPath = path.join(pdfAppendBackupDirectory(root, logical), payload.backupId)
      return queueFileWrite(target, async () => {
        const current = await readRegularFileNoFollow(target, MAX_PDF_FILE_BYTES, 'Das PDF ist größer als 512 MB.')
        if (sha256Of(current) !== payload.expectedSha256) {
          throw new Error('Das PDF wurde seit dem Einfügen verändert; die Seiten bleiben, damit nichts verloren geht.')
        }
        const previous = await readRegularFileNoFollow(backupPath, MAX_PDF_FILE_BYTES, 'Die Sicherung ist zu groß.')
        validateWorksheetBytes(previous, '.pdf')
        await atomicWrite(target, previous, { mode: 0o600 })
        return { sha256: sha256Of(previous) }
      })
    })
  })

  // A file dragged from the file manager onto the tree: PDF -> PDF note, Markdown/text -> note, Word/PowerPoint -> copied
  // next to the notes (converted on first open). Everything else is refused with a readable message.
  // Copies one file (pdf, text, Office document, picture) into the vault; the name never overwrites anything.
  async function importFileBytes(payload) {
    await ensureBootstrap()
    const rawName = typeof payload?.name === 'string' ? payload.name : ''
    const extension = path.extname(rawName).toLocaleLowerCase('en-US')
    const parentPath = typeof payload?.parentPath === 'string' ? payload.parentPath : ''
    if (extension === '.pdf') {
      const format = WORKSHEET_FORMATS.get('.pdf')
      if (!format) throw new Error('PDF-Notizen sind in dieser Version nicht verfügbar.')
      const source = coerceWorksheetBytes(payload?.bytes, format.maxBytes)
      if (!source.length) throw new Error('Das PDF ist leer.')
      validateWorksheetBytes(source, '.pdf')
      const created = await createPdfNoteFromSource(source, parentPath, rawName)
      return { relativePath: created.relativePath, kind: 'pdf' }
    }
    const isText = extension === '.md' || extension === '.markdown' || extension === '.txt'
    const isOffice = Boolean(officeEngines.OFFICE_KINDS[extension]) && !officeEngines.isOfficeTempName(rawName)
    const isPicture = !isOffice && IMPORT_PICTURE_EXTENSIONS.has(extension)
    // A web page is copied as it is (bytes, own encoding) and opens in the read-only HTML view.
    const isHtml = HTML_FILE_EXTENSIONS.has(extension)
    if (!isText && !isOffice && !isPicture && !isHtml) throw new Error('Dieser Dateityp lässt sich nicht importieren. Unterstützt: PDF, Markdown, Text, HTML, Word, PowerPoint, Excel und Bilder.')
    const bytes = coerceWorksheetBytes(payload?.bytes, isOffice ? officeConvert.MAX_OFFICE_BYTES : isPicture ? MAX_IMAGE_BYTES : isHtml ? MAX_HTML_FILE_BYTES : MAX_TEXT_BYTES)
    if (!bytes.length) throw new Error('Die Datei ist leer.')
    const normalizedParent = parentPath ? normalizeRelativePath(parentPath, { allowRoot: true }).split(path.sep).join('/') : ''
    const { root, target: parentTarget } = await resolveVaultPath(normalizedParent, { allowRoot: true, expected: 'directory', asContent: true })
    const stem = splitName(path.basename(rawName)).stem
    const desiredName = safeEntryName(`${stem}${extension === '.txt' ? '.md' : extension}`, localizeText('Unbenannte Notiz', currentUiLanguage()), { hidden: 'strip' })
    if (isText && fanoteFormatEnabled() && await newNoteAsArchiveFor(root, normalizedParent)) {
      const noteRoots = folderLocations.contentRoots(folderLocationMap(root), root, normalizedParent)
      const created = await createFanoteTextNote(root, parentTarget, noteRoots.mapped ? noteRoots.roots : parentTarget, normalizedParent, desiredName, decodeImportedText(Buffer.from(bytes)))
      return { relativePath: created.relativePath, kind: 'note' }
    }
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const candidate = await availableName(parentTarget, desiredName, null, { sharedStem: true })
      const absolutePath = path.join(parentTarget, candidate)
      try {
        const text = isText ? decodeImportedText(Buffer.from(bytes)) : null
        await queueFileWrite(absolutePath, async () => atomicWrite(absolutePath, isText ? text : bytes, { mode: 0o600, exclusive: true, ...(isText ? { encoding: 'utf8' } : {}) }))
        const info = await fsp.lstat(absolutePath)
        const entry = folderLocations.assignLogical(entryFromStat(root, absolutePath, info), normalizedParent, candidate)
        if (isText) await writeFamdCompanion(entry.relativePath, text).catch((error) => console.warn('FaNotes: .famd-Begleiter zur importierten Notiz fehlte:', error?.message ?? error))
        return { relativePath: entry.relativePath, kind: isText ? 'note' : isPicture ? 'image' : isHtml ? 'html' : 'office' }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
    }
    throw new Error('Es konnte kein eindeutiger Dateiname erzeugt werden.')
  }

  handle(IPC.importDroppedFile, async (_event, payload) => importFileBytes(payload))

  // The "Importieren" button: one dialog with several files; each is routed by its type and one failure never stops the rest.
  // .fanote and OneNote files are handed back to the renderer (they open in their own flows).
  const IMPORT_GROUPS = [
    { name: 'Notizen und PDF', extensions: ['pdf', 'md', 'markdown', 'txt', 'fanote'] },
    { name: 'Word', extensions: ['docx', 'doc', 'rtf', 'odt'] },
    { name: 'PowerPoint', extensions: ['pptx', 'ppt', 'odp'] },
    { name: 'Excel', extensions: ['xlsx', 'xls', 'ods'] },
    { name: 'Bilder', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
    { name: 'Webseiten (HTML)', extensions: ['html', 'htm'] },
    { name: 'OneNote', extensions: ['one', 'onepkg', 'onetoc2'] },
  ]
  handle(IPC.importFiles, async (_event, rawParentPath) => {
    await ensureBootstrap()
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'Dateien importieren',
      buttonLabel: 'Importieren',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Alle unterstützten Dateien', extensions: [...new Set(IMPORT_GROUPS.flatMap((group) => group.extensions))] }, ...IMPORT_GROUPS],
    }))
    if (result.canceled || !result.filePaths.length) return null
    const parentPath = typeof rawParentPath === 'string' ? rawParentPath : ''
    const outcome = { imported: [], skipped: [], failed: [], fanote: 0, onenote: [] }
    for (const selectedPath of result.filePaths.slice(0, 100)) {
      const name = path.basename(selectedPath)
      const extension = path.extname(selectedPath).toLocaleLowerCase('en-US')
      try {
        if (extension === '.fanote') {
          // Only a note that was opened, taken into the vault or shown counts; a broken file or a cancelled question is a failure.
          const launched = await handleFanoteLaunch(selectedPath, { showContents: false })
          if (launched.ok) outcome.fanote += 1
          else outcome.failed.push({ name, reason: localizeText(launched.reason, currentUiLanguage()) })
          continue
        }
        if (IMPORT_ONENOTE_EXTENSIONS.has(extension)) { outcome.onenote.push(selectedPath); continue }
        const office = officeEngines.OFFICE_KINDS[extension]
        const supported = extension === '.pdf' || extension === '.md' || extension === '.markdown' || extension === '.txt' || IMPORT_PICTURE_EXTENSIONS.has(extension) || HTML_FILE_EXTENSIONS.has(extension) || office
        if (!supported || (office && officeEngines.isOfficeTempName(name))) { outcome.skipped.push({ name }); continue }
        const limit = extension === '.pdf' ? MAX_PDF_FILE_BYTES : office ? officeConvert.MAX_OFFICE_BYTES : IMPORT_PICTURE_EXTENSIONS.has(extension) ? MAX_IMAGE_BYTES : HTML_FILE_EXTENSIONS.has(extension) ? MAX_HTML_FILE_BYTES : MAX_TEXT_BYTES
        const bytes = await readRegularFileNoFollow(selectedPath, limit)
        const imported = await importFileBytes({ name, bytes, parentPath })
        outcome.imported.push({ name, relativePath: imported.relativePath, kind: imported.kind })
      } catch (error) {
        outcome.failed.push({ name, reason: error instanceof Error ? error.message : '' })
      }
    }
    outcome.skipped.push(...result.filePaths.slice(100).map((file) => ({ name: path.basename(file) })))
    return outcome
  })

  async function createPdfNoteFromSource(source, rawParentPath, fileNameHint) {
    const parentPath = typeof rawParentPath === 'string' ? rawParentPath : ''
    const normalizedParent = parentPath ? normalizeRelativePath(parentPath, { allowRoot: true }).split(path.sep).join('/') : ''
    const { root, target: parentTarget } = await resolveVaultPath(normalizedParent, {
      allowRoot: true,
      expected: 'directory',
      asContent: true,
    })
    const title = safeEntryName(splitName(fileNameHint).stem, localizeText('PDF-Notiz', currentUiLanguage()), { hidden: 'strip' })
    // With the new format on, a PDF note is born as one .fanote (nothing for the next straggler pass to convert).
    if (fanoteFormatEnabled() && await newNoteAsArchiveFor(root, normalizedParent)) {
      const noteRoots = folderLocations.contentRoots(folderLocationMap(root), root, normalizedParent)
      return createFanotePdfNote(root, parentTarget, noteRoots.mapped ? noteRoots.roots : parentTarget, normalizedParent, title, source)
    }
    const desiredName = `${title}.pdf`
    const occupied = await siblingNames(parentTarget)
    let candidate = desiredName
    for (let number = 1; number <= 10000; number += 1) {
      candidate = numberedName(desiredName, number)
      const famdName = `${splitName(candidate).stem}.famd`
      const candidateKey = candidate.normalize('NFC').toLocaleLowerCase('de-DE')
      const famdKey = famdName.normalize('NFC').toLocaleLowerCase('de-DE')
      if (occupied.has(candidateKey) || occupied.has(famdKey) || stemGroupTaken(candidate, occupied)) continue
      const absolutePath = path.join(parentTarget, candidate)
      try {
        await queueFileWrite(absolutePath, async () => atomicWrite(absolutePath, source, { mode: 0o600, exclusive: true }))
        occupied.add(candidateKey)
        occupied.add(famdKey)
        const info = await fsp.lstat(absolutePath)
        const entry = folderLocations.assignLogical(entryFromStat(root, absolutePath, info), normalizedParent, candidate)
        try {
          await writeFamdCompanion(entry.relativePath, '')
        } catch (error) {
          console.warn('FaNotes: .famd-Begleiter zur PDF-Notiz fehlte:', error?.message ?? error)
        }
        return { relativePath: entry.relativePath, entry }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
    }
    throw new Error('Es konnte kein eindeutiger PDF-Name erzeugt werden.')
  }

  // ---- Word / PowerPoint files and pictures shown in the tree: converted to an ordinary PDF note on first open ----
  const officeJobs = new Map()

  /** What a tree file is turned into a PDF note as, or null. */
  const documentKindOf = (relativePath) => officeEngines.officeKindOf(relativePath)
    ?? (isImageSourcePath(relativePath) ? { kind: 'image', nameSuffix: localizeText('Bild', currentUiLanguage()) } : null)

  /** `Name.pdf`, `Name (Word).pdf`, `Name (Word 2).pdf` ... in the order they are taken. */
  const officePdfName = (stem, format, index) => (
    index === 0 ? `${stem}.pdf` : index === 1 ? `${stem} (${format.nameSuffix}).pdf` : `${stem} (${format.nameSuffix} ${index}).pdf`
  )
  const OFFICE_NAME_SLOTS = 40
  // FAT and some network shares round mtimes to two seconds.
  const officeSourceChanged = (source, info) => source.size !== info.size || Math.abs(source.mtimeMs - info.mtimeMs) > 2000

  async function readOfficeSourceOf(pdfRelativePath) {
    try {
      const text = await readNoteInkFile(pdfRelativePath)
      const source = text ? parseOfficeSource(parseFamd(text).payload?.officeSource) : null
      return source && { ...source, path: sharedEntryPath(source.path) }
    } catch {
      return null
    }
  }

  /** `officeSource.path` is in the synced note and holds the original names. This is the file of that name here. */
  async function officeFileOf(source) {
    if (!windowsEntry.windows) return source.path
    let local = ''
    for (const name of source.path.split('/')) {
      const folder = await resolveVaultPath(local, { allowRoot: true, expected: 'directory', asContent: true }).then(({ target }) => fsp.readdir(target)).catch(() => [])
      const here = folder.find((entry) => originalName(entry).normalize('NFC') === name.normalize('NFC')) ?? localEntryPath(name)
      local = local ? `${local}/${here}` : here
    }
    return local
  }

  /** The PDF note already made from this Office file (newest conversion wins), or null. */
  async function findLinkedOfficePdf(relativePath, format) {
    const folder = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : ''
    const stem = splitName(path.basename(relativePath)).stem
    let best = null
    for (let index = 0; index < OFFICE_NAME_SLOTS; index += 1) {
      const candidate = folder ? `${folder}/${officePdfName(stem, format, index)}` : officePdfName(stem, format, index)
      let exists = false
      try {
        const { target } = await resolveVaultPath(candidate, { allowMissing: true, expected: 'file' })
        exists = (await fsp.lstat(target)).isFile()
      } catch { exists = false }
      if (!exists) continue
      const source = await readOfficeSourceOf(candidate)
      if (!source || source.path !== sharedEntryPath(relativePath)) continue
      if (!best || (source.convertedAt ?? '') >= (best.source.convertedAt ?? '')) best = { pdfPath: candidate, source }
    }
    if (best) return best
    // A renamed PDF (or one under a renamed folder) is no longer found by name: look for it by its recorded source.
    let names = []
    try {
      const { target } = await resolveVaultPath(folder, { allowRoot: true, expected: 'directory', asContent: true })
      names = await fsp.readdir(target)
    } catch { names = [] }
    // The Office file as it is now: a renamed file (or PDF) is still the same file by content hash, or size and mtime.
    let current = null
    try {
      const { target } = await resolveVaultPath(relativePath, { expected: 'file' })
      const info = await fsp.lstat(target)
      if (info.isFile() && !info.isSymbolicLink()) current = { size: info.size, mtimeMs: Math.round(info.mtimeMs), target }
    } catch { current = null }
    let hashed = false
    const recordedExists = new Map()
    // PDF notes stored in archives are looked at under their logical `.pdf` names.
    const pdfNames = [...names.filter((name) => isPdfNoteExtension(path.extname(name).toLocaleLowerCase('en-US')))]
    for (const name of names) {
      if (!name.toLocaleLowerCase('en-US').endsWith(fanoteLayout.FANOTE_EXTENSION)) continue
      const logical = await fanoteLogicalPathOf(await assertCurrentVaultRoot(), folder ? `${folder}/${name}` : name).catch(() => null)
      if (logical && isPdfNoteExtension(path.extname(logical).toLocaleLowerCase('en-US'))) pdfNames.push(path.posix.basename(logical))
    }
    for (const name of pdfNames) {
      const candidate = folder ? `${folder}/${name}` : name
      const source = await readOfficeSourceOf(candidate)
      if (!source) continue
      if (!recordedExists.has(source.path)) {
        let exists = false
        try {
          const { target } = await resolveVaultPath(await officeFileOf(source), { allowMissing: true, expected: 'file' })
          exists = (await fsp.lstat(target)).isFile()
        } catch { exists = false }
        recordedExists.set(source.path, exists)
      }
      if (current && !hashed && !recordedExists.get(source.path) && officeSourceNeedsHash(source, current)) {
        hashed = true
        try {
          current.sha256 = crypto.createHash('sha256').update(await readRegularFileNoFollow(current.target, officeConvert.MAX_OFFICE_BYTES)).digest('hex')
        } catch { /* size and mtime decide */ }
      }
      if (!officeSourceMatches(source, sharedEntryPath(relativePath), recordedExists.get(source.path), current ?? undefined)) continue
      if (!best || (source.convertedAt ?? '') >= (best.source.convertedAt ?? '')) best = { pdfPath: candidate, source }
    }
    if (best && current && best.source.path !== sharedEntryPath(relativePath)) {
      // Found by content, not by path: point the link at the file's current name so the next lookup is exact.
      const healed = { ...best.source, path: sharedEntryPath(relativePath) }
      try {
        await mutateFamdCompanion(best.pdfPath, () => ({ payload: { officeSource: healed } }))
        best = { ...best, source: healed }
      } catch { /* the lookup still succeeded */ }
    }
    return best
  }

  /** The source file (or a folder around it) was renamed or moved: the PDFs converted from it follow the new path. */
  async function retargetOfficeLinks(oldPath, nextPath, isDirectory) {
    try {
      const format = documentKindOf(oldPath)
      if (isDirectory || !format) return
      const linked = await findLinkedOfficePdf(oldPath, format)
      if (!linked) return
      const next = retargetOfficeSource(linked.source, linked.source.path, sharedEntryPath(nextPath))
      if (next) await mutateFamdCompanion(linked.pdfPath, () => ({ payload: { officeSource: next } }))
    } catch (error) {
      console.warn('FaNotes: Office-Verknüpfung konnte nicht nachgeführt werden:', error?.message ?? error)
    }
  }

  /** Removes a PDF note this conversion just wrote when its link could not be stored (no unlinked leftover). */
  async function discardOfficePdf(pdfRelativePath, { archive = false } = {}) {
    // Only a note this conversion created as an archive (`X.pdf` is its logical path) takes its archive along,
    // after its working copy. A legacy PDF never deletes a same-stem `.fanote`: that is another note.
    const targets = officePdfNames.officePdfDiscardTargets(pdfRelativePath, { archive, companionPath: companionNotePath, fanoteExtension: fanoteLayout.FANOTE_EXTENSION })
    for (const rel of targets) {
      try {
        const { target } = await resolveVaultPath(rel, { allowMissing: true, expected: 'file' })
        if (rel.endsWith(fanoteLayout.FANOTE_EXTENSION)) {
          if (!await fsp.lstat(target).then(() => true, () => false)) continue
          await releaseFanoteSessions(currentVaultPath, target).catch(() => {})
        }
        await queueFileWrite(target, () => fsp.rm(target, { force: true }))
      } catch { /* best effort */ }
    }
  }

  async function writeOfficePdf(relativePath, format, pdf, context = { vaultPath: currentVaultPath, vaultGeneration: currentVaultGeneration }) {
    const folder = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : ''
    const stem = splitName(path.basename(relativePath)).stem
    // The conversion can take a while: the vault must still be the one the document was read from.
    assertVaultWriteContext(context.vaultPath, context.vaultGeneration)
    const { root, target: parentTarget } = await resolveVaultPath(folder, { allowRoot: true, expected: 'directory', asContent: true })
    assertVaultWriteContext(context.vaultPath, context.vaultGeneration)
    if (fanoteFormatEnabled() && await newNoteAsArchiveFor(root, folder)) {
      assertVaultWriteContext(context.vaultPath, context.vaultGeneration)
      const noteRoots = folderLocations.contentRoots(folderLocationMap(root), root, folder)
      const stems = Array.from({ length: OFFICE_NAME_SLOTS }, (_unused, index) => officePdfName(stem, format, index).slice(0, -'.pdf'.length))
      const created = await createFanotePdfNote(root, parentTarget, noteRoots.mapped ? noteRoots.roots : parentTarget, folder, stems, pdf)
      return { entry: created.entry, archive: true }
    }
    const occupied = await siblingNames(parentTarget)
    for (let index = 0; index < OFFICE_NAME_SLOTS; index += 1) {
      const candidate = officePdfName(stem, format, index)
      if (officePdfNames.legacyOfficePdfNameTaken(candidate, occupied, stemGroupTaken, fanoteLayout.FANOTE_EXTENSION)) continue
      const absolutePath = path.join(parentTarget, candidate)
      try {
        await queueFileWrite(absolutePath, async () => {
          assertVaultWriteContext(context.vaultPath, context.vaultGeneration)
          return atomicWrite(absolutePath, pdf, { mode: 0o600, exclusive: true })
        })
        assertVaultWriteContext(context.vaultPath, context.vaultGeneration)
        const info = await fsp.lstat(absolutePath)
        const entry = folderLocations.assignLogical(entryFromStat(root, absolutePath, info), folder, candidate)
        try {
          await writeFamdCompanion(entry.relativePath, '')
        } catch (companionError) {
          await discardOfficePdf(entry.relativePath)
          throw companionError
        }
        return { entry, archive: false }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
    }
    throw new Error('Es konnte kein freier PDF-Name erzeugt werden.')
  }

  async function importOfficeDocument(rawPath, options = {}) {
    await ensureBootstrap()
    const writeContext = { vaultPath: currentVaultPath, vaultGeneration: currentVaultGeneration }
    if (typeof rawPath !== 'string') throw new Error('Ungültiger Pfad.')
    const relativePath = normalizeRelativePath(rawPath).split(path.sep).join('/')
    const format = documentKindOf(relativePath)
    if (!format) throw new Error('Nur Bilder sowie Word-, PowerPoint- und Excel-Dokumente können umgewandelt werden.')
    if (officeEngines.isOfficeTempName(relativePath)) throw new Error('Das ist eine temporäre Office-Datei und kein Dokument.')
    const { target } = await resolveVaultPath(relativePath, { expected: 'file' })
    const info = await fsp.lstat(target)
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Die Datei ist keine reguläre Datei.')
    const linked = await findLinkedOfficePdf(relativePath, format)
    // "Show the PDF": only look the conversion up, never start one.
    if (options.lookupOnly === true) return linked ? { pdfPath: linked.pdfPath, created: false, changed: officeSourceChanged(linked.source, info), engine: linked.source.engine, fallback: linked.source.engine === 'builtin' } : null
    if (linked && options.reconvert !== true) {
      return { pdfPath: linked.pdfPath, created: false, changed: officeSourceChanged(linked.source, info), engine: linked.source.engine, fallback: linked.source.engine === 'builtin' }
    }
    let converted
    let sha256
    if (format.kind === 'image') {
      // The renderer draws the picture into a PDF (it has the browser's image decoders); it is checked like any import.
      const pdf = coerceWorksheetBytes(options.pdf, MAX_PDF_FILE_BYTES)
      if (!pdf.length) throw new Error('Das PDF ist leer.')
      converted = { pdf, engine: 'image', fallback: false }
    } else {
      // The owner's file is only ever read: the conversion works on a private copy in a temp folder.
      const bytes = await readRegularFileNoFollow(target, officeConvert.MAX_OFFICE_BYTES)
      sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
      converted = await officeConvert.convertOfficeToPdf({
        bytes,
        kind: format.kind,
        extension: path.extname(relativePath),
        title: splitName(path.basename(relativePath)).stem,
        scratchDir: app.getPath('temp'),
        printHtmlToPdf: (html) => printOfficeHtmlToPdf(html),
        onEngineFailure: (engine, error) => console.warn(`FaNotes: Office-Umwandlung (${engine}) fehlgeschlagen:`, error?.message ?? error),
      })
    }
    validateWorksheetBytes(converted.pdf, '.pdf')
    const { entry, archive: createdAsArchive } = await writeOfficePdf(relativePath, format, converted.pdf, writeContext)
    assertVaultWriteContext(writeContext.vaultPath, writeContext.vaultGeneration)
    const source = { path: sharedEntryPath(relativePath), size: info.size, mtimeMs: Math.round(info.mtimeMs), engine: converted.engine, convertedAt: new Date().toISOString(), ...(sha256 ? { sha256 } : {}) }
    try {
      try {
        await mutateFamdCompanion(entry.relativePath, () => ({ payload: { officeSource: source } }))
      } catch {
        // One retry; if the link still cannot be stored the new PDF goes away again, so a retry does not duplicate it.
        await mutateFamdCompanion(entry.relativePath, () => ({ payload: { officeSource: source } }))
      }
    } catch (error) {
      await discardOfficePdf(entry.relativePath, { archive: createdAsArchive })
      throw error
    }
    if (linked) {
      // The earlier conversion keeps its ink; it just stops being what the Office file opens.
      await mutateFamdCompanion(linked.pdfPath, () => ({ payload: { officeSource: undefined } })).catch(() => {})
    }
    return { pdfPath: entry.relativePath, created: true, changed: false, engine: converted.engine, fallback: converted.fallback === true }
  }

  handle(IPC.importOfficeDocument, async (_event, rawPath, options) => {
    const key = typeof rawPath === 'string' ? rawPath : ''
    const reconvert = options?.reconvert === true
    const lookupOnly = options?.lookupOnly === true
    // A second open that joins a running conversion did not create anything itself (no second "converted" toast).
    const running = !reconvert && !lookupOnly && officeJobs.get(key)
    if (running) return running.then((result) => (result && result.created ? { ...result, created: false } : result))
    const job = importOfficeDocument(rawPath, { reconvert, lookupOnly, pdf: options?.pdf })
    if (lookupOnly) return job
    officeJobs.set(key, job)
    try {
      return await job
    } finally {
      if (officeJobs.get(key) === job) officeJobs.delete(key)
    }
  })

  handle(IPC.readOfficeSource, async (_event, rawPath) => {
    await ensureBootstrap()
    if (typeof rawPath !== 'string' || !isPdfNoteExtension(path.extname(rawPath).toLocaleLowerCase('en-US'))) return null
    const pdfPath = normalizeRelativePath(rawPath).split(path.sep).join('/')
    const source = await readOfficeSourceOf(pdfPath)
    if (!source) return null
    let info = null
    const sourcePath = await officeFileOf(source)
    try {
      const { target } = await resolveVaultPath(sourcePath, { allowMissing: true, expected: 'file' })
      info = await fsp.lstat(target)
    } catch { info = null }
    return { sourcePath, engine: source.engine, fallback: source.engine === 'builtin', missing: !info?.isFile(), changed: info?.isFile() ? officeSourceChanged(source, info) : false }
  })

  handle(IPC.importWorksheetFromData, async (_event, payload) => {
    await ensureBootstrap()
    const name = typeof payload?.name === 'string' ? payload.name : 'Bild.png'
    const extension = path.extname(name).toLocaleLowerCase('en-US') || (
      payload?.mimeType === 'application/pdf' ? '.pdf'
        : payload?.mimeType === 'image/jpeg' ? '.jpg'
          : payload?.mimeType === 'image/webp' ? '.webp'
            : payload?.mimeType === 'image/gif' ? '.gif'
              : '.png'
    )
    const format = WORKSHEET_FORMATS.get(extension)
    if (!format) throw new Error('Dieses Bildformat kann nicht auf das Blatt gelegt werden.')
    const source = coerceWorksheetBytes(payload?.bytes, format.maxBytes)
    return createWorksheetFromBuffer(source, extension, name)
  })

  const historyPathOf = (relativePath) => {
    const normalized = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertMarkdownPath(normalized)
    return normalized
  }

  // `archive`: with the versions of the note's `.fanote` file, for the version history. Whoever only wants to know when
  // the text changed (statistics, shares) gets the text versions.
  handle(IPC.listNoteHistory, async (_event, relativePath, options) => {
    await ensureBootstrap()
    const normalized = historyPathOf(relativePath)
    // Asked for as the PDF's: versions of a file that is a note's, or may be, are not shown as its own. They stay where they are.
    if (/\.famd$/iu.test(normalized) && await inkIsForeign(normalized)) return []
    const { listNoteHistory } = require('./note-history.cjs')
    const root = await assertCurrentVaultRoot()
    const texts = await listNoteHistory(root, normalized, Date.now(), await textNoteAt(root, normalized))
    return options?.archive === true ? [...texts, ...await noteVersions.list(normalized)] : texts
  })

  handle(IPC.listOtherNoteHistories, async () => {
    await ensureBootstrap()
    return noteVersions.others()
  })

  // The task list and the calendar are restored from here when their file is damaged.
  handle(IPC.managedNoteVersions, async (_event, relativePath) => {
    await ensureBootstrap()
    return require('./managed-note-versions.cjs').managedNoteVersions(await assertCurrentVaultRoot(), relativePath)
  })

  handle(IPC.readNoteHistory, async (_event, relativePath, snapshotId) => {
    await ensureBootstrap()
    if (typeof snapshotId !== 'string') throw new Error('Ungültiger Verlaufseintrag.')
    const other = await noteVersions.read(typeof relativePath === 'string' ? relativePath : '', snapshotId)
    if (other) return other
    const { readNoteHistory } = require('./note-history.cjs')
    return readNoteHistory(await assertCurrentVaultRoot(), historyPathOf(relativePath), snapshotId)
  })

  // `relativePath`: the path of the note, or for a history without one the path it had (without an extension, or empty).
  handle(IPC.copyNoteHistory, async (_event, relativePath, snapshotId, createdAt) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string' || typeof snapshotId !== 'string') throw new Error('Ungültiger Verlaufseintrag.')
    const normalized = relativePath ? normalizeRelativePath(relativePath).split(path.sep).join('/') : ''
    return createNoteFromVersion(await noteVersions.contentsOf(normalized, snapshotId), typeof createdAt === 'string' ? createdAt : '')
  })

  handle(IPC.storageUse, async () => {
    await ensureBootstrap()
    return storageUse.list()
  })

  handle(IPC.freeStorage, async (_event, id, before) => {
    await ensureBootstrap()
    if (id === 'onenote' && oneNoteSessions.size) throw new Error('Der OneNote-Import läuft noch.')
    return storageUse.free(id, before)
  })

  // Pictures a version shows and the note has lost since come back with a restore. Nothing the note has is replaced.
  handle(IPC.restoreNoteHistoryFiles, async (_event, relativePath, snapshotId) => {
    await ensureBootstrap()
    const normalized = historyPathOf(relativePath)
    const missing = await noteVersions.missingAttachments(normalized, String(snapshotId))
    if (!missing.length) return 0
    const mounted = await fanoteVault().resolve(normalized, resolveFanoteArchiveFile)
    for (const [name, data] of missing) {
      const target = path.join(path.dirname(mounted.target), ...name.split('/'))
      await makeFolders(path.dirname(target), { mode: 0o700 })
      // Takes the lock of the note itself; one that came back meanwhile stays.
      await atomicWrite(target, Buffer.from(data), { mode: 0o600, exclusive: true }).catch((error) => { if (error?.code !== 'EEXIST') throw error })
    }
    return missing.length
  })

  // Before a restore replaces a note: the state on disk (text and handwriting companion) is kept as a history entry now,
  // whatever the 12-hour pacing says. Throws when it could not be kept, so the restore does not go on.
  handle(IPC.keepNoteHistoryPoint, async (_event, relativePath) => {
    await ensureBootstrap()
    const normalized = normalizeRelativePath(relativePath).split(path.sep).join('/')
    assertMarkdownPath(normalized)
    await snapshotNoteHistory(normalized, { force: true, strict: true })
    return true
  })

  handle(IPC.exportNotePdf, async () => {
    await ensureBootstrap()
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Das Fenster ist nicht bereit für den PDF-Export.')
    const result = await dialog.showSaveDialog(mainWindow, localizedDialog({
      title: 'Notiz als PDF speichern',
      buttonLabel: 'PDF speichern',
      defaultPath: 'FaNotes-Notiz.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    }))
    if (result.canceled || !result.filePath) return null
    await mainWindow.webContents.executeJavaScript('document.documentElement.classList.add("is-printing")')
    try {
      const pdf = await mainWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { marginType: 'printableArea' },
      })
      await fsp.writeFile(result.filePath, pdf)
    } finally {
      await mainWindow.webContents.executeJavaScript('document.documentElement.classList.remove("is-printing")').catch(() => {})
    }
    return { filePath: result.filePath }
  })

  // Text-note PDF export: the renderer builds a script-free HTML page (Markdown, KaTeX, pictures and fonts
  // inlined) and this prints it from a hidden, sandboxed window that can load nothing but that page.
  const noteHtmlPdfJobs = new Map()
  handle(IPC.renderNoteHtmlPdf, async (_event, payload) => {
    await ensureBootstrap()
    const id = typeof payload?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(payload.id) ? payload.id : ''
    const html = typeof payload?.html === 'string' ? payload.html : ''
    if (!id || !html || html.length > 200_000_000) throw new Error('Der PDF-Export hat keine gültige Seite erhalten.')
    if (noteHtmlPdfJobs.has(id)) throw new Error('Dieser PDF-Export läuft bereits.')
    const inches = (value) => (Number.isFinite(value) ? Math.min(3, Math.max(0, value)) : 0.8)
    const margins = { top: inches(payload.margins?.top), bottom: inches(payload.margins?.bottom), left: inches(payload.margins?.left), right: inches(payload.margins?.right) }
    const pageNumbers = payload.pageNumbers === true
    const folder = await fsp.mkdtemp(path.join(app.getPath('temp'), 'fanotes-export-'))
    const file = path.join(folder, 'note.html')
    const job = { win: null, cancelled: false }
    noteHtmlPdfJobs.set(id, job)
    try {
      await fsp.writeFile(file, html, 'utf8')
      const win = new BrowserWindow({
        show: false,
        width: 900,
        height: 1200,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          spellcheck: false,
          backgroundThrottling: false,
          partition: `fanotes-note-export-${id}`,
        },
      })
      job.win = win
      const pageUrl = pathToFileURL(file).href
      win.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(details.url === pageUrl || details.url.startsWith('data:')) }))
      win.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (navigation) => navigation.preventDefault())
      await win.loadURL(pageUrl)
      // Fonts and pictures are data URLs: wait until they are decoded before the page is printed.
      await win.webContents.executeJavaScript('(async () => { await document.fonts.ready; await Promise.all([...document.images].map((image) => image.decode().catch(() => undefined))); return true })()')
      if (job.cancelled || win.isDestroyed()) throw new Error('Der PDF-Export wurde abgebrochen.')
      const data = await win.webContents.printToPDF({
        pageSize: payload.pageSize === 'Letter' ? 'Letter' : 'A4',
        landscape: payload.landscape === true,
        margins,
        printBackground: true,
        displayHeaderFooter: pageNumbers,
        headerTemplate: '<span></span>',
        footerTemplate: pageNumbers
          ? '<div style="width:100%;font-size:9px;color:#666;text-align:center;font-family:sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
          : '<span></span>',
      })
      if (job.cancelled) throw new Error('Der PDF-Export wurde abgebrochen.')
      return new Uint8Array(data)
    } catch (error) {
      if (job.cancelled) throw new Error('Der PDF-Export wurde abgebrochen.')
      throw error
    } finally {
      noteHtmlPdfJobs.delete(id)
      if (job.win && !job.win.isDestroyed()) job.win.destroy()
      await fsp.rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  })

  handle(IPC.cancelNoteHtmlPdf, async (_event, id) => {
    const job = typeof id === 'string' ? noteHtmlPdfJobs.get(id) : null
    if (!job) return
    job.cancelled = true
    if (job.win && !job.win.isDestroyed()) job.win.destroy()
  })

  // OneNote import runs in two steps: importOneNote converts the chosen source and returns its
  // notebook > section > page tree; importOneNotePages then writes the pages the user selected.
  const oneNoteSessions = new Map()
  const closeOneNoteSession = async (id) => {
    const entry = oneNoteSessions.get(id)
    if (!entry) return
    oneNoteSessions.delete(id)
    clearTimeout(entry.timer)
    entry.abort.abort()
    await require('./onenote-importer.cjs').disposeSession(entry.session)
  }

  handle(IPC.importOneNote, async () => {
    await ensureBootstrap()
    const result = await dialog.showOpenDialog(mainWindow, localizedDialog({
      title: 'Microsoft OneNote in FaNotes importieren',
      buttonLabel: 'Notizbuch öffnen',
      properties: ['openFile'],
      filters: [
        { name: 'Microsoft OneNote', extensions: ['one', 'onetoc2', 'onepkg', 'zip'] },
        { name: 'OneNote-Notizbücher', extensions: ['onetoc2', 'onepkg', 'zip'] },
        { name: 'OneNote-Abschnitte', extensions: ['one'] },
      ],
    }))
    if (result.canceled || result.filePaths.length !== 1) return null
    const inputPath = result.filePaths[0]
    const extension = path.extname(inputPath).toLocaleLowerCase('en-US')
    if (!['.one', '.onetoc2', '.onepkg', '.zip'].includes(extension)) throw new Error('Diese Datei ist kein unterstützter OneNote-Export.')
    const vaultRoot = await assertCurrentVaultRoot()
    // The parser and archive code are loaded only after an explicit import.
    // This keeps OneNote completely outside the startup and idle CPU paths.
    const importer = require('./onenote-importer.cjs')
    const embeddedRoot = path.join(app.getAppPath(), 'resources', 'onenote')
    const { one2html, sevenZip } = await importer.materializeOneNoteTools({
      embeddedRoot,
      cacheRoot: path.join(app.getPath('userData'), 'tool-cache', 'onenote'),
    })
    const session = await importer.scanOneNote({ inputPath, one2html, sevenZip })
    const abort = new AbortController()
    // A picker left open for good must not keep the converted pages in the temp folder.
    const timer = setTimeout(() => { void closeOneNoteSession(session.id) }, 60 * 60 * 1000)
    timer.unref?.()
    oneNoteSessions.set(session.id, { session, abort, timer })
    return importer.describeSession(session, await importer.readImportIndex(vaultRoot))
  })

  handle(IPC.importOneNotePages, async (event, request) => {
    await ensureBootstrap()
    const entry = oneNoteSessions.get(request?.sessionId)
    if (!entry) throw new Error('Die OneNote-Auswahl ist abgelaufen. Öffne das Notizbuch erneut.')
    const pageIds = Array.isArray(request.pageIds) ? request.pageIds.filter((id) => typeof id === 'string').slice(0, 20_000) : []
    if (!pageIds.length) throw new Error('Es wurde keine Seite zum Importieren ausgewählt.')
    const vaultRoot = await assertCurrentVaultRoot()
    const rawDestination = typeof request.destination === 'string' ? request.destination : ''
    const logical = rawDestination ? normalizeRelativePath(rawDestination, { allowRoot: true }).split(path.sep).join('/') : ''
    const resolved = await resolveVaultPath(logical, { allowRoot: true, allowMissing: true, expected: 'directory', asContent: true })
    await makeFolders(resolved.target, { mode: 0o700 })
    entry.abort = new AbortController()
    const sender = event.sender
    return require('./onenote-importer.cjs').importOneNotePages({
      session: entry.session,
      pageIds,
      destination: { physical: resolved.target, logical },
      vaultRoot,
      sectionFolders: request.sectionFolders !== false,
      createNote: async ({ folder, directory, name, markdown, famd, modifiedAt }) => {
        if (!await newNotesAreArchives(vaultRoot, folder)) return null
        const when = Number.isFinite(Date.parse(modifiedAt ?? '')) ? new Date(modifiedAt) : null
        const at = when ? { created: when.toISOString(), modified: when.toISOString() } : {}
        const created = await createFanoteTextNote(vaultRoot, directory, occupiedRootsOf(vaultRoot, folder, directory), folder, `${name}.md`, markdown, { famd, at })
        // The list shows the page with its date in OneNote.
        if (when) await fsp.utimes(created.absolutePath, when, when).catch(() => {})
        return created.relativePath
      },
      signal: entry.abort.signal,
      onProgress: (progress) => { if (!sender.isDestroyed()) sender.send(IPC.oneNoteProgress, progress) },
    })
  })

  handle(IPC.cancelOneNoteImport, async (_event, sessionId) => {
    oneNoteSessions.get(sessionId)?.abort.abort()
    return { cancelled: true }
  })

  handle(IPC.closeOneNote, async (_event, sessionId) => {
    await closeOneNoteSession(sessionId)
    return { closed: true }
  })

  handle(IPC.readWorksheet, async (_event, rawId) => {
    await ensureBootstrap()
    const id = assertWorksheetId(rawId)
    const { worksheetsDirectory } = await worksheetsDirectoryFor(id)
    const dataPath = path.join(worksheetsDirectory, `${id}.json`)
    try {
      const raw = (await readRegularFileNoFollow(dataPath, MAX_WORKSHEET_JSON_BYTES)).toString('utf8')
      const document = validateWorksheetDocument(JSON.parse(raw), id)
      const format = WORKSHEET_FORMATS.get(path.extname(document.sourceRelativePath).toLocaleLowerCase('en-US'))
      const sourcePath = path.join(worksheetsDirectory, path.basename(document.sourceRelativePath))
      await statRegularFileNoFollow(sourcePath, format.maxBytes)
      if (document.kind === 'html') await readVerifiedOneNotePage(document, worksheetsDirectory)
      return document
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('Das Arbeitsblatt wurde nicht gefunden.')
      throw new Error(error instanceof SyntaxError ? 'Die Arbeitsblattdaten sind beschädigt.' : error?.message ?? 'Das Arbeitsblatt konnte nicht gelesen werden.')
    }
  })

  handle(IPC.readWorksheetHtml, async (_event, rawId) => {
    await ensureBootstrap()
    const id = assertWorksheetId(rawId)
    const { worksheetsDirectory } = await worksheetsDirectoryFor(id)
    const raw = (await readRegularFileNoFollow(path.join(worksheetsDirectory, `${id}.json`), MAX_WORKSHEET_JSON_BYTES)).toString('utf8')
    const document = validateWorksheetDocument(JSON.parse(raw), id)
    if (document.kind !== 'html') throw new Error('Dieses Arbeitsblatt ist keine OneNote-Seite.')
    return readVerifiedOneNotePage(document, worksheetsDirectory)
  })

  handle(IPC.saveWorksheet, async (_event, candidate) => {
    await ensureBootstrap()
    const id = assertWorksheetId(candidate?.id)
    const { worksheetsDirectory: savedDirectory } = await worksheetsDirectoryFor(id)
    let storedHash
    try {
      storedHash = JSON.parse((await readRegularFileNoFollow(path.join(savedDirectory, `${id}.json`), MAX_WORKSHEET_JSON_BYTES)).toString('utf8'))?.htmlSha256
    } catch { storedHash = undefined }
    // The page hash is never taken from the renderer.
    const document = validateWorksheetDocument({ ...candidate, htmlSha256: storedHash, updatedAt: new Date().toISOString() }, id)
    const serialized = `${JSON.stringify(document, null, 2)}\n`
    if (Buffer.byteLength(serialized, 'utf8') > MAX_WORKSHEET_JSON_BYTES) throw new Error('Die Arbeitsblattdaten sind zu groß.')
    const { worksheetsDirectory } = await worksheetsDirectoryFor(id)
    const sourcePath = path.join(worksheetsDirectory, path.basename(document.sourceRelativePath))
    const format = WORKSHEET_FORMATS.get(path.extname(document.sourceRelativePath).toLocaleLowerCase('en-US'))
    await statRegularFileNoFollow(sourcePath, format.maxBytes)
    const dataPath = path.join(worksheetsDirectory, `${id}.json`)
    await queueFileWrite(dataPath, async () => atomicWrite(dataPath, serialized, { encoding: 'utf8', mode: 0o600 }))
    return document
  })

  handle(IPC.deleteWorksheet, async (_event, rawId) => {
    await ensureBootstrap()
    return deleteWorksheetFiles(rawId)
  })

  /**
   * Pictures removed with an undo toast: their ids are journaled until the files are deleted, so a kill or crash inside
   * the undo window cannot leave them behind. `sweep` (once per start) deletes the files journaled by earlier runs in
   * the open vault unless the note they were removed from still references them.
   */
  handle(IPC.worksheetJournal, async (_event, request) => {
    await ensureBootstrap()
    const op = request?.op
    if (op === 'add' || op === 'remove') {
      const id = assertWorksheetId(request.id)
      const notePath = typeof request.notePath === 'string' ? request.notePath : ''
      // Before the entry is written, so a sweep that reads the entry already knows it.
      if (op === 'add') worksheetsRemovedInThisRun.add(worksheetRunKey(currentVaultPath, id))
      return mutateWorksheetJournal((entries) => {
        const rest = entries.filter((entry) => !(entry.vault === currentVaultPath && entry.id === id))
        return op === 'add' ? [...rest, { vault: currentVaultPath, id, notePath, at: Date.now() }] : rest
      })
    }
    if (op === 'sweep') return sweepWorksheetJournal()
    throw new Error('Ungültige Anfrage.')
  })

  handle(IPC.readAssetDataUrl, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Bildpfad.')
    const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
    const worksheetFormat = WORKSHEET_FORMATS.get(extension)
    const mimeType = IMAGE_MIME_TYPES.get(extension) ?? (worksheetFormat?.kind === 'html' ? undefined : worksheetFormat?.mimeType)
    if (!mimeType) throw new Error('Dieser Bildtyp ist für die Vorschau nicht erlaubt.')
    if (extension === '.svg' && /^\.?fanotes\//iu.test(relativePath.replaceAll('\\', '/'))) throw new Error('Dieser Bildtyp ist für die Vorschau nicht erlaubt.')
    const { target } = await resolveVaultPath(relativePath, { allowInternal: true, expected: 'file' })
    const image = await readRegularFileNoFollow(target, Math.min(worksheetFormat?.maxBytes ?? MAX_IMAGE_BYTES, MAX_DATA_URL_SOURCE_BYTES))
    return `data:${mimeType};base64,${image.toString('base64')}`
  })

  handle(IPC.readAssetBytes, async (_event, relativePath) => {
    await ensureBootstrap()
    if (typeof relativePath !== 'string') throw new Error('Ungültiger Dateipfad.')
    const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
    const worksheetFormat = WORKSHEET_FORMATS.get(extension)
    const mimeType = IMAGE_MIME_TYPES.get(extension) ?? (worksheetFormat?.kind === 'html' ? undefined : worksheetFormat?.mimeType)
    if (!mimeType) throw new Error('Dieser Dateityp ist für die Vorschau nicht erlaubt.')
    if (extension === '.svg' && /^\.?fanotes\//iu.test(relativePath.replaceAll('\\', '/'))) throw new Error('Dieser Dateityp ist für die Vorschau nicht erlaubt.')
    const { target } = await resolveVaultPath(relativePath, { allowInternal: true, expected: 'file' })
    const tooLarge = worksheetFormat?.kind === 'pdf' ? 'Das PDF ist größer als 512 MB und kann nicht geöffnet werden.' : undefined
    return readRegularFileNoFollow(target, worksheetFormat?.maxBytes ?? MAX_IMAGE_BYTES, tooLarge)
  })

  // ---- Web pages (.html/.htm) in the vault: read-only view and "Als Notiz übernehmen" (src/components/HtmlFileView.tsx) ----
  // The renderer sanitizes the page and shows it in an iframe without scripts. Main only hands out text and bytes:
  // the page itself, a stylesheet next to it, and (after the user asked once) remote pictures and stylesheets.
  // The settings control "FaNotes als Standard für Markdown-Dateien" (markdown-default.cjs).
  handle(IPC.markdownDefault, async (_event, request) => {
    const context = markdownDefaultContext()
    const defaults = require('./markdown-default.cjs')
    if (request?.op === 'set') return defaults.setMarkdownDefault({ ...context, openSettings: (url) => shell.openExternal(url) })
    return defaults.markdownDefaultStatus(context)
  })

  // ---- Markdown files outside the vault (external-md.cjs) ----
  handle(IPC.externalFile, async (_event, request) => {
    if (!isPlainObject(request) || typeof request.path !== 'string') throw new Error('Ungültige Anfrage.')
    const external = require('./external-md.cjs')
    const registry = externalMarkdown()
    const entry = registry.lookup(request.path)
    if (!entry) throw new Error(external.MESSAGES.EXT_UNKNOWN)
    switch (request.op) {
      case 'describe': return registry.describe(entry)
      case 'reveal': shell.showItemInFolder(entry.path); return true
      case 'changed': return registry.changedOnDisk(entry)
      // The person decided in the banner: overwrite a changed file, or write a deleted one again.
      case 'write': {
        if (typeof request.content !== 'string') throw new Error('Ungültige Anfrage.')
        return externalMarkdownWrite(entry, request.content, { overwrite: request.overwrite === true, recreate: request.recreate === true })
      }
      case 'asset': {
        try { return await registry.readAsset(entry, request.source) } catch (error) { throw new Error(external.describeFsError(error).message) }
      }
      // A relative link to another Markdown file: where it opens (this vault, or as another outside file).
      case 'link': {
        const target = await registry.resolveLink(entry, request.href)
        if (!target) return ''
        const opened = await markdownOpenTarget(target)
        return opened.vault ?? opened.external
      }
      // The other version of a file that changed or vanished: kept in FaNotes' own data folder, never beside the file or in the vault.
      case 'keep-copy': {
        if (typeof request.content !== 'string' || request.content.length > 32 * 1024 * 1024) throw new Error('Ungültige Anfrage.')
        const directory = path.join(app.getPath('userData'), 'external-recovery')
        await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
        const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
        const target = path.join(directory, `${stamp}-${fanoteOpen().safeStem(entry.name.replace(/\.(md|markdown)$/iu, ''), 'Datei')}.md`)
        await writeFileAtomic(target, request.content, 0o600)
        return { path: target }
      }
      default: throw new Error('Ungültige Anfrage.')
    }
  })

  handle(IPC.readHtmlFile, async (_event, request) => {
    await ensureBootstrap()
    if (!isPlainObject(request)) throw new Error('Ungültige Anfrage.')
    if (request.op === 'remote') {
      // Test harness only, never in a packaged build: the e2e serves its "remote" assets from a loopback server.
      const allowLoopback = !app.isPackaged && process.env.FANOTES_TEST_ALLOW_LOOPBACK === '1'
      return htmlFile.fetchHtmlRemote(request.items, { fetch: (url, options) => net.fetch(url, options), decodeText: decodeImportedText, ...(allowLoopback ? { checkUrl: (url) => remoteUrlGuard.assertPublicUrl(url, { allowLoopback: true }) } : {}) })
    }
    if (typeof request.path !== 'string') throw new Error('Ungültiger Dateipfad.')
    const extension = path.extname(request.path).toLocaleLowerCase('en-US')
    if (request.op === 'read') {
      if (!HTML_FILE_EXTENSIONS.has(extension)) throw new Error('Das ist keine HTML-Datei.')
      const { target } = await resolveVaultPath(request.path, { expected: 'file' })
      const bytes = await readRegularFileNoFollow(target, MAX_HTML_FILE_BYTES, 'Die HTML-Datei ist größer als 16 MB.')
      return decodeHtmlBytes(bytes)
    }
    if (request.op === 'css') {
      // A stylesheet saved next to the page ("Seite_files/style.css"); never anything inside .fanotes/.
      if (extension !== '.css') throw new Error('Das ist kein Stylesheet.')
      const { target } = await resolveVaultPath(request.path, { expected: 'file' })
      return decodeImportedText(await readRegularFileNoFollow(target, 2 * 1024 * 1024))
    }
    throw new Error('Ungültige Anfrage.')
  })

  // "Als Notiz übernehmen": a picture of the page is copied into the vault's attachment folder
  // (.fanotes/assets/html/, synced like other attachments) under a new name; nothing is overwritten.
  handle(IPC.storeHtmlImage, async (_event, request) => {
    await ensureBootstrap()
    if (!isPlainObject(request)) throw new Error('Ungültige Anfrage.')
    let bytes
    let extension
    if (typeof request.path === 'string') {
      extension = path.extname(request.path).toLocaleLowerCase('en-US')
      if (!IMPORT_PICTURE_EXTENSIONS.has(extension)) throw new Error('Dieser Bildtyp wird nicht übernommen.')
      const { target } = await resolveVaultPath(request.path, { expected: 'file' })
      bytes = await readRegularFileNoFollow(target, MAX_IMAGE_BYTES)
    } else if (typeof request.dataUrl === 'string') {
      const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/u.exec(request.dataUrl.slice(0, Math.ceil(MAX_IMAGE_BYTES * 1.4)))
      if (!match) throw new Error('Dieser Bildtyp wird nicht übernommen.')
      extension = match[1] === 'jpeg' ? '.jpg' : `.${match[1]}`
      bytes = Buffer.from(match[2], 'base64')
    } else {
      throw new Error('Ungültige Anfrage.')
    }
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('Das Bild ist leer oder zu groß.')
    const { root, assetsDirectory } = await ensureInternalAssetsDirectory()
    const directory = path.join(assetsDirectory, 'html')
    await makeFolders(directory, { mode: 0o700 })
    const info = await fsp.lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink() || !isInsideRoot(root, await fsp.realpath(directory))) throw new Error('Der Anhangordner ist unsicher.')
    const name = `${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 24)}${extension}`
    const target = path.join(directory, name)
    try {
      await queueFileWrite(target, async () => atomicWrite(target, bytes, { mode: 0o600, exclusive: true }))
    } catch (error) {
      // The same picture is already there (the name is its content hash): it is shared, never replaced.
      if (error?.code !== 'EEXIST') throw error
    }
    return { relativePath: `${INTERNAL_VAULT_DIRECTORY}/assets/html/${name}` }
  })

  let spellingResourcesPromise = null
  handle(IPC.loadSpellingResources, async () => {
    spellingResourcesPromise ??= (async () => {
      const directory = path.join(app.getAppPath(), 'dist', 'spell')
      const manifestBuffer = await fsp.readFile(path.join(directory, 'manifest.json'))
      if (!manifestBuffer.length || manifestBuffer.length > 16 * 1024) throw new Error('Ungültiges Rechtschreibmanifest.')
      const manifest = JSON.parse(manifestBuffer.toString('utf8'))
      if (manifest?.format !== 'fanotes-spelling-bloom-v2' || manifest?.hashes !== 8) throw new Error('Unbekanntes Rechtschreibformat.')
      const readFilter = async (language, expectedFile) => {
        const descriptor = manifest?.languages?.[language]
        if (descriptor?.file !== expectedFile || !Number.isSafeInteger(descriptor.bitCount) || !/^[a-f0-9]{64}$/u.test(descriptor.sha256)) {
          throw new Error('Ungültiges Rechtschreibmanifest.')
        }
        const bytes = await fsp.readFile(path.join(directory, expectedFile))
        if (!bytes.length || bytes.length > 2 * 1024 * 1024 || bytes.length * 8 !== descriptor.bitCount) {
          throw new Error('Ungültiger Rechtschreibfilter.')
        }
        const digest = crypto.createHash('sha256').update(bytes).digest('hex')
        if (digest !== descriptor.sha256) throw new Error('Beschädigter Rechtschreibfilter.')
        return bytes
      }
      const [de, en] = await Promise.all([readFilter('de', 'de.bloom'), readFilter('en', 'en.bloom')])
      // French is an optional extra: when its filter is missing or damaged only French switches off.
      const french = manifest?.french
      let fr
      if (french?.file === 'fr.bloom' && Number.isSafeInteger(french.bitCount) && /^[a-f0-9]{64}$/u.test(french.sha256)) {
        try {
          const bytes = await fsp.readFile(path.join(directory, 'fr.bloom'))
          if (
            bytes.length > 0 && bytes.length <= 2 * 1024 * 1024 && bytes.length * 8 === french.bitCount
            && crypto.createHash('sha256').update(bytes).digest('hex') === french.sha256
          ) fr = bytes
        } catch {
          fr = undefined
        }
      }
      return fr ? { manifest, de, en, fr } : { manifest, de, en }
    })().catch((error) => {
      spellingResourcesPromise = null
      throw error
    })
    return spellingResourcesPromise
  })

  const spellingWordCandidatePromises = new Map()
  handle(IPC.loadSpellingWordCandidates, async (_event, language) => {
    if (language !== 'de' && language !== 'en' && language !== 'fr') throw new Error('Unbekannte Wörterbuchsprache.')
    if (!spellingWordCandidatePromises.has(language)) {
      spellingWordCandidatePromises.set(language, (async () => {
        const directory = path.join(app.getAppPath(), 'dist', 'spell')
        const manifestBuffer = await fsp.readFile(path.join(directory, 'manifest.json'))
        if (!manifestBuffer.length || manifestBuffer.length > 16 * 1024) throw new Error('Ungültiges Rechtschreibmanifest.')
        const manifest = JSON.parse(manifestBuffer.toString('utf8'))
        if (manifest?.format !== 'fanotes-spelling-bloom-v2') throw new Error('Unbekanntes Rechtschreibformat.')
        const expectedFile = `${language}.words`
        const descriptor = language === 'fr' ? manifest?.french?.candidates : manifest?.languages?.[language]?.candidates
        if (
          descriptor?.file !== expectedFile ||
          !Number.isSafeInteger(descriptor.size) ||
          descriptor.size < 100_000 ||
          descriptor.size > 8 * 1024 * 1024 ||
          !Number.isSafeInteger(descriptor.wordCount) ||
          descriptor.wordCount < 10_000 ||
          !/^[a-f0-9]{64}$/u.test(descriptor.sha256)
        ) throw new Error('Ungültige OCR-Wortliste im Rechtschreibmanifest.')
        const bytes = await fsp.readFile(path.join(directory, expectedFile))
        if (bytes.length !== descriptor.size) throw new Error('Ungültige OCR-Wortlistenlänge.')
        const digest = crypto.createHash('sha256').update(bytes).digest('hex')
        if (digest !== descriptor.sha256) throw new Error('Beschädigte OCR-Wortliste.')
        return { language, descriptor, bytes }
      })().catch((error) => {
        spellingWordCandidatePromises.delete(language)
        throw error
      }))
    }
    return spellingWordCandidatePromises.get(language)
  })

  let handwritingRecognitionResourcesPromise = null
  handle(IPC.loadHandwritingRecognitionResources, async () => {
    handwritingRecognitionResourcesPromise ??= (async () => {
      const directory = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public', 'ocr')
      const manifestBuffer = await fsp.readFile(path.join(directory, 'manifest.json'))
      if (!manifestBuffer.length || manifestBuffer.length > 16 * 1024) throw new Error('Ungültiges Handschriftmodell-Manifest.')
      const manifest = JSON.parse(manifestBuffer.toString('utf8'))
      if (
        manifest?.format !== 'fanotes-neural-handwriting-v3'
        || manifest?.models?.desktop?.name !== 'PyLaia_IAM_CTC'
        || manifest?.models?.desktop?.precision !== 'fp32'
        || manifest?.models?.web?.name !== 'PyLaia_IAM_CTC'
        || manifest?.models?.web?.precision !== 'q8-dynamic'
        || !Number.isSafeInteger(manifest?.models?.web?.size)
        || manifest.models.web.size >= manifest.models.desktop.size * 0.4
        || manifest?.runtime?.name !== 'onnxruntime-web'
        || manifest?.runtime?.version !== '1.22.0'
      ) throw new Error('Unbekanntes Handschriftmodell.')

      const readResource = async (descriptor, maximumBytes) => {
        if (
          !descriptor
          || typeof descriptor.file !== 'string'
          || !/^[a-z0-9][a-z0-9._-]*$/u.test(descriptor.file)
          || !Number.isSafeInteger(descriptor.size)
          || descriptor.size <= 0
          || descriptor.size > maximumBytes
          || !/^[a-f0-9]{64}$/u.test(descriptor.sha256)
        ) throw new Error('Ungültige Handschriftmodell-Ressource.')
        const bytes = await fsp.readFile(path.join(directory, descriptor.file))
        if (bytes.length !== descriptor.size) throw new Error('Das Handschriftmodell ist unvollständig.')
        const digest = crypto.createHash('sha256').update(bytes).digest('hex')
        if (digest !== descriptor.sha256) throw new Error('Das Handschriftmodell ist beschädigt.')
        return bytes
      }

      const [model, wasm, characterBytes] = await Promise.all([
        readResource(manifest.models.desktop, 32 * 1024 * 1024),
        readResource(manifest.runtime, 16 * 1024 * 1024),
        readResource(manifest.characters, 256 * 1024),
      ])
      const characters = JSON.parse(characterBytes.toString('utf8'))
      if (
        !Array.isArray(characters)
        || characters.length !== manifest.characters.count
        || characters.some((character) => typeof character !== 'string' || Array.from(character).length !== 1)
      ) throw new Error('Der Zeichensatz des Handschriftmodells ist beschädigt.')
      return { manifest, model, wasm, characters }
    })().catch((error) => {
      handwritingRecognitionResourcesPromise = null
      throw error
    })
    return handwritingRecognitionResourcesPromise
  })

  handle(IPC.recognizeNativeHandwritingLine, async (_event, request) => recognizeNativeOcrLine(request))

  // A reading for the search gives way to whatever the user does in another window (null).
  handle(IPC.recognizeInkLine, async (event, request) => (request?.background === true && otherWindowInUse(event.sender) ? null : recognizeInkLine(request)))
  handle(IPC.recognizeIndexLine, async (_event, request) => getOcrIndexHost().recognize(request))
  handle(IPC.getOcrIndexInfo, async () => ({
    workers: getOcrIndexHost().workers(),
    onBattery: (() => { try { return powerMonitor.isOnBatteryPower() } catch { return false } })(),
  }))
  handle(IPC.inkPersonalModel, async (_event, request) => {
    const action = isPlainObject(request) ? request.action : null
    const service = getInkOcr()
    if (action === 'install') return service.installPersonalModel(request)
    if (action === 'remove') return service.removePersonalModel()
    return service.personalState()
  })

  handle(IPC.enhancedMathGetState, async () => getEnhancedMathService().state())
  handle(IPC.enhancedMathInstall, async (_event, request) => getEnhancedMathService().install(request))
  handle(IPC.enhancedMathRecognize, async (_event, request) => {
    if (!currentSettings.enhancedMathRecognition || !currentSettings.enhancedMathLicenseAccepted) {
      throw new Error('Das optionale Formelmodell ist in den Einstellungen nicht aktiviert.')
    }
    const threads = ocrThreadCount({ cores: os.cpus().length, configuredLimit: currentSettings.ocrThreadLimit })
    return getEnhancedMathService().recognize({ ...request, threads })
  })

  handle(IPC.qwenVisionGetState, async () => getQwenVisionService().state())
  handle(IPC.qwenVisionInstall, async (_event, request) => getQwenVisionService().install(request))
  handle(IPC.qwenVisionRecognize, async (_event, request) => {
    if (!currentSettings.experimentalHandwritingToText) {
      throw new Error('Handschrift zu Text ist experimentell und ausgeschaltet.')
    }
    if (!currentSettings.qwenVisionRecognition || !currentSettings.qwenVisionLicenseAccepted) {
      throw new Error('Qwen3-VL ist in den Einstellungen nicht aktiviert.')
    }
    return getQwenVisionService().recognize({
      ...request,
      language: currentSettings.recognitionLanguage === 'de' ? 'de' : 'en',
    })
  })

  handle(IPC.lmStudioListModels, async (_event, baseUrl, apiToken) => {
    await ensureBootstrap()
    return listLmStudioModels(baseUrl, apiToken)
  })

  handle(IPC.lmStudioTransform, async (_event, payload) => {
    await ensureBootstrap()
    return transformWithLmStudio(payload)
  })

  // Provider calls (ai-provider.cjs). A request with a `requestId` streams partial text to the renderer
  // that asked (IPC.aiStream) and can be stopped with IPC.aiCancel.
  const withAiRequest = async (event, payload, run) => {
    aiProviderModule ??= require('./ai-provider.cjs')
    const sender = event.sender
    const hooks = aiProviderModule.createRequestHooks(payload?.requestId, (message) => { if (!sender.isDestroyed()) sender.send(IPC.aiStream, message) })
    try { return await run(aiProviderModule, hooks) } finally { hooks.finish() }
  }

  handle(IPC.aiListModels, async (event, connection) => {
    await ensureBootstrap()
    return withAiRequest(event, null, (ai, hooks) => ai.listAiModels(connection, hooks))
  })

  handle(IPC.aiTest, async (event, connection) => {
    await ensureBootstrap()
    return withAiRequest(event, null, (ai, hooks) => ai.testAi(connection, hooks))
  })

  handle(IPC.aiTransform, async (event, payload) => {
    await ensureBootstrap()
    return withAiRequest(event, payload, (ai, hooks) => ai.transformWithAi(payload, hooks))
  })

  handle(IPC.aiAsk, async (event, payload) => {
    await ensureBootstrap()
    return withAiRequest(event, payload, (ai, hooks) => ai.askAi(payload, hooks))
  })

  handle(IPC.aiChat, async (event, payload) => {
    await ensureBootstrap()
    return withAiRequest(event, payload, (ai, hooks) => ai.chatAi(payload, hooks))
  })

  handle(IPC.aiCancel, async (_event, requestId) => {
    aiProviderModule ??= require('./ai-provider.cjs')
    aiProviderModule.cancelAiRequest(requestId)
  })

  // Subscription CLIs: installed / signed-in state and the CLI's own login in a terminal window.
  handle(IPC.aiCli, async (_event, request) => {
    aiProviderModule ??= require('./ai-provider.cjs')
    const aiCli = require('./aiCli.cjs')
    const provider = request && typeof request === 'object' ? request.provider : ''
    if (!aiCli.isCliProvider(provider)) throw new Error('Unbekannter AI-Anbieter.')
    if (request.action === 'login') return aiCli.startCliLogin(provider)
    return aiCli.cliStatus(provider)
  })

  handle(IPC.aiCapabilities, async (_event, provider) => {
    aiProviderModule ??= require('./ai-provider.cjs')
    return aiProviderModule.CAPABILITIES[provider] ?? null
  })

  handle(IPC.grokBuild, async (_event, request) => {
    await ensureBootstrap()
    const grokBuild = require('./grok-build.cjs')
    grokBuildLogin ??= grokBuild.createLogin()
    const action = request && typeof request === 'object' ? request.action : ''
    if (action === 'start') return grokBuildLogin.start()
    if (action === 'status') return grokBuildLogin.status()
    if (action === 'take') {
      const session = grokBuildLogin.take()
      if (!session) throw new Error('Die Grok-Build-Anmeldung ist noch nicht fertig.')
      return session
    }
    if (action === 'cancel') return grokBuildLogin.cancel()
    if (action === 'refresh') return grokBuild.refreshSession(request)
    throw new Error('Unbekannte Grok-Build-Aktion.')
  })

  handle(IPC.mcpLocal, async (_event, request) => {
    const host = localMcpHost()
    if (request?.action === 'regenerate') return host.regenerate()
    if (request?.action === 'reveal') return host.revealToken()
    return host.info()
  })

  handle(IPC.loadSecureSettings, async () => loadSecureSettings())

  // Whether the system keyring encrypts the API keys here; without one the AI settings say that they are only encoded.
  handle(IPC.secretsEncrypted, async () => { await keyringReady(); return secretSettings().encrypted() })

  handle(IPC.saveSettings, async (event, settings, options) => {
    await ensureBootstrap()
    return queueConfigMutation(async () => {
      const previousSettings = { ...currentSettings }
      let nextSettings = keepChannelMarker(diagnostics.keepDiagnosticsVersion(sanitizeSettings(settings, previousSettings), previousSettings), previousSettings)
      // No save drops an open share, and a window that has not loaded the list only adds to it.
      // The book's own window shares nothing: its copy of the list is as old as the window.
      const sharesNothing = Boolean(subjectBookWindow && !subjectBookWindow.isDestroyed() && event.sender === subjectBookWindow.webContents)
      nextSettings = { ...nextSettings, shareRecent: sharesNothing ? previousSettings.shareRecent : shareList.shareListForSave(previousSettings.shareRecent, nextSettings.shareRecent, options?.secretsLoaded === true) }
      const clearProtectedSecrets = options?.clearProtectedSecrets === true
      if (clearProtectedSecrets) {
        // "Standard wiederherstellen" wipes the other protected secrets but never the AI provider setup and its keys.
        nextSettings = { ...nextSettings, ...Object.fromEntries(AI_KEPT_SETTING_KEYS.map((key) => [key, previousSettings[key]]).filter(([, value]) => value !== undefined)) }
        secretSettings().clear([...AI_SECRET_SETTING_KEYS, ...SECRET_LIST_SETTING_KEYS])
      } else if (options?.secretsLoaded !== true) {
        // The renderer had not read the secrets yet (its copy is blank): a blank value is not a request to delete.
        for (const key of SECRET_SETTING_KEYS) if (nextSettings[key] === '' && previousSettings[key]) nextSettings[key] = previousSettings[key]
      }
      try {
        await persistConfig({ vaultPath: currentVaultPath, settings: nextSettings, preserveProtectedSecrets: true })
        currentSettings = nextSettings
        importWatcher?.nudge()
        diagnosticsService()?.applySettings(currentSettings)
        audit.settingsChanged(previousSettings, currentSettings)
        applyThemeToShell(currentSettings.theme)
        void localMcpHost().apply(currentSettings).catch(() => {})
        void applyOsSearch()
      } catch (error) {
        currentSettings = previousSettings
        throw error
      }
      updateManager?.configure()
      if (updateManager && (
        previousSettings.backgroundUpdates !== currentSettings.backgroundUpdates
        || previousSettings.autoCheckUpdates !== currentSettings.autoCheckUpdates
      )) void syncBackgroundUpdates(updateManager)
      return { ...currentSettings }
    })
  })

  handle(IPC.resetAppData, async () => {
    if (appDataResetInProgress) return { restarting: true }
    appDataResetInProgress = true
    updateManager?.stop()

    try {
      // Let already accepted vault writes finish before the renderer and main
      // process restart. The reset itself never removes vault documents.
      const pendingVaultWrites = [
        ...pendingVaultFileWrites(),
        ...folderColorMutationQueues.pending(),
        treeCacheWriter.drop(),
        noteTagsWriter.drop(),
      ]
      await Promise.allSettled(pendingVaultWrites)
      await configMutationQueue.catch(() => {})
      await configWriteQueue.catch(() => {})

      const activeSession = mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.session
        : session.defaultSession
      await Promise.allSettled([
        activeSession.clearData(),
        activeSession.clearCodeCaches({}),
        activeSession.clearAuthCache(),
        activeSession.clearHostResolverCache(),
      ])

      const marker = JSON.stringify({
        version: 1,
        userDataPath: path.resolve(app.getPath('userData')),
        createdAt: new Date().toISOString(),
      })
      await atomicWrite(pendingAppDataResetPath(), `${marker}\n`, { encoding: 'utf8', mode: 0o600 })

      setTimeout(() => {
        allowWindowClose = true
        invalidateCloseWarningState()
        auditAccess.quit()
        relaunchSelf(app)
        app.exit(0)
      }, 100)
      return { restarting: true }
    } catch (error) {
      appDataResetInProgress = false
      throw error
    }
  })

  // The "Was ist neu" card only shows in packaged builds (or with the QA version override), so unpackaged test runs
  // are never blocked by its overlay and never record a seen version.
  const whatsNewEnabled = () => app.isPackaged || Boolean(process.env.FANOTES_QA_VERSION)
  handle(IPC.updateGetState, async () => updateManager ? { ...updateManager.getState(), whatsNewEnabled: whatsNewEnabled() } : {
    whatsNewEnabled: whatsNewEnabled(),
    status: 'idle',
    supported: false,
    currentVersion: app.getVersion(),
    latestVersion: null,
    publishedAt: null,
    releaseNotes: [],
    downloadedBytes: 0,
    totalBytes: 0,
    progress: 0,
    error: null,
    checkedAt: null,
    installationKind: process.platform === 'win32' ? 'windows-installer' : 'managed-appimage',
    autoCheckUpdates: currentSettings.autoCheckUpdates,
    autoDownloadUpdates: currentSettings.autoDownloadUpdates,
    installUpdatesOnQuit: currentSettings.installUpdatesOnQuit,
    backgroundUpdates: currentSettings.backgroundUpdates,
    updateChannel: currentSettings.updateChannel,
  })

  handle(IPC.updateCheck, async () => (await ensureUpdateManager()).check({ manual: true }))
  handle(IPC.updateDownload, async () => (await ensureUpdateManager()).download())
  handle(IPC.updateInstall, async () => {
    const manager = await ensureUpdateManager()
    const current = manager.getState()
    if (current.status !== 'downloaded') throw new Error('Es ist noch kein vollständig geprüftes Update bereit.')
    requestUpdateRestart()
    return manager.getState()
  })
  handle(IPC.updateInstallLater, async (_event, requested) => (await ensureUpdateManager()).requestInstallOnQuit(requested !== false))

  // A vault file FaNotes has no view for: in the system's default app, or only shown in its folder when it could run code.
  handle(IPC.openOutside, async (_event, relativePath) => {
    await ensureBootstrap()
    const { target } = await resolveVaultPathPhysical(relativePath)
    return openFileOutside(target, { shell, lstat: fsp.lstat })
  })

  handle(IPC.revealInFolder, async (_event, relativePath) => {
    await ensureBootstrap()
    const { target } = await resolveVaultEntry(relativePath, { allowRoot: true, allowInternal: true, asContent: true })
    shell.showItemInFolder(target)
  })

  // "Inhalt anzeigen" of a .fanote note in the vault (logical path in).
  handle(IPC.showFanoteContents, async (_event, relativePath) => {
    await ensureBootstrap()
    const archiveRelative = fanoteOpen().archivePathForLogical(relativePath)
    if (!archiveRelative) throw new Error(localizeText('Das ist keine .fanote-Notiz.', currentUiLanguage()))
    let target
    try {
      ;({ target } = await resolveVaultPath(archiveRelative, { expected: 'file', asContent: true }))
    } catch {
      throw new Error(localizeText('Zu dieser Notiz gibt es keine .fanote-Datei.', currentUiLanguage()))
    }
    await showFanoteContentsOf(target)
  })

  // Before a sync conflict is compared or resolved: the open working copy of this archive (vault path of the
  // `.fanote`) is packed, so the archive on disk holds every saved edit. No working copy: nothing happens.
  handle(IPC.fanoteFlushArchive, async (_event, archivePath) => {
    await ensureBootstrap()
    if (!fanoteVaultInstance || !currentVaultPath || typeof archivePath !== 'string' || !fanoteLayout.isFanotePath(archivePath)) return { written: false }
    const relative = normalizeRelativePath(archivePath).split(path.sep).join('/')
    const result = await fanoteVaultInstance.flush(currentVaultPath, await fanoteArchiveAbsolute(currentVaultPath, relative, { allowMissing: true }), 'conflict')
    return { written: Boolean(result?.written) }
  })

  // Another note at the path of an open one (FanoteSessions.waitsForWindow): which notes the window has, and its two steps.
  const openArchive = async (archivePath) => fanoteArchiveAbsolute(currentVaultPath, normalizeRelativePath(archivePath).split(path.sep).join('/'), { allowMissing: true })
  let windowNotesTold = Promise.resolve()
  const inTurn = (listener) => (...args) => (windowNotesTold = windowNotesTold.catch(() => undefined).then(() => listener(...args)))
  handle(IPC.windowNotes, inTurn(async (_event, notes) => {
    await ensureBootstrap()
    if (!currentVaultPath || !isPlainObject(notes)) return
    const root = currentVaultPath
    const open = (await Promise.all((Array.isArray(notes.open) ? notes.open.slice(0, 500) : []).map(async (notePath) => {
      const archivePath = fanoteOpen().archivePathForLogical(typeof notePath === 'string' ? notePath.replace(/\.markdown$/iu, '.md') : null)
      return archivePath ? fanoteArchiveAbsolute(root, archivePath, { allowMissing: true }) : null
    }))).filter(Boolean)
    // In the order they were sent: a tab that was closed and opened again shows as both.
    if (root === currentVaultPath) fanoteVault().setWindowNotes(root, open)
  }))
  handle(IPC.takeReplacedNote, async (_event, archivePath) => {
    await ensureBootstrap()
    if (!fanoteVaultInstance || !currentVaultPath || typeof archivePath !== 'string' || !fanoteLayout.isFanotePath(archivePath)) return { taken: false }
    const root = currentVaultPath
    const { taken, conflictPath, current } = await fanoteVaultInstance.takeReplacement(root, await openArchive(archivePath))
    const copy = conflictPath ? fanoteArchiveIdentity(root, conflictPath) : null
    return {
      taken,
      ...(current ? { current } : {}),
      notePath: taken ? await fanoteLogicalPathOf(root, normalizeRelativePath(archivePath).split(path.sep).join('/')).catch(() => null) : null,
      ...(copy ? { copyPath: await fanoteLogicalPathOf(root, copy).catch(() => null) ?? copy } : {}),
    }
  })
  handle(IPC.showsReplacedNote, async (_event, archivePath) => {
    if (!fanoteVaultInstance || !currentVaultPath || typeof archivePath !== 'string' || !fanoteLayout.isFanotePath(archivePath)) return
    fanoteVaultInstance.showsReplacement(currentVaultPath, await openArchive(archivePath))
  })

  handle(IPC.openExternal, async (_event, url) => openExternalSafely(url))
  {
    const school = createSchoolBridge({ Notification, getWindow: () => mainWindow, env: process.env, packaged: app.isPackaged })
    handle(IPC.schoolFetch, school.schoolFetch)
    handle(IPC.schoolNotify, school.schoolNotify)
  }
  registerAddonIpc(handle, createAddonStore(path.join(app.getPath('userData'), 'addons')))
  registerSyncIpc(handle, createSyncHost({
    // .fanote archives: settled working copies are packed before a scan; an archive the sync wrote or removed
    // reloads (or waits to merge in) its open working copy at once.
    ...fanoteSyncHooks(),
    holdWrite: testSyncWriteHold(),
    replaceFile: replaceRead,
    vaultRoot: () => assertCurrentVaultRoot(),
    userDataDirectory: app.getPath('userData'),
    safeStorage,
    keyringReady,
    trashItem: (target) => shell.trashItem(target),
    folderLocations: (root) => {
      // Without the folder links, every linked note would look missing and be put back inside the vault folder.
      if (folderLocations.isUnreadableStore(folderLocationStoreNow())) throw new Error('Die Ordnerzuordnungen konnten nicht gelesen werden. Der Sync wartet.')
      return folderLocationMap(root)
    },
    // A sync write waits for a save of the same note in progress (and the other way round), and the version a pull
    // replaces or removes is kept in the note's history first.
    serialize: (root, relativePath, operation) => queueLogicalFileWrite(root, currentVaultGeneration, relativePath, operation),
    beforeReplace: async (root, relativePath, next = null) => {
      if (root !== currentVaultPath) return
      if (/\.fanote$/iu.test(relativePath)) {
        // The archive a pull replaces or removes: kept as a thin snapshot unless it is already the newest one.
        if (fanoteVaultInstance) await fanoteVaultInstance.snapshotBeforeReplace(root, await fanoteArchiveAbsolute(root, relativePath, { allowMissing: true })).catch(() => undefined)
        return
      }
      if (next && /\.(?:md|markdown)$/iu.test(relativePath)) await noteFacts(relativePath).then((note) => { if (note) syncedTexts.set(relativePath, note) }, () => undefined)
      await keepBeforeSync(relativePath, next)
    },
  }), { arriving: (vaultId, paths) => arrivingFiles.set(vaultId, paths) })
  // .fanote conversion (docs/FANOTE_FORMAT.md 11). The working-copy layer gives the preview renderer and the busy check
  // (fanoteConversionHooks); the note lock is the same queue sync writes use. Converting back and exporting in the old
  // format first pack and close every open working copy, so no session outlives its archive.
  const conversionHooks = fanoteConversionHooks()
  const { CONVERT_CHANNELS } = require('./fanote-convert.cjs')
  fanoteConverter = registerFanoteConversionIpc({
    handle: (channel, listener) => handle(channel, async (...args) => {
      if (channel === CONVERT_CHANNELS.revert || channel === CONVERT_CHANNELS.exportLegacy) {
        await conversionHooks.releaseSessions(await assertCurrentVaultRoot())
      }
      const result = await listener(...args)
      // Most rounds find nothing to convert: those leave the stored list alone.
      if ((result?.converted > 0 || result?.removedPaths?.length) && currentVaultPath) discardTreeCache(currentVaultPath)
      return result
    }),
    host: {
      // For the AI access that runs beside the app (local-mcp-transport.cjs reads it).
      onNewNotePolicy: async (policy) => {
        const file = path.join(app.getPath('userData'), require('./local-mcp-transport.cjs').NEW_NOTES_FILE)
        await atomicWrite(file, JSON.stringify({ vault: currentVaultPath, ...policy }), { encoding: 'utf8', mode: 0o600 }).catch((error) => console.warn('FaNotes: new note policy was not stored:', error?.message ?? error))
      },
      renderPreview: conversionHooks.renderPreview,
      writeFanote: (input) => fanoteZipPool.writeFanote(fanoteStore.core, input),
      isBusy: conversionHooks.isBusy,
      isStatisticsSave: (relativePath, mtimeMs) => statisticsSaves.get(relativePath) === mtimeMs,
      vaultRoot: () => assertCurrentVaultRoot(),
      isEnabled: () => fanoteFormatEnabled(),
      // Notes in linked folders are converted where they live; without readable links nothing is converted.
      folderLocations: (root) => {
        if (folderLocations.isUnreadableStore(folderLocationStoreNow())) throw new Error('Die Ordnerzuordnungen konnten nicht gelesen werden. Die Umwandlung wartet.')
        return folderLocationMap(root)
      },
      log: (message, detail) => console.warn(`FaNotes: ${message}`, detail ? JSON.stringify(detail) : ''),
      onLinkedRepair: (root, result) => showLinkedRepairNotice(root, result),
      isCurrentVault: (root) => root === currentVaultPath,
      arriving: (root) => arrivingFiles.of(root),
      onWriting: (root, paths) => importerFiles.add(root, paths),
      replaceArchive: async (root, archive, write) => {
        const file = root === currentVaultPath ? await fanoteArchiveAbsolute(root, archive, { allowMissing: true }).catch(() => null) : null
        return file ? fanoteVault().writeIntoArchive(root, file, write) : write()
      },
      onRenamed: (root, moves) => followImportedNote(root, moves),
      // Whether a note was ever in a linked folder as sync saw it (the repair never brings back a deleted note).
      knownSyncPaths: (root) => knownSyncPaths(app.getPath('userData'), root),
      vaultHasSyncHistory: (root) => vaultHasSyncHistory(app.getPath('userData'), root),
      appVersion: app.getVersion(),
      deviceName: os.hostname(),
      withNoteLock: (paths, operation) => queueLogicalFileWrites(currentVaultPath, currentVaultGeneration, paths, operation),
      chooseDirectory: async () => {
        const picked = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
        return picked.canceled ? null : picked.filePaths[0] || null
      },
    },
  })
  // "Notiz einfügen": another note's content into the open one (electron/note-insert/).
  require('./note-insert/host.cjs').registerNoteInsertIpc({
    handle,
    host: {
      ready: () => ensureBootstrap(),
      internalDirectory: INTERNAL_VAULT_DIRECTORY,
      worksheetFormats: WORKSHEET_FORMATS,
      pickFile: async () => {
        // Test harness only, like pickFanoteFiles.
        const scripted = process.env.FANOTES_TEST_PICK_FILES
        if (scripted) return scripted.split(path.delimiter)[0] || null
        const picked = await dialog.showOpenDialog(mainWindow, localizedDialog({
          title: 'Notiz einfügen',
          buttonLabel: 'Einfügen',
          properties: ['openFile'],
          filters: [{ name: 'FaNotes-Notizen', extensions: ['fanote'] }],
        }))
        return picked.canceled ? null : picked.filePaths[0] || null
      },
      vaultNoteFor: async (file) => {
        if (!currentVaultPath || !/\.fanote$/iu.test(file)) return null
        const identity = await fanoteOpen().relativeInside(currentVaultPath, file) ?? folderLocations.identityPath(currentVaultPath, file, folderLocationMap(currentVaultPath))
        if (!identity || identity.startsWith('.fanotes/')) return null
        const summary = await require('./fanote-store.cjs').peekFanote(file)
        return summary.error || summary.readOnly || summary.kind === 'story' ? null : fanoteLayout.logicalPathFor(identity, summary.kind, summary.legacyExtension)
      },
      vaultRoot: () => assertCurrentVaultRoot(),
      assertNotePath: (value) => {
        const notePath = normalizeRelativePath(value).split(path.sep).join('/')
        assertNotePath(notePath)
        return notePath
      },
      queueLogicalFileWrites: (paths, operation) => queueLogicalFileWrites(currentVaultPath, currentVaultGeneration, paths, operation),
      readRegularFile: (target, maxBytes = MAX_FAMD_BYTES) => readRegularFileNoFollow(target, maxBytes),
      snapshotNoteHistory: (notePath, options) => snapshotNoteHistory(notePath, options),
      pending: pendingInserts,
      composeMarkdownSave: require('./markdown-save.cjs').composeMarkdownSave,
      writeNewWorksheet: async ({ document, extension, source, htmlSha256 }) => {
        const { root, worksheetsDirectory } = await ensureInternalWorksheetsDirectory()
        const file = path.join(worksheetsDirectory, `${document.id}${extension}`)
        const data = path.join(worksheetsDirectory, `${document.id}.json`)
        const now = new Date().toISOString()
        const format = WORKSHEET_FORMATS.get(extension)
        const checked = validateWorksheetDocument({
          ...document, schemaVersion: 1, kind: format.kind, mimeType: format.mimeType, htmlSha256, createdAt: now, updatedAt: now,
          sourceRelativePath: toRelativePosix(root, file), dataRelativePath: toRelativePosix(root, data),
        }, document.id)
        await queueFileWrite(file, () => atomicWrite(file, source, { mode: 0o600 }))
        await queueFileWrite(data, () => atomicWrite(data, `${JSON.stringify(checked, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 }))
      },
      atomicWrite, companionNotePath, ensureInternalAssetsDirectory, ensurePdfSideDirectory, invalidateFamdCompanion, pdfSideFileFor,
      beforeInkChange, inkChanged, noteInkFile: noteInkToRead, queueFileWrite, rememberNoteWrite, resolveVaultPath, writableNoteInkFile, stripBom, stripFamdPayload, toLf, validateWorksheetBytes, validateWorksheetDocument,
      worksheetIdsFromMarkdown, worksheetsDirectoryFor,
    },
  })
  fanoteImporter = registerFanoteImportIpc({ handle, host: fanoteConverter.host })
  handle(IPC.tabletDetect, async () => ({ names: await require('./tablet-detect.cjs').detectTabletNames() }))
  // Settings > Anzeigesystem: X11 or native Wayland (electron/display-mode.cjs). The choice applies at the next start.
  const displayModeSnapshot = () => {
    const state = linuxDisplay.dir ? displayMode.readDisplayState(linuxDisplay.dir) : { preference: null, failed: null }
    return {
      supported: process.platform === 'linux',
      mode: state.preference ?? 'auto',
      active: linuxInputStartup.ozone === 'wayland' ? 'wayland' : 'x11',
      reason: linuxDisplay.reason || '',
      // --ozone-platform on the command line (a desktop entry, a shell alias) beats the setting: say so in the card.
      byStartCommand: linuxDisplay.source === 'cli',
      waylandFailed: Boolean(state.failed),
      waylandSession: displayMode.hasWaylandSession(process.env),
      hyprland: displayMode.isHyprlandSession(process.env),
      penPresent: Boolean(linuxDisplay.penPresent),
      monitorScale: linuxInputStartup.monitorScale ?? null,
      zeroScaling: Boolean(linuxInputStartup.hyprlandZeroScaling),
    }
  }
  handle(IPC.displayModeGet, async () => displayModeSnapshot())
  handle(IPC.displayModeSet, async (_event, mode) => {
    if (process.platform !== 'linux' || !linuxDisplay.dir || !displayMode.setDisplayPreference(linuxDisplay.dir, mode)) throw new Error('Das Anzeigesystem konnte nicht gespeichert werden.')
    return displayModeSnapshot()
  })
  handle(IPC.uiZoom, (event, action) => {
    const contents = event.sender
    const factor = shellState.nextZoomFactor(contents.getZoomFactor(), action === 'in' || action === 'out' ? action : 'reset')
    contents.setZoomFactor(factor)
    writeShellState({ uiZoom: factor })
    return factor
  })
  handle(IPC.setFullscreen, (event, on) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return false
    win.setFullScreen(Boolean(on))
    return win.isFullScreen()
  })
  handle(IPC.desktopThemeGet, async () => {
    if (process.platform !== 'linux') return { available: false, source: null, dark: true, vars: null, windowBackground: null, preview: null }
    const state = await ensureDesktopTheme().refresh()
    // Settings only reads the palette for its preview: do not keep watching the desktop's config folders unless the
    // Hyprland scheme itself is selected.
    if (shellTheme !== 'hyprland') releaseDesktopTheme()
    return state ?? { available: false, source: null, dark: true, vars: null, windowBackground: null, preview: null }
  })
  handle(IPC.captureWindow, async (event) => encodeWindowCapture(await event.sender.capturePage()))
  // A lossless picture of one rectangle of the window (CSS px): the note view the tab snapshots keep (renderer lib/tabSnapshot).
  handle(IPC.captureRect, async (event, rect) => {
    const box = rect && typeof rect === 'object' ? rect : {}
    const [x, y, width, height] = [box.x, box.y, box.width, box.height].map((value) => Math.round(Number(value)))
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width < 16 || height < 16 || width > 8192 || height > 8192) return null
    const image = await event.sender.capturePage({ x, y, width, height })
    const size = image.getSize()
    if (!size.width || !size.height) return null
    // Compressed in the worker: this runs 1.2 s after every stroke, and the main thread must be free for the next one.
    const png = await fanoteZipPool.pngOf(image.toBitmap(), size.width, size.height).catch(() => image.toPNG())
    return { png, width: size.width, height: size.height }
  })
  handle(IPC.fanotePreviewAck, async (_event, requestId) => {
    const waiter = fanotePreviewWaiters.get(requestId)
    if (!waiter) return false
    clearTimeout(waiter.ackTimer)
    return true
  })
  handle(IPC.fanotePreviewResult, async (_event, requestId, bytes) => {
    const waiter = fanotePreviewWaiters.get(requestId)
    if (!waiter) return false
    fanotePreviewWaiters.delete(requestId)
    clearTimeout(waiter.timer)
    clearTimeout(waiter.ackTimer)
    const data = bytes instanceof Uint8Array ? bytes : ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
    // Only a PDF is accepted as a preview, and only up to the archive's own limits.
    const valid = data && data.length > 8 && data.length < 512 * 1024 * 1024 && Buffer.from(data.subarray(0, 5)).toString('latin1') === '%PDF-'
    waiter.resolve(valid ? data : null)
    return valid
  })

  handle(IPC.renderPdfPage, async (_event, request) => {
    await ensureBootstrap()
    if (!request || typeof request.path !== 'string') throw new Error('Die PDF-Rasteranfrage ist unvollständig.')
    const geometry = ['pageIndex', 'pixelWidth', 'pixelHeight', 'pagePixelWidth', 'pagePixelHeight', 'originX', 'originY', 'rotation']
    for (const name of geometry) {
      if (!Number.isSafeInteger(request[name])) throw new Error('Die PDF-Rasteranfrage ist unvollständig.')
    }
    // The PDFs of a note's PDF worksheets (pages inserted into a note) live in the internal folder and are drawn the same way.
    const worksheetPdf = /^\.fanotes\/worksheets\/[a-zA-Z0-9_-]{1,96}\.pdf$/u.test(request.path)
    const { target } = await resolveVaultPath(request.path, { expected: 'file', allowInternal: worksheetPdf })
    const info = await fsp.lstat(target)
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Die PDF-Datei konnte nicht gelesen werden.')
    const pdfium = require('./pdfium.cjs')
    // Too large for the sidecar: an empty answer makes pdf.js paint this PDF; other PDFs stay on PDFium.
    if (info.size > pdfium.MAX_PAYLOAD_BYTES) return {}
    const key = `${target}:${info.mtimeMs}:${info.size}`
    return pdfium.renderPdfPage({
      key,
      readBytes: () => readRegularFileNoFollow(target, WORKSHEET_FORMATS.get('.pdf').maxBytes),
      pageIndex: request.pageIndex,
      pixelWidth: request.pixelWidth,
      pixelHeight: request.pixelHeight,
      pagePixelWidth: request.pagePixelWidth,
      pagePixelHeight: request.pagePixelHeight,
      originX: request.originX,
      originY: request.originY,
      rotation: request.rotation,
      password: typeof request.password === 'string' ? request.password : '',
    })
  })

  registerUnsavedHandlers()
  notePopouts().register(handle)
  // `kept`: the user leaves unsaved work behind (it is in the store); otherwise everything is on disk.
  ipcMain.on(IPC.confirmClose, (event, options) => {
    if (!isTrustedIpcSender(event)) return
    const kept = options?.kept === true
    if (subjectBookWindow && !subjectBookWindow.isDestroyed() && event.sender === subjectBookWindow.webContents) {
      if (popoutFlushed) { popoutFlushed(); return }
      if (kept) keepUnsavedForNextStart(BOOK_WINDOW)
      else { unsavedStore.discardSession(BOOK_WINDOW); writeCapture.disarm() }
      closeWindowAllowed(subjectBookWindow)
      return
    }
    if (!mainWindow || mainWindow.isDestroyed() || allowWindowClose) return
    void (async () => {
      // The renderer flushed every note into the working copies: write the archives before anything else.
      if (!kept) await packFanoteSessions('quit', sessionEnding ? SESSION_END_PACK_MS : undefined)
      const restartForUpdate = closeDialogRestart || (updateRestartRequestedAt > 0 && Date.now() - updateRestartRequestedAt < 60_000)
      updateRestartRequestedAt = 0
      closeDialogRestart = false
      closeDialogOpen = false
      if (updateManager) {
        try {
          if (restartForUpdate) {
            // Everything is saved: hand over to the helper, which swaps the
            // file and starts the new version (or restores the old one).
            await updateManager.prepareInstall({ mode: 'relaunch' })
          } else {
            // Installs without reopening FaNotes. The package may also have been
            // staged by the background run while this window was open.
            await updateManager.installOnQuit()
          }
        } catch (error) {
          if (restartForUpdate) {
            // The old version keeps running; the Settings page shows why.
            console.warn('Das Update konnte nicht gestartet werden:', error?.message ?? error)
            allowWindowClose = false
            invalidateCloseWarningState()
            quitRequested = false
            return
          }
          console.warn('Das vorbereitete FaNotes-Update konnte beim Beenden nicht installiert werden:', error?.message ?? error)
        }
      }
      closeMainWindowNow({ kept })
    })()
  })
  ipcMain.on(IPC.cancelClose, (event) => {
    if (!isTrustedIpcSender(event) || !mainWindow || mainWindow.isDestroyed()) return
    // The pop-out stays open: its work is stored and its window keeps trying, the main window is not concerned.
    if (event.sender !== mainWindow.webContents) { popoutFlushed?.(); return }
    allowWindowClose = false
    // The app goes on, so nothing that was asked for with this close is still wanted. The stored copy stays until a
    // later close saves everything: the app may be killed before that.
    updateRestartRequestedAt = 0
    closeDialogRestart = false
    closeDialogOpen = false
    quitRequested = false
    bookReport = null
    writeCapture.disarm()
    invalidateCloseWarningState()
  })
  ipcMain.on(IPC.rememberedWritten, (event) => { if (isTrustedIpcSender(event)) rememberedState.written() })
  ipcMain.on(IPC.requestClose, (event) => {
    if (!isTrustedIpcSender(event)) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    if (win === mainWindow) closeDialogOpen = false
    win.close()
  })
}

function installSecurityPolicy() {
  const currentSession = session.defaultSession
  currentSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  currentSession.setPermissionCheckHandler(() => false)

  // The policy and isolation headers live in content-security-policy.cjs (see there for how they reach
  // file://, dev-server and custom-scheme documents).
  installSecurityHeaders(currentSession, { isDevServer: () => Boolean(trustedDevUrl()) })
}

function installModelProtocol() {
  const resourceRoot = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public', 'ocr')
  protocol.handle('fanotes-model', async (request) => {
    try {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
      const url = new URL(request.url)
      if (url.hostname !== 'local' || url.username || url.password || url.search || url.hash) {
        return new Response(null, { status: 404 })
      }
      const relative = decodeURIComponent(url.pathname).replace(/^\/+|\/+$/gu, '')
      if (
        relative.length > 240
        || !/^(?:(?:fanotes-trocr(?:-web)?|trocr-runtime|fanotes-ink)\/(?:onnx\/)?[a-z0-9][a-z0-9._-]*|ort-wasm-simd-threaded\.wasm)$/u.test(relative)
      ) return new Response(null, { status: 404 })
      const target = path.join(resourceRoot, ...relative.split('/'))
      const info = await fsp.lstat(target)
      if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > 100 * 1024 * 1024) {
        return new Response(null, { status: 404 })
      }
      const response = await net.fetch(pathToFileURL(target).href)
      const headers = new Headers(response.headers)
      const extension = path.extname(target).toLowerCase()
      if (extension === '.mjs') headers.set('Content-Type', 'text/javascript; charset=utf-8')
      if (extension === '.wasm') headers.set('Content-Type', 'application/wasm')
      headers.set('Access-Control-Allow-Origin', '*')
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD')
      headers.set('Cross-Origin-Resource-Policy', 'cross-origin')
      return new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

function forwardLockedSheetZoom(webContents) {
  // Page pinch-zoom would fight the note scroller and smear text. Sheet zoom
  // is handled in the renderer; lock Chromium's visual zoom to 100%.
  void webContents.setVisualZoomLevelLimits(1, 1)
  // Locked visual zoom swallows trackpad pinch unless we forward it.
  webContents.on('zoom-changed', (_event, direction) => {
    if (webContents.isDestroyed()) return
    if (direction !== 'in' && direction !== 'out') return
    webContents.send('fanotes:sheet-zoom', direction)
  })
}

// Window background and native chrome follow the app theme. The theme is also kept in a tiny
// hint file because the window is created before the settings file has been read.
const THEME_WINDOW_BACKGROUNDS = {
  oled: '#000000', dark: '#191919', midnight: '#17181b', forest: '#171a18', aurora: '#18181c',
  light: '#f7f6f3', sepia: '#fbfaf7', snow: '#eef5fc',
}
const themeHintPath = () => path.join(app.getPath('userData'), 'theme-hint.json')
function themeWindowBackground(theme) {
  if (theme === 'hyprland') return desktopThemeLast?.windowBackground ?? readThemeHintFile()?.background ?? '#191919'
  return THEME_WINDOW_BACKGROUNDS[theme] ?? '#f7f6f3'
}
function readThemeHintFile() {
  try { return JSON.parse(fs.readFileSync(themeHintPath(), 'utf8')) } catch { return null }
}
function readThemeHint() {
  const theme = readThemeHintFile()?.theme
  if (theme === 'hyprland' && process.platform === 'linux') return theme
  return typeof theme === 'string' && (theme === 'system' || theme in THEME_WINDOW_BACKGROUNDS) ? theme : 'light'
}
function windowBackgroundForTheme(theme) {
  if (theme !== 'system') return themeWindowBackground(theme)
  return nativeTheme.shouldUseDarkColors ? themeWindowBackground('dark') : themeWindowBackground('light')
}

// "Desktop (Hyprland)": the palette watcher runs only while that scheme is selected (or the renderer asks for it
// in the settings). It pushes every change to all windows, so switching the desktop theme re-colours the app live.
let desktopThemeWatcher = null
let desktopThemeLast = null
let shellTheme = 'light'
function ensureDesktopTheme() {
  if (desktopThemeWatcher) return desktopThemeWatcher
  desktopThemeWatcher = hyprlandTheme.createWatcher({ nativeTheme }, (state) => {
    desktopThemeLast = state
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC.desktopThemeChanged, state)
    }
    if (shellTheme === 'hyprland') applyThemeToShell('hyprland')
  })
  return desktopThemeWatcher
}
/** Closes the palette watcher (and its inotify watches) while another scheme is selected; the last state is kept. */
function releaseDesktopTheme() {
  if (!desktopThemeWatcher) return
  desktopThemeWatcher.close()
  desktopThemeWatcher = null
}
function applyThemeToShell(theme) {
  const known = theme === 'system' || theme in THEME_WINDOW_BACKGROUNDS || (theme === 'hyprland' && process.platform === 'linux') ? theme : 'light'
  shellTheme = known
  if (known === 'hyprland') void ensureDesktopTheme().refresh().catch(() => {})
  else releaseDesktopTheme()
  const dark = known === 'hyprland'
    ? (desktopThemeLast?.dark ?? readThemeHintFile()?.dark ?? true)
    : ['oled', 'dark', 'midnight', 'forest', 'aurora'].includes(known)
  nativeTheme.themeSource = known === 'system' ? 'system' : dark ? 'dark' : 'light'
  const background = windowBackgroundForTheme(known)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.setBackgroundColor(background)
  }
  try {
    writeFileAtomicSync(themeHintPath(), JSON.stringify(known === 'hyprland' ? { theme: known, background, dark } : { theme: known }))
  } catch { /* the hint is optional */ }
}

// Window geometry and UI zoom survive restarts. Stored next to the theme hint, read before the settings exist.
// Undo snapshots are kept per vault (one sub folder per vault root), so a token from vault A can never restore a
// note into vault B: in B the token simply does not exist.
const trashUndoRoot = () => path.join(app.getPath('userData'), 'undo-trash')
/** Expires old snapshots of every vault and of the former shared folder layout. */
async function sweepTrashUndo() {
  try {
    const base = trashUndoRoot()
    await trashUndo.purgeOld(base)
    for (const name of await fsp.readdir(base)) if (/^vault-[0-9a-f]{32}$/u.test(name)) await trashUndo.purgeOld(path.join(base, name))
  } catch { /* nothing to sweep */ }
}
const trashUndoDir = () => path.join(trashUndoRoot(), `vault-${vaultExclusionLists.vaultKey(currentVaultPath || '')}`)
const windowStatePath = () => path.join(app.getPath('userData'), 'window-state.json')
function readWindowState() {
  try {
    const raw = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'))
    return { raw, restored: shellState.restoreWindowState(raw, require('electron').screen.getAllDisplays().map((display) => display.workArea)) }
  } catch { return { raw: {}, restored: null } }
}
let shellStateCache = {}
function writeShellState(patch) {
  shellStateCache = { ...shellStateCache, ...patch }
  try { writeFileAtomicSync(windowStatePath(), JSON.stringify(shellStateCache)) } catch { /* remembering is optional */ }
}
function trackWindowState(win, initial) {
  let timer = null
  const save = () => {
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return
    const maximized = win.isMaximized()
    // While maximized, keep the last normal bounds so un-maximizing returns to them.
    writeShellState(maximized ? { maximized } : { ...win.getBounds(), maximized })
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 400); timer.unref?.() }
  win.on('resize', later)
  win.on('move', later)
  win.on('maximize', later)
  win.on('unmaximize', later)
  win.on('close', () => { clearTimeout(timer); save() })
  if (initial?.maximized) win.maximize()
}

/** True when a tiling compositor decides the window size (Hyprland): smaller minimum, page without its own minimum. */
const tilingSession = process.platform === 'linux' && displayMode.isHyprlandSession(process.env)
function applyTilingPageLayout(win) {
  // Every document of the window (a reload included) gets the CSS again; it replaces body{min-width:940px;min-height:620px}.
  win.webContents.on('dom-ready', () => { win.webContents.insertCSS(shellState.TILING_PAGE_CSS).catch(() => {}) })
}

async function createWindow() {
  const themeHint = readThemeHint()
  const savedShell = readWindowState()
  shellStateCache = savedShell.raw && typeof savedShell.raw === 'object' ? savedShell.raw : {}
  const savedWindow = savedShell.restored
  applyThemeToShell(themeHint)
  allowWindowClose = false
  invalidateCloseWarningState()
  // The 940x640 minimum is cut to the work area so the bottom of the UI is never off-screen on small laptops.
  let primaryWorkArea = null
  try { primaryWorkArea = require('electron').screen.getPrimaryDisplay().workArea } catch { /* defaults below */ }
  // Hyprland tiles windows: a smaller minimum and a page that follows it (the tile is half or a quarter of the screen).
  const minimumSize = shellState.minimumWindowSize(primaryWorkArea, { tiling: tilingSession })
  const fitToWorkArea = (value, available) => (available > 0 ? Math.min(value, available) : value)
  diagnosticsServiceInstance?.enter('window')
  mainWindow = new BrowserWindow({
    width: Math.max(minimumSize.width, fitToWorkArea(savedWindow?.width ?? 1480, primaryWorkArea?.width ?? 0)),
    height: Math.max(minimumSize.height, fitToWorkArea(savedWindow?.height ?? 940, primaryWorkArea?.height ?? 0)),
    ...(savedWindow && 'x' in savedWindow ? { x: savedWindow.x, y: savedWindow.y } : {}),
    minWidth: minimumSize.width,
    minHeight: minimumSize.height,
    show: false,
    backgroundColor: windowBackgroundForTheme(themeHint),
    title: 'FaNotes',
    ...linuxWindowFrameOptions(),
    ...(process.platform === 'win32' ? {} : {
      icon: app.isPackaged
        ? path.resolve(process.resourcesPath, '..', 'fanotes.png')
        : path.join(__dirname, '..', 'build', 'icon.png'),
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      // Dictionary/component initialization is deferred until the renderer's
      // first interactive frame. The session is enabled shortly afterwards.
      spellcheck: false,
      backgroundThrottling: true,
      devTools: Boolean(trustedDevUrl()),
      v8CacheOptions: 'bypassHeatCheck',
    },
  })
  auditTitles.follow(mainWindow, { page: true })
  accessibilityGuard?.afterFirstWindow()
  if (tilingSession) applyTilingPageLayout(mainWindow)
  markStartPhase('window')
  mainWindow.webContents.once('dom-ready', () => markStartPhase('dom'))
  mainWindow.once('ready-to-show', () => { markStartPhase('paint'); confirmWaylandStart() })
  // ready-to-show waits for a mapped window; a page that loaded fine is just as good a sign (hidden workspace, locked session).
  mainWindow.webContents.once('did-finish-load', () => confirmWaylandStart('page loaded'))
  mainWindow.webContents.once('did-finish-load', noteStartAfterUpdate)
  mainWindow.setMenuBarVisibility(false)
  forwardLockedSheetZoom(mainWindow.webContents)
  trackWindowState(mainWindow, savedWindow)
  // A reloading renderer has no listener until it asks again: links arriving meanwhile wait.
  mainWindow.webContents.on('did-start-loading', () => {
    noteOpenListening = false
    shareOpenListening = false
  })
  // Only the page itself: a frame that loads inside it keeps the preview listener.
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) giveUpFanotePreviews()
  })
  // The new page is there, the last saves of the old one have arrived: it reads every note again.
  mainWindow.webContents.on('did-navigate', fanoteWindowStartsAnew)
  mainWindow.webContents.on('did-finish-load', () => {
    const factor = shellState.sanitizeZoomFactor(shellStateCache.uiZoom)
    if (factor !== 1 && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.setZoomFactor(factor)
  })
  const revealWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isVisible()) return
    mainWindow.show()
  }
  mainWindow.once('ready-to-show', revealWindow)
  // ready-to-show waits for the first visually non-empty frame. The boot surface (a themed card with a
  // few words) does not count as non-empty, so a hidden window only got its first frame about a second
  // later, when the React shell had enough text. A hidden page also never runs requestAnimationFrame, so
  // the renderer's own startup steps (editor warm-up, the ready signal) waited with it. The boot
  // surface and the window background both follow the saved theme, so mapping the window as soon as
  // the document is parsed shows no white flash and lets the shell paint right after it renders.
  mainWindow.webContents.once('dom-ready', revealWindow)
  mainWindow.on('focus', () => { vaultWatcher?.nudge(); importWatcher?.nudge() })
  mainWindow.on('blur', () => rememberedState.now())
  // No periodic rescans while the window is hidden or minimized; showing it rescans at once.
  // A note in its own window counts as a visible window: it shows outside changes too.
  mainWindow.on('minimize', followVisibility)
  mainWindow.on('hide', followVisibility)
  mainWindow.on('restore', followVisibility)
  mainWindow.on('show', followVisibility)
  mainWindow.webContents.on('did-fail-load', revealWindow)

  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    const currentUrl = mainWindow?.webContents.getURL()
    if (navigationUrl !== currentUrl) event.preventDefault()
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalSafely(url).catch(() => {})
    return { action: 'deny' }
  })
  mainWindow.webContents.once('did-finish-load', () => {
    // Fallback for a renderer which cannot send its ready signal. Normal
    // startup reports readiness much earlier and makes this a no-op.
    const timer = setTimeout(schedulePostStartupWork, 5000)
    timer.unref?.()
  })
  let rendererCrashReloads = 0
  let lastRendererCrashAt = 0
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    testDiag('render-process-gone', JSON.stringify(details ?? {}))
    giveUpFanotePreviews()
    fanoteWindowStartsAnew()
    if (!details || details.reason === 'clean-exit') return
    diagnosticsService()?.recordProcessGone('render-process-gone', details)
    audit.processGone('window', details)
    console.error(`FaNotes: Renderer beendet (${details.reason}, exit=${details.exitCode ?? '?'}).`)
    if (!mainWindow || mainWindow.isDestroyed()) return
    const now = Date.now()
    if (now - lastRendererCrashAt > 60_000) rendererCrashReloads = 0
    lastRendererCrashAt = now
    rendererCrashReloads += 1
    if (rendererCrashReloads > 2) {
      dialog.showErrorBox(
        localizeText('FaNotes ist abgestürzt', currentUiLanguage()),
        localizeText('Das Notizfenster konnte nach mehreren Abstürzen nicht sicher neu geladen werden. Bitte starte FaNotes neu.', currentUiLanguage()),
      )
      return
    }
    try {
      mainWindow.webContents.reload()
    } catch (error) {
      console.error('FaNotes: Renderer konnte nicht neu geladen werden:', error)
    }
  })
  mainWindow.webContents.on('unresponsive', () => {
    console.warn('FaNotes: Renderer antwortet nicht.')
    audit.window('unresponsive', 'warn')
  })
  mainWindow.webContents.on('responsive', () => {
    console.info('FaNotes: Renderer antwortet wieder.')
    audit.window('responsive')
  })
  mainWindow.on('close', (event) => {
    if (allowWindowClose || !mainWindow || mainWindow.webContents.isDestroyed()) return
    event.preventDefault()
    rememberedState.now()
    void requestMainWindowClose()
  })
  // Logging off or shutting down saves the way closing the window does: the renderer flushes pending notes and
  // settings, then confirms (QA D-31). Windows reports the session end per window; Linux asks through logind.
  const closeForSessionEnd = () => {
    diagnosticsServiceInstance?.noteSessionEnd()
    endSession()
  }
  mainWindow.on('query-session-end', closeForSessionEnd)
  mainWindow.on('session-end', closeForSessionEnd)
  if (!fanoteSuspendHandlerInstalled) {
    fanoteSuspendHandlerInstalled = true
    // A laptop that sleeps (and maybe never wakes) keeps no unpacked .fanote edits.
    powerMonitor.on('suspend', () => { void packFanoteSessions('suspend') })
    // Sleep is no freeze: the lag numbers leave it out.
    powerMonitor.on('suspend', () => diagnosticsServiceInstance?.suspend())
    powerMonitor.on('resume', () => diagnosticsServiceInstance?.resume())
    for (const event of ['suspend', 'resume']) powerMonitor.on(event, () => audit.power(event))
    powerMonitor.on('resume', () => auditAccess.check())
  }
  if (!sessionShutdownHandlerInstalled && process.platform === 'linux') {
    sessionShutdownHandlerInstalled = true
    powerMonitor.on('shutdown', () => diagnosticsServiceInstance?.noteSessionEnd())
    powerMonitor.on('shutdown', (event) => {
      if (!mainWindow || mainWindow.isDestroyed() || allowWindowClose) return
      // Delays the shutdown (logind inhibitor) until the flush is done and the window has closed.
      event.preventDefault()
      closeForSessionEnd()
    })
  }
  // Keeps the toolbar-only fullscreen layout in step when the OS leaves fullscreen (F11, Alt+Enter).
  for (const [eventName, state] of [['enter-full-screen', true], ['leave-full-screen', false]]) {
    mainWindow.on(eventName, () => {
      if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send(IPC.fullscreenChanged, state)
    })
  }
  mainWindow.on('closed', () => {
    // From here on no window shows the access for an agent (macOS keeps the app without one).
    if (allowWindowClose) { closedByOwner = true; auditAccess.quit() }
    invalidateCloseWarningState()
    closeSubjectBookPopoutWindow({ saved: true })
    notePopoutsInstance?.closeAll()
    ocrIndexHost?.close()
    giveUpFanotePreviews()
    mainWindow = null
    if (quitRequested) app.quit()
  })

  const devUrl = trustedDevUrl()
  const pageUrl = devUrl || pathToFileURL(rendererFilePath()).href
  // The renderer can die during the first load (an OOM killer on a low-memory laptop): loadURL then rejects
  // although the window is fine. Load again instead of failing the whole start (QA D-11).
  for (let attempt = 1; ; attempt += 1) {
    try {
      await mainWindow.loadURL(pageUrl)
      return
    } catch (error) {
      if (!mainWindow || mainWindow.isDestroyed() || attempt >= 3) throw error
      console.warn(`FaNotes: Fenster konnte nicht geladen werden (${error?.code ?? error?.message ?? error}), neuer Versuch ${attempt + 1}.`)
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt))
      if (!mainWindow || mainWindow.isDestroyed()) throw error
    }
  }
}

/** The vault watcher runs while the main window or a note's own window can be seen. */
function followVisibility() {
  const seen = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized())
  const active = seen || Boolean(notePopoutsInstance?.anyVisible())
  vaultWatcher?.setActive(active)
  importWatcher?.setActive(active)
}

// Notes and PDFs in windows of their own (note-popouts.cjs). They never write: the main window owns every note.
let notePopoutsInstance = null
function notePopouts() {
  notePopoutsInstance ??= createNotePopouts({
    BrowserWindow,
    screen: require('electron').screen,
    stateFile: path.join(app.getPath('userData'), 'note-windows.json'),
    preload: path.join(__dirname, 'preload.cjs'),
    devTools: () => Boolean(trustedDevUrl()),
    pageUrl: () => trustedDevUrl() || pathToFileURL(rendererFilePath()).href,
    mainWindow: () => mainWindow,
    vaultPath: () => currentVaultPath,
    busyClosing: () => allowWindowClose || sessionEnding || writeCapture.armed(),
    frameOptions: linuxWindowFrameOptions,
    background: () => windowBackgroundForTheme(shellTheme),
    zoomFactor: () => shellState.sanitizeZoomFactor(shellStateCache.uiZoom),
    canPlaceWindows: !(process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform') === 'wayland'),
    setTitle: auditTitles.set,
    prepare: (win) => {
      auditTitles.follow(win)
      if (tilingSession) applyTilingPageLayout(win)
      forwardLockedSheetZoom(win.webContents)
      win.webContents.on('will-attach-webview', (event) => event.preventDefault())
      win.webContents.on('will-navigate', (event, navigationUrl) => { if (navigationUrl !== win.webContents.getURL()) event.preventDefault() })
      win.webContents.setWindowOpenHandler(({ url }) => {
        void openExternalSafely(url).catch(() => {})
        return { action: 'deny' }
      })
    },
    writeFile: writeFileAtomicSync,
    visibilityChanged: followVisibility,
  })
  return notePopoutsInstance
}

let pendingShareOpenId = ''
// Notes that wait for the renderer, in the order they were asked for (several .fanote files can arrive at once).
let pendingNoteOpenPaths = []
// The vault the pending notes were checked against: a link never opens a note of another vault.
let pendingNoteOpenVault = ''
let noteOpenListening = false
const MAX_PENDING_NOTE_OPENS = 32

const queueNoteOpen = (notePath, vault) => {
  if (!notePath || !vault) return
  if (pendingNoteOpenVault !== vault) pendingNoteOpenPaths = []
  pendingNoteOpenVault = vault
  if (!pendingNoteOpenPaths.includes(notePath) && pendingNoteOpenPaths.length < MAX_PENDING_NOTE_OPENS) pendingNoteOpenPaths.push(notePath)
}

/** Markdown files outside the vault that wait for the window (virtual paths, see external-md.cjs). They need no vault check. */
let pendingExternalOpenPaths = []
const queueExternalOpen = (virtualPath) => {
  if (virtualPath && !pendingExternalOpenPaths.includes(virtualPath) && pendingExternalOpenPaths.length < MAX_PENDING_NOTE_OPENS) pendingExternalOpenPaths.push(virtualPath)
}

/** The pending note paths in order, or [] when there are none or the open vault changed since they were checked. */
const takePendingNoteOpenPaths = () => {
  const paths = pendingNoteOpenPaths
  const vault = pendingNoteOpenVault
  const outside = pendingExternalOpenPaths
  pendingNoteOpenPaths = []
  pendingNoteOpenVault = ''
  pendingExternalOpenPaths = []
  return [...(paths.length && vault && vault === currentVaultPath ? paths : []), ...outside]
}

const deliverNoteOpen = () => {
  if (!noteOpenListening || (!pendingNoteOpenPaths.length && !pendingExternalOpenPaths.length) || !mainWindow || mainWindow.isDestroyed()) return
  const paths = takePendingNoteOpenPaths()
  if (paths.length) mainWindow.webContents.send(IPC.noteOpen, paths)
}

/** fanotes://open/<vault>/<note> or a .fnsearch sidecar: only a note inside the open vault is ever opened. */
async function queueNoteLinkFromArgv(argv) {
  try {
    const link = await require('./os-search-main.cjs').noteLinkFromArgv(argv)
    if (!link) return
    // The profile migration must be done before the config (and so the open vault) is read.
    await startupPreparationPromise
    await readConfig()
    const vault = currentVaultPath
    const resolved = await osSearch().resolveLink(link, vault)
    if (resolved.path) {
      queueNoteOpen(resolved.path, vault)
      deliverNoteOpen()
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      const language = currentUiLanguage()
      const text = resolved.error === 'other-vault'
        ? ['Diese Notiz liegt in einem anderen Vault.', 'Öffne zuerst den Vault, zu dem die Notiz gehört, und suche dann erneut.']
        : resolved.error === 'no-vault'
          ? ['Es ist kein Vault geöffnet.', 'Öffne zuerst den Vault, zu dem die Notiz gehört, und öffne den Link dann erneut.']
          : ['Notiz nicht gefunden.', 'Die Notiz wurde verschoben, umbenannt oder gelöscht. Suche sie über den Titel.']
      void dialog.showMessageBox(mainWindow, { type: 'info', message: localizeText(text[0], language), detail: localizeText(text[1], language) })
    }
  } catch (error) {
    console.warn('FaNotes-Notizlink:', error?.message ?? error)
  }
}

let fanoteOpenModule = null
const fanoteOpen = () => {
  if (!fanoteOpenModule) {
    fanoteOpenModule = require('./fanote-open.cjs')
    // An open note is packed before its contents are extracted, so the folder shows every edit.
    fanoteOpenModule.setFlushArchive(fanoteFlushArchive)
  }
  return fanoteOpenModule
}

/** The German message for a file that cannot be opened as a note, from the format core's error. */
function fanoteProblemText(error) {
  if (error?.code === 'ENOENT') return ['Die Datei wurde nicht gefunden.', 'Sie wurde verschoben oder gelöscht.']
  return ['Die Datei lässt sich nicht öffnen.', 'Sie ist keine gültige FaNotes-Notiz oder ist beschädigt.']
}

function showFanoteMessage(type, text) {
  const language = currentUiLanguage()
  const options = { type, message: localizeText(text[0], language), detail: text[1] ? localizeText(text[1], language) : undefined }
  if (text.name) options.detail = `${text.name}\n\n${options.detail ?? ''}`.trim()
  return mainWindow && !mainWindow.isDestroyed() ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options)
}

/** Extracts a read-only copy of one archive and opens it in the file manager. */
async function showFanoteContentsOf(archivePath) {
  const { directory } = await fanoteOpen().prepareContents(archivePath)
  const failure = await shell.openPath(directory)
  if (failure) throw new Error(localizeText('Der Ordner mit dem Inhalt ließ sich nicht öffnen.', currentUiLanguage()))
}

/**
 * A .fanote file from the OS (double-click, "Open with", --show-contents). Validated before anything is shown; inside the
 * vault it opens as its logical note, outside it is offered for import or viewing.
 * Resolves to `{ ok: true }` when the note was opened, taken into the vault or shown, otherwise to `{ ok: false, reason }`
 * (a German UI sentence; the problem was already told in a message box, the import summary lists it as failed).
 */
async function handleFanoteLaunch(file, { showContents }) {
  const name = path.basename(file)
  const tell = (type, text) => showFanoteMessage(type, Object.assign([...text], { name }))
  if (showContents) {
    try {
      await showFanoteContentsOf(file)
      return { ok: true }
    } catch (error) {
      const text = error?.code ? fanoteProblemText(error) : ['Der Inhalt ließ sich nicht anzeigen.', String(error?.message ?? '')]
      await tell('error', text)
      return { ok: false, reason: text[0] }
    }
  }
  let loaded
  try {
    loaded = await require('./fanote-store.cjs').readFanoteFile(file)
  } catch (error) {
    const text = fanoteProblemText(error)
    await tell('error', text)
    return { ok: false, reason: text[0] }
  }
  if (loaded.archive.readOnly) {
    await tell('info', ['Diese Notiz braucht eine neuere FaNotes-Version.', 'Aktualisiere FaNotes, um sie zu öffnen. Ihren Inhalt kannst du über „Inhalt anzeigen“ ansehen.'])
    return { ok: false, reason: 'Diese Notiz braucht eine neuere FaNotes-Version.' }
  }
  const vault = currentVaultPath
  const layout = require('./fanote-layout.cjs')
  if (vault) {
    const inside = await fanoteOpen().relativeInside(vault, file)
    const identity = inside ?? folderLocations.identityPath(vault, file, folderLocationMap(vault))
    if (identity && !identity.startsWith('.fanotes/')) {
      const logical = layout.logicalPathFor(identity, loaded.archive.kind, loaded.archive.manifest.legacyExtension)
      if (logical) {
        queueNoteOpen(logical, vault)
        deliverNoteOpen()
        return { ok: true }
      }
    }
  }
  const language = currentUiLanguage()
  const buttons = vault ? ['In Vault übernehmen', 'Inhalt anzeigen', 'Abbrechen'] : ['Inhalt anzeigen', 'Abbrechen']
  const answer = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
    type: 'question',
    message: localizeText('Diese Notiz liegt nicht in deinem Vault.', language),
    detail: `${name}\n\n${localizeText(vault ? 'Du kannst sie in deinen Vault übernehmen oder nur ihren Inhalt anzeigen.' : 'Es ist kein Vault geöffnet. Du kannst nur ihren Inhalt anzeigen.', language)}`,
    buttons: buttons.map((label) => localizeText(label, language)),
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  })
  const choice = buttons[answer.response]
  if (choice === 'Inhalt anzeigen') {
    try {
      await showFanoteContentsOf(file)
      return { ok: true }
    } catch (error) {
      await tell('error', ['Der Inhalt ließ sich nicht anzeigen.', String(error?.message ?? '')])
      return { ok: false, reason: 'Der Inhalt ließ sich nicht anzeigen.' }
    }
  } else if (choice === 'In Vault übernehmen') {
    try {
      // The validated bytes are copied, not the file again: what was checked is what lands in the vault.
      const { kind, manifest } = loaded.archive
      const stem = fanoteLayout.stemOf(name)
      const freeName = fanoteLayout.isListNameOfOther('', stem, kind, manifest.legacyExtension) ? `${stem}${fanoteLayout.kindSuffix(kind)}${fanoteLayout.FANOTE_EXTENSION}` : name
      const target = await fanoteOpen().importIntoDirectory(vault, freeName, loaded.bytes)
      treeScanCache.bump()
      vaultSearchIndex?.markDirty()
      vaultWatcher?.nudge()
      const identity = path.basename(target)
      const logical = layout.logicalPathFor(identity, loaded.archive.kind, loaded.archive.manifest.legacyExtension)
      if (logical && currentVaultPath === vault) {
        queueNoteOpen(logical, vault)
        deliverNoteOpen()
      }
      return { ok: true }
    } catch (error) {
      await tell('error', ['Die Notiz ließ sich nicht in den Vault übernehmen.', String(error?.message ?? '')])
      return { ok: false, reason: 'Die Notiz ließ sich nicht in den Vault übernehmen.' }
    }
  }
  return { ok: false, reason: 'Abgebrochen.' }
}

/** .fanote paths in the launch arguments (first start and second-instance): each plain open gets its own tab. */
async function queueFanoteFilesFromArgv(argv, workingDirectory) {
  try {
    const launch = fanoteOpen().parseLaunchArguments(argv, { cwd: workingDirectory || process.cwd() })
    if (!launch.open.length && !launch.showContents.length) return
    await startupPreparationPromise
    await readConfig()
    for (const file of launch.showContents) await handleFanoteLaunch(file, { showContents: true })
    // Every file opens in its own tab, in the order given; the last one ends up focused.
    for (const file of launch.open) await handleFanoteLaunch(file, { showContents: false })
  } catch (error) {
    console.warn('FaNotes-Notizdatei:', error?.message ?? error)
  }
}

/**
 * "Open with FaNotes" on a web page. Inside the vault it opens in the read-only HTML view; outside, FaNotes asks first
 * and then copies it into the vault root under a free name (never over another file). Nothing is opened from outside the vault.
 */
async function handleHtmlLaunch(file) {
  const name = path.basename(file)
  const tell = (type, text) => showFanoteMessage(type, Object.assign([...text], { name }))
  const vault = currentVaultPath
  if (!vault) {
    await tell('info', ['Es ist kein Vault geöffnet.', 'Öffne zuerst einen Vault, dann kann FaNotes die Seite anzeigen.'])
    return
  }
  const inside = await fanoteOpen().relativeInside(vault, file)
  const identity = inside ?? folderLocations.identityPath(vault, file, folderLocationMap(vault))
  if (identity && !identity.startsWith('.fanotes/')) {
    queueNoteOpen(identity, vault)
    deliverNoteOpen()
    return
  }
  // Checked before anything is asked: a missing file, a link, a FIFO or a device, or a page over the cap is refused.
  const checked = await htmlFile.inspectLaunchFile(file, MAX_HTML_FILE_BYTES)
  if (!checked.ok) {
    await tell('error', [
      'Die Seite ließ sich nicht in den Vault übernehmen.',
      checked.reason === 'too-large' ? 'Die HTML-Datei ist größer als 16 MB.' : checked.reason === 'missing' ? 'Die Datei wurde nicht gefunden.' : 'Die Datei ist keine reguläre Datei.',
    ])
    return
  }
  const language = currentUiLanguage()
  const buttons = ['In Vault übernehmen', 'Abbrechen']
  const answer = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
    type: 'question',
    message: localizeText('Diese Seite liegt nicht in deinem Vault.', language),
    detail: `${name}\n\n${localizeText('FaNotes legt eine Kopie im Vault an und zeigt sie an. Das Original bleibt unverändert.', language)}`,
    buttons: buttons.map((label) => localizeText(label, language)),
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  if (answer.response !== 0) return
  try {
    // Read without following a link or blocking on a FIFO; the check before the question is repeated on the open file.
    const bytes = await htmlFile.readLaunchFile(file, MAX_HTML_FILE_BYTES)
    const target = await fanoteOpen().importIntoDirectory(vault, name, bytes, path.extname(name).toLocaleLowerCase('en-US') === '.htm' ? '.htm' : '.html')
    treeScanCache.bump()
    vaultSearchIndex?.markDirty()
    vaultWatcher?.nudge()
    if (currentVaultPath === vault) {
      queueNoteOpen(path.basename(target), vault)
      deliverNoteOpen()
    }
  } catch (error) {
    await tell('error', ['Die Seite ließ sich nicht in den Vault übernehmen.', String(error?.message ?? '')])
  }
}

async function queueHtmlFilesFromArgv(argv, workingDirectory) {
  try {
    const files = fanoteOpen().parseHtmlLaunchArguments(argv, { cwd: workingDirectory || process.cwd() })
    if (!files.length) return
    await startupPreparationPromise
    await readConfig()
    for (const file of files) await handleHtmlLaunch(file)
  } catch (error) {
    console.warn('FaNotes-HTML-Datei:', error?.message ?? error)
  }
}

// ---- Markdown files (.md/.markdown) from the file manager, the terminal or a drop ----
// A file in the vault or in a linked folder opens as that note. Any other file is edited in place (external-md.cjs):
// it is not copied into the vault, not synced and not indexed. The registry remembers which files were opened, so that
// the renderer can address them by a virtual path and a recovery after a crash can find them again.

let externalMarkdownRegistry = null
let externalMarkdownPersistTimer = null
const externalMarkdownStore = () => path.join(app.getPath('userData'), 'external-files.json')
function externalMarkdown() {
  if (!externalMarkdownRegistry) {
    let initial = []
    try {
      const parsed = JSON.parse(fs.readFileSync(externalMarkdownStore(), 'utf8'))
      if (Array.isArray(parsed?.files)) initial = parsed.files
    } catch { /* first start or unreadable: nothing remembered */ }
    externalMarkdownRegistry = require('./external-md.cjs').createRegistry({
      initial,
      backupDir: path.join(app.getPath('userData'), 'external-recovery'),
      persist: (files) => {
        clearTimeout(externalMarkdownPersistTimer)
        externalMarkdownPersistTimer = setTimeout(() => {
          void writeFileAtomic(externalMarkdownStore(), `${JSON.stringify({ files })}\n`, 0o600).catch(() => {})
        }, 500)
        externalMarkdownPersistTimer.unref?.()
      },
    })
  }
  return externalMarkdownRegistry
}

/** What markdown-default.cjs needs to know about this installation. */
const markdownDefaultContext = () => ({
  platform: process.platform,
  portable: process.platform === 'win32' && Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
  systemInstall: process.platform === 'linux' && /^\/(usr|opt\/fanotes)\//u.test(process.execPath),
  home: os.homedir(),
  dataHome: process.env.XDG_DATA_HOME,
})

const externalWriteQueues = new Map()
/** Reads an outside Markdown file; the error is the person's message. */
async function externalMarkdownRead(entry) {
  try {
    return await externalMarkdown().read(entry)
  } catch (error) {
    throw new Error(require('./external-md.cjs').describeFsError(error).message)
  }
}

/** Writes in order per file, so that two saves in a row never race each other. */
function externalMarkdownWrite(entry, content, options) {
  const previous = externalWriteQueues.get(entry.id) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(async () => {
    try {
      const result = await externalMarkdown().write(entry, content, options)
      return { modifiedAt: result.modifiedAt }
    } catch (error) {
      throw new Error(require('./external-md.cjs').describeFsError(error, { writing: true }).message)
    }
  })
  externalWriteQueues.set(entry.id, run)
  void run.finally(() => { if (externalWriteQueues.get(entry.id) === run) externalWriteQueues.delete(entry.id) }).catch(() => {})
  return run
}

/**
 * Where a Markdown file opens: `{ vault }` is the note path of a file inside the vault or a linked folder, `{ external }`
 * the virtual path of any other file.
 */
async function markdownOpenTarget(file) {
  const vault = currentVaultPath
  if (vault) {
    const inside = await fanoteOpen().relativeInside(vault, file)
    const identity = inside ?? folderLocations.identityPath(vault, file, folderLocationMap(vault))
    if (identity && !identity.startsWith('.fanotes/')) return { vault: identity }
  }
  const real = await fsp.realpath(file).catch(() => file)
  const registry = externalMarkdown()
  return { external: registry.virtualPath(registry.add(file, real)) }
}

/** One Markdown file of a launch: queued for the window; a problem with the file is shown by the tab that tries to read it. */
async function handleMarkdownLaunch(file) {
  const target = await markdownOpenTarget(file)
  if (target.vault) queueNoteOpen(target.vault, currentVaultPath)
  else queueExternalOpen(target.external)
  deliverNoteOpen()
}

async function queueMarkdownFilesFromArgv(argv, workingDirectory) {
  try {
    const files = require('./external-md.cjs').parseMarkdownLaunchArguments(argv, { cwd: workingDirectory || process.cwd() })
    if (!files.length) return
    await startupPreparationPromise
    await readConfig()
    for (const file of files) await handleMarkdownLaunch(file)
  } catch (error) {
    console.warn('FaNotes-Markdown-Datei:', error?.message ?? error)
  }
}

// Only an argument that is exactly fanotes://share/<32 hex> counts (protocol-handler.cjs).
const shareOpenIdFromArgv = (argv) => shareIdFromArgv(argv)

/** Set once the renderer took the pending link (its listener exists); before that a link waits for it. */
let shareOpenListening = false

const deliverShareOpen = () => {
  if (!shareOpenListening || !pendingShareOpenId || !mainWindow || mainWindow.isDestroyed()) return
  const id = pendingShareOpenId
  pendingShareOpenId = ''
  mainWindow.webContents.send(IPC.shareOpen, id)
}

/** One FaNotes per profile. A start by an update helper has more patience: see takeOverAfterUpdate. */
function becomeTheInstance() {
  if (app.requestSingleInstanceLock()) return true
  try {
    return require('./update-lock.cjs').takeOverAfterUpdate(path.join(app.getPath('userData'), 'updates'), {
      version: app.getVersion(),
      request: () => app.requestSingleInstanceLock(),
    })
  } catch { return false }
}

if (!becomeTheInstance()) {
  app.quit()
} else {
  startWaylandTrial()
  // Begin the one-time local profile migration while Electron is bringing up
  // Chromium. Acquiring the singleton first keeps concurrent launches from
  // racing over the same profile.
  startupPreparationPromise = migrateLegacyUserData().catch((error) => {
    startupPreparationError = error
  })

  app.on('second-instance', (_event, argv, workingDirectory) => {
    const id = shareOpenIdFromArgv(argv)
    if (id) pendingShareOpenId = id
    void queueNoteLinkFromArgv(argv)
    void queueFanoteFilesFromArgv(argv, workingDirectory)
    void queueHtmlFilesFromArgv(argv, workingDirectory)
    void queueMarkdownFilesFromArgv(argv, workingDirectory)
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    deliverShareOpen()
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    void queueNoteLinkFromArgv([url])
    const id = shareOpenIdFromArgv([url])
    if (!id) return
    pendingShareOpenId = id
    deliverShareOpen()
  })

  app.whenReady().then(async () => {
    audit.started({ version: app.getVersion(), electron: process.versions.electron, platform: process.platform, arch: process.arch, packaged: app.isPackaged })
    markStartPhase('ready')
    // Linux ends a session with a signal: save and go, without a question nobody is there to answer. Registered only now,
    // because Chromium puts its own handlers (a plain app.quit, which would ask) in place while it starts.
    if (process.platform !== 'win32') for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, endSession)
    await coordinateWithBackgroundUpdater()
    void refreshLinuxMonitorScale()
    void trashUndo.purgeOld(trashUndoDir())
    scheduleSyncStateCompaction()
    // A CPU profile on request (FANOTES_INSPECT=1, --fanotes-profile, SIGUSR2): see cpu-profile.cjs.
    installProfileSwitch({ app, getWindow: () => mainWindow, log: (message, detail) => console.warn(`FaNotes: ${message}`, detail ? JSON.stringify(detail) : '') })
    // The default menu is hidden, but its accelerators still fire (zoom bypasses the persisted UI zoom; reload and
    // dev-tools lose unsaved typing). See shell-accelerators.cjs.
    try {
      const defaultMenu = Menu.getApplicationMenu()
      if (defaultMenu) disableUnsafeAccelerators(defaultMenu.items, { packaged: app.isPackaged })
    } catch (error) {
      console.warn('FaNotes: Kurzbefehle des Standardmenüs ließen sich nicht abschalten:', error?.message ?? error)
    }
    pendingShareOpenId = pendingShareOpenId || shareOpenIdFromArgv(process.argv)
    // Only the installed, packaged app owns the fanotes:// handler (QA-019).
    // Dev, portable and --user-data-dir/test runs must not re-point it.
    if (shouldRegisterProtocolClient()) {
      const appImageLinux = process.platform === 'linux' && Boolean(process.env.APPIMAGE)
      // An AppImage has no installed .desktop file: Electron's call would point xdg at a missing entry on every start.
      if (!appImageLinux) {
        try { app.setAsDefaultProtocolClient('fanotes') } catch { /* the installed package registers the protocol on release */ }
      }
      // The launcher icon follows the running version (the updater writes the launcher from the previous version).
      if (appImageLinux) {
        setTimeout(() => {
          void refreshLinuxLauncherIcon({ home: os.homedir(), dataHome: process.env.XDG_DATA_HOME, packagedIconPath: path.resolve(process.resourcesPath, '..', 'fanotes.png') })
        }, 8_000).unref?.()
      }
      if (process.platform === 'win32') {
        setTimeout(() => {
          void refreshWindowsLauncherIcons({
            exePath: process.execPath,
            version: app.getVersion(),
            stateFile: path.join(app.getPath('userData'), 'launcher-icon-version.json'),
            desktopPath: app.getPath('desktop'),
            shell,
          })
        }, 8_000).unref?.()
      }
      // Register a hidden URL handler for the AppImage instead.
      if (appImageLinux) {
        setTimeout(() => {
          void registerLinuxUrlHandler({ appImagePath: process.env.APPIMAGE, home: os.homedir(), dataHome: process.env.XDG_DATA_HOME })
        }, 5_000).unref?.()
      }
      // .fanote notes (docs/FANOTE_FORMAT.md 12): the Arch package installs the MIME file and the .desktop entry; the AppImage
      // and the tar.gz write them for this user (the tar.gz gets the same hidden handler entry, pointing at its executable).
      const systemInstall = process.platform === 'linux' && /^\/(usr|opt\/fanotes)\//u.test(process.execPath)
      if (process.platform === 'linux' && !systemInstall) {
        // An existing managed launcher (written before this version) learns text/markdown at the next start.
        setTimeout(() => {
          void require('./markdown-default.cjs').ensureManagedLauncherMarkdown({ home: os.homedir(), dataHome: process.env.XDG_DATA_HOME })
        }, 9_000).unref?.()
        setTimeout(() => {
          void fanoteOpen().registerLinuxMimeType({ home: os.homedir(), dataHome: process.env.XDG_DATA_HOME })
          if (!appImageLinux) void registerLinuxUrlHandler({ appImagePath: process.execPath, home: os.homedir(), dataHome: process.env.XDG_DATA_HOME })
        }, 6_000).unref?.()
      }
    }
    installModelProtocol()
    installSecurityPolicy()
    registerIpcHandlers()
    await accessibilityGuard?.beforeFirstWindow()
    await createWindow()
    // The local MCP host (and its modules) only matter when the HTTP transport is switched on.
    void readConfig().then(() => {
      void applyOsSearch()
      void queueNoteLinkFromArgv(process.argv)
      void queueFanoteFilesFromArgv(process.argv, process.cwd())
      void queueHtmlFilesFromArgv(process.argv, process.cwd())
      void queueMarkdownFilesFromArgv(process.argv, process.cwd())
      if (currentSettings.mcpEnabled === true && process.env.APPIMAGE) localMcpHost().refreshRuntime()
      if (currentSettings.mcpEnabled === true && currentSettings.mcpHttpEnabled === true) return localMcpHost().apply(currentSettings)
    }).catch(() => {})

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow()
    })
  }).catch((error) => {
    console.error('FaNotes konnte nicht gestartet werden:', error)
    dialog.showErrorBox(
      localizeText('FaNotes konnte nicht gestartet werden', currentUiLanguage()),
      localizeText(error?.message ?? String(error), currentUiLanguage()),
    )
    app.quit()
  })
}

app.on('browser-window-created', (_event, win) => {
  if (!process.env.FANOTES_TEST_DIAG) return
  const id = win.id
  testDiag('window created', id)
  win.on('closed', () => testDiag('window closed', id))
})
app.on('window-all-closed', () => {
  testDiag('window-all-closed')
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  try { updateLocks?.clearAppRunning() } catch { /* the marker is ignored once this pid is gone */ }
})

// What the window remembers is on disk soon, not only after a clean quit (remembered-state.cjs).
const rememberedState = createRememberedState({ flush: () => session.defaultSession.flushStorageData() })

let treeCacheFlushed = false
app.on('before-quit', (event) => {
  // Ctrl+Q, a tray or menu quit: the window saves first and may stay open (the user cancels). Nothing below may stop
  // before that is decided; the quit goes on once the window is gone.
  if (mainWindow && !mainWindow.isDestroyed() && !allowWindowClose && !mainWindow.webContents.isDestroyed()) {
    event.preventDefault()
    quitRequested = true
    mainWindow.close()
    return
  }
  // Quits that did not go through the window's close flow (tray, updater, OS) still pack open .fanote notes.
  if (!fanoteQuitPacked && fanoteVaultInstance?.hasSessions()) {
    fanoteQuitPacked = true
    event.preventDefault()
    void packFanoteSessions('quit', sessionEnding ? SESSION_END_PACK_MS : undefined).finally(() => app.quit())
    return
  }
  // The tree cache that seeds the next start is written at most once a minute: what waits is written now, or the next
  // start would list notes trashed or created shortly before.
  if (!treeCacheFlushed) {
    treeCacheFlushed = true
    event.preventDefault()
    void Promise.race([Promise.all([treeCacheWriter.flushAll(), noteTagsWriter.flushAll()]), new Promise((resolve) => setTimeout(resolve, 3000))]).finally(() => app.quit())
    return
  }
  importWatcher?.stop()
  fanoteVaultInstance?.stop()
  appQuitting = true
  try { localPageStatsStore?.flushAllSync() } catch { /* best effort */ }
  try { diagnosticsServiceInstance?.flush() } catch { /* best effort */ }
  if (closedByOwner) auditAccess.quit()
  auditAccess.close()
  audit.quit()
  void localMcpHostInstance?.stop()
  stopNativeOcr(new Error('FaNotes wird beendet.'))
  inkOcr?.stop()
  ocrIndexHost?.close()
  updateManager?.stop()
})
