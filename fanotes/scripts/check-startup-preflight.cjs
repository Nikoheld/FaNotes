'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  ALLOWED_MEMORY_BUDGETS_MB,
  cleanupStaleSingletonLocks,
  configureDesktopGpu,
  configureLeanChromiumStartup,
  applyLinuxOzoneLaunchEnvironment,
  configureLinuxGraphics,
  configureLinuxInputPlatform,
  hyprlandFocusedMonitorScale,
  readCachedHyprlandScale,
  refreshHyprlandMonitorScale,
  linuxOzoneAppRunExecLine,
  linuxOzoneDesktopExec,
  linuxOzoneLaunchPlan,
  linuxWindowFrameOptions,
  normalizeDeviceScale,
  readStartupResourceLimits,
  resolveLinuxDeviceScale,
  VULKAN_FEATURES,
} = require('../electron/startup-preflight.cjs')

if (process.platform !== 'linux') {
  console.log('Startup-Preflight ist nur für die Linux-Auslieferung relevant.')
  process.exit(0)
}

const temporaryProfiles = []

function linkExists(target) {
  try {
    fs.lstatSync(target)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function makeProfile(owner) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-lock-test-'))
  temporaryProfiles.push(directory)
  fs.symlinkSync(owner, path.join(directory, 'SingletonLock'))
  fs.symlinkSync('cookie', path.join(directory, 'SingletonCookie'))
  fs.symlinkSync(path.join(directory, 'missing', 'SingletonSocket'), path.join(directory, 'SingletonSocket'))
  return directory
}

function mockCommandLine(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    appendSwitch(name, value = '') { values.set(name, value) },
    removeSwitch(name) { values.delete(name) },
    getSwitchValue(name) { return values.get(name) ?? '' },
    hasSwitch(name) { return values.has(name) },
  }
}

const asyncChecks = []
try {
  const dead = makeProfile(`${os.hostname()}-2147483646`)
  assert.deepEqual(
    cleanupStaleSingletonLocks(dead).removed.sort(),
    ['SingletonCookie', 'SingletonLock', 'SingletonSocket'],
  )
  assert.equal(linkExists(path.join(dead, 'SingletonLock')), false)

  const live = makeProfile(`${os.hostname()}-${process.pid}`)
  assert.equal(cleanupStaleSingletonLocks(live).reason, 'owner-active-or-uncertain')
  assert.equal(linkExists(path.join(live, 'SingletonLock')), true)

  const foreignFresh = makeProfile(`anderer-host-${process.pid}`)
  assert.equal(cleanupStaleSingletonLocks(foreignFresh).reason, 'owner-active-or-uncertain')
  assert.equal(linkExists(path.join(foreignFresh, 'SingletonLock')), true)

  const foreignOld = makeProfile(`alter-host-${process.pid}`)
  const oldTime = new Date(Date.now() - 10 * 60 * 1000)
  fs.lutimesSync(path.join(foreignOld, 'SingletonLock'), oldTime, oldTime)
  assert.equal(cleanupStaleSingletonLocks(foreignOld).reason, 'owner-active-or-uncertain')
  assert.equal(linkExists(path.join(foreignOld, 'SingletonLock')), true)

  const regular = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-lock-test-'))
  temporaryProfiles.push(regular)
  fs.writeFileSync(path.join(regular, 'SingletonLock'), 'do-not-delete')
  assert.equal(cleanupStaleSingletonLocks(regular).reason, 'no-symlink-lock')
  assert.equal(fs.readFileSync(path.join(regular, 'SingletonLock'), 'utf8'), 'do-not-delete')

  const wayland = mockCommandLine({ 'disable-features': 'ExistingFeature' })
  assert.equal(
    configureLinuxGraphics({ commandLine: wayland }, { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1' }).mode,
    'wayland-vulkan-disabled',
  )
  assert.equal(wayland.getSwitchValue('use-angle'), '')
  assert.ok(wayland.getSwitchValue('disable-features').split(',').includes('ExistingFeature'))
  for (const feature of VULKAN_FEATURES) {
    assert.ok(wayland.getSwitchValue('disable-features').split(',').includes(feature))
  }

  const manualVulkan = mockCommandLine({ 'use-angle': 'vulkan', 'enable-features': 'Vulkan,ExistingFeature' })
  assert.equal(
    configureLinuxGraphics({ commandLine: manualVulkan }, { XDG_SESSION_TYPE: 'wayland' }).mode,
    'wayland-vulkan-overridden',
  )
  assert.equal(manualVulkan.getSwitchValue('use-angle'), 'gl')
  assert.equal(manualVulkan.getSwitchValue('enable-features'), 'ExistingFeature')
  for (const feature of VULKAN_FEATURES) {
    assert.ok(manualVulkan.getSwitchValue('disable-features').split(',').includes(feature))
  }

  const environmentOverride = mockCommandLine()
  assert.equal(
    configureLinuxGraphics({ commandLine: environmentOverride }, { XDG_SESSION_TYPE: 'wayland', FANOTES_ENABLE_VULKAN: '1' }).mode,
    'wayland-vulkan-explicit',
  )

  const x11 = mockCommandLine({ 'ozone-platform': 'x11' })
  assert.equal(
    configureLinuxGraphics({ commandLine: x11 }, { XDG_SESSION_TYPE: 'wayland' }).mode,
    'platform-default',
  )
  assert.equal(x11.getSwitchValue('use-angle'), '')

  const ozone = mockCommandLine({ 'ozone-platform-hint': 'wayland', 'disable-features': 'ExistingFeature' })
  const ozoneResult = configureLinuxInputPlatform({ commandLine: ozone }, { HOME: '' })
  assert.equal(ozoneResult.ozone, 'x11')
  assert.equal(ozone.getSwitchValue('ozone-platform'), 'x11')
  assert.equal(ozone.getSwitchValue('ozone-platform-hint'), 'x11', 'a leftover Wayland hint must not keep Ozone on Wayland')
  assert.equal(ozone.hasSwitch('force-device-scale-factor'), false, 'must not blindly force scale 2')

  const hyprConfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-hypr-')), 'hyprland.conf')
  temporaryProfiles.push(path.dirname(hyprConfig))
  fs.writeFileSync(hyprConfig, 'xwayland {\n  force_zero_scaling = true\n}\n')
  const scaled = mockCommandLine()
  const scaledResult = configureLinuxInputPlatform(
    { commandLine: scaled },
    { FANOTES_HYPRLAND_CONFIG: hyprConfig, HOME: '' },
  )
  assert.equal(scaledResult.hyprlandZeroScaling, true)
  assert.equal(scaledResult.scaleFactor, 2, 'without a Hyprland session or GDK_SCALE the HiDPI fallback stays 2')
  assert.equal(scaledResult.scaleSource, 'fallback')
  assert.equal(scaled.getSwitchValue('force-device-scale-factor'), '2')

  // Real monitor scale: a 1.5 desktop must not get a 2× window.
  const monitorsJson = JSON.stringify([
    { id: 1, name: 'DP-2', scale: 1, focused: false },
    { id: 0, name: 'eDP-1', scale: 1.5, focused: true },
  ])
  assert.equal(hyprlandFocusedMonitorScale(monitorsJson), 1.5, 'the focused monitor wins')
  assert.equal(hyprlandFocusedMonitorScale(JSON.stringify([{ scale: 1.25 }, { scale: 2 }])), 1.25, 'no focus flag: first valid monitor')
  assert.equal(hyprlandFocusedMonitorScale(JSON.stringify([{ scale: 0 }, { scale: 1.666667 }])), 1.667, 'invalid scales skipped, value rounded to 1/1000')
  assert.equal(hyprlandFocusedMonitorScale('not json'), null)
  assert.equal(hyprlandFocusedMonitorScale(JSON.stringify({ scale: 2 })), null)
  assert.equal(hyprlandFocusedMonitorScale('[]'), null)
  assert.equal(normalizeDeviceScale('2'), 2)
  assert.equal(normalizeDeviceScale(0.25), null, 'below the sane range')
  assert.equal(normalizeDeviceScale(9), null, 'above the sane range')
  assert.equal(normalizeDeviceScale('abc'), null)

  const hyprSession = { FANOTES_HYPRLAND_CONFIG: hyprConfig, HOME: '', HYPRLAND_INSTANCE_SIGNATURE: 'sig' }
  let hyprctlCalls = 0
  const hyprctl = () => { hyprctlCalls += 1; return monitorsJson }
  const real = mockCommandLine()
  const realResult = configureLinuxInputPlatform({ commandLine: real }, hyprSession, hyprctl)
  assert.equal(realResult.scaleFactor, 1.5, 'force_zero_scaling: Chromium renders at the focused monitor scale')
  assert.equal(realResult.scaleSource, 'hyprctl')
  assert.equal(realResult.monitorScale, 1.5)
  assert.equal(real.getSwitchValue('force-device-scale-factor'), '1.5')
  assert.equal(hyprctlCalls, 1, 'hyprctl runs once at startup')

  const broken = mockCommandLine()
  const brokenResult = configureLinuxInputPlatform({ commandLine: broken }, hyprSession, () => { throw new Error('hyprctl missing') })
  assert.equal(brokenResult.scaleFactor, 2, 'hyprctl failure falls back to 2')
  assert.equal(brokenResult.scaleSource, 'fallback')
  assert.equal(brokenResult.monitorScale, null)
  assert.equal(broken.getSwitchValue('force-device-scale-factor'), '2')

  assert.deepEqual(
    resolveLinuxDeviceScale({ ...hyprSession, GDK_SCALE: '2', GDK_DPI_SCALE: '0.75' }, () => { throw new Error('no hyprctl') }),
    { scale: 1.5, source: 'GDK_SCALE' },
    'the Hyprland wiki recipe GDK_SCALE × GDK_DPI_SCALE is honoured without hyprctl',
  )
  assert.deepEqual(resolveLinuxDeviceScale({ GDK_SCALE: '2' }, () => monitorsJson), { scale: 2, source: 'GDK_SCALE' }, 'no Hyprland signature: hyprctl is not run')
  assert.deepEqual(resolveLinuxDeviceScale({ ...hyprSession, FANOTES_DEVICE_SCALE: '1.25' }, hyprctl), { scale: 1.25, source: 'FANOTES_DEVICE_SCALE' }, 'explicit override wins')
  assert.deepEqual(resolveLinuxDeviceScale({ ...hyprSession, FANOTES_DEVICE_SCALE: '40' }, hyprctl), { scale: 1.5, source: 'hyprctl' }, 'an absurd override is ignored')

  const userFlag = mockCommandLine({ 'force-device-scale-factor': '1.75' })
  const userFlagResult = configureLinuxInputPlatform({ commandLine: userFlag }, hyprSession, hyprctl)
  assert.equal(userFlag.getSwitchValue('force-device-scale-factor'), '1.75', 'a scale on the command line is kept')
  assert.equal(userFlagResult.scaleSource, 'command-line')
  assert.equal(userFlagResult.monitorScale, 1.5)


  // The cached scale: no hyprctl before `ready`; the async refresh updates it afterwards.
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-hypr-cache-'))
  temporaryProfiles.push(cacheDir)
  const cacheFile = path.join(cacheDir, 'hyprland-scale.json')
  const firstRun = mockCommandLine()
  hyprctlCalls = 0
  const firstResult = configureLinuxInputPlatform({ commandLine: firstRun }, hyprSession, hyprctl, { cacheFile })
  assert.equal(firstResult.scaleSource, 'hyprctl', 'first launch without a cache still asks hyprctl once')
  assert.equal(hyprctlCalls, 1)
  assert.equal(readCachedHyprlandScale(cacheFile), 1.5, 'the first launch stores the scale')
  const cachedRun = mockCommandLine()
  hyprctlCalls = 0
  const cachedResult = configureLinuxInputPlatform({ commandLine: cachedRun }, hyprSession, hyprctl, { cacheFile })
  assert.equal(hyprctlCalls, 0, 'with a cached scale hyprctl does not run before ready')
  assert.equal(cachedResult.scaleSource, 'cache')
  assert.equal(cachedRun.getSwitchValue('force-device-scale-factor'), '1.5', 'the Hyprland scale fix still applies from the cache')
  assert.equal(cachedResult.monitorScale, null, 'the monitor scale arrives after ready')
  const cachedCompositor = mockCommandLine()
  hyprctlCalls = 0
  configureLinuxInputPlatform(
    { commandLine: cachedCompositor },
    { FANOTES_HYPRLAND_CONFIG: path.join(os.tmpdir(), 'fanotes-no-such.conf'), HOME: '', HYPRLAND_INSTANCE_SIGNATURE: 'sig' },
    hyprctl,
    { cacheFile },
  )
  assert.equal(hyprctlCalls, 0, 'the blur hint query also waits for ready')
  fs.writeFileSync(cacheFile, '{"scale":99}')
  assert.equal(readCachedHyprlandScale(cacheFile), null, 'an absurd cached scale is ignored')
  fs.writeFileSync(cacheFile, '{"scale":1.5}')
  asyncChecks.push((async () => {
    const monitorsAfterMove = JSON.stringify([{ name: 'DP-2', scale: 1, focused: true }])
    const stale = await refreshHyprlandMonitorScale(cachedResult, hyprSession, async () => monitorsAfterMove)
    assert.deepEqual(stale, { monitorScale: 1, stale: true }, 'a moved monitor is reported stale')
    assert.equal(readCachedHyprlandScale(cacheFile), 1, 'and the cache is refreshed for the next launch')
    const same = await refreshHyprlandMonitorScale({ ...cachedResult, scaleFactor: 1 }, hyprSession, async () => monitorsAfterMove)
    assert.deepEqual(same, { monitorScale: 1, stale: false })
    const failed = await refreshHyprlandMonitorScale(cachedResult, hyprSession, async () => { throw new Error('hyprctl missing') })
    assert.deepEqual(failed, { monitorScale: null, stale: false }, 'a failing hyprctl keeps the cached scale')
    assert.deepEqual(await refreshHyprlandMonitorScale(cachedResult, {}, async () => monitorsAfterMove), { monitorScale: null, stale: false }, 'no Hyprland session: nothing to ask')
  })())

  const compositorScaled = mockCommandLine()
  const compositorResult = configureLinuxInputPlatform(
    { commandLine: compositorScaled },
    { FANOTES_HYPRLAND_CONFIG: path.join(os.tmpdir(), 'fanotes-no-such.conf'), HOME: '', HYPRLAND_INSTANCE_SIGNATURE: 'sig' },
    hyprctl,
  )
  assert.equal(compositorResult.hyprlandZeroScaling, false)
  assert.equal(compositorResult.scaleFactor, null, 'compositor-scaled XWayland must stay at Chromium scale 1')
  assert.equal(compositorScaled.hasSwitch('force-device-scale-factor'), false)
  assert.equal(compositorResult.monitorScale, 1.5, 'the monitor scale is still reported for the blur hint')

  const sourcedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-hypr-'))
  temporaryProfiles.push(sourcedDir)
  const sourcedMain = path.join(sourcedDir, 'hyprland.conf')
  const sourcedExtra = path.join(sourcedDir, 'looks.conf')
  fs.writeFileSync(sourcedMain, 'source = ./looks.conf\nmonitor = ,preferred,auto,2\n')
  fs.writeFileSync(sourcedExtra, 'xwayland {\n  force_zero_scaling = true\n}\n')
  const sourced = mockCommandLine()
  const sourcedResult = configureLinuxInputPlatform(
    { commandLine: sourced },
    { FANOTES_HYPRLAND_CONFIG: sourcedMain, HOME: '' },
  )
  assert.equal(sourcedResult.hyprlandZeroScaling, true, 'force_zero_scaling in a sourced Hyprland file must apply')
  assert.equal(sourced.getSwitchValue('force-device-scale-factor'), '2')

  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-hypr-home-'))
  temporaryProfiles.push(homeDir)
  const defaultHypr = path.join(homeDir, '.config', 'hypr')
  fs.mkdirSync(defaultHypr, { recursive: true })
  fs.writeFileSync(path.join(defaultHypr, 'hyprland.conf'), 'source = ~/.config/hypr/monitors.conf\n')
  fs.writeFileSync(path.join(defaultHypr, 'monitors.conf'), 'force_zero_scaling = true\n')
  const homeScaled = mockCommandLine()
  const homeResult = configureLinuxInputPlatform(
    { commandLine: homeScaled },
    { HOME: homeDir },
  )
  assert.equal(homeResult.hyprlandZeroScaling, true, 'the usual ~/.config/hypr source = include must apply')
  assert.equal(homeScaled.getSwitchValue('force-device-scale-factor'), '2')

  const commentedFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-hypr-')), 'hyprland.conf')
  temporaryProfiles.push(path.dirname(commentedFile))
  fs.writeFileSync(commentedFile, '# force_zero_scaling = true\nsource = ./missing.conf\n')
  const commented = mockCommandLine()
  const commentedResult = configureLinuxInputPlatform(
    { commandLine: commented },
    { FANOTES_HYPRLAND_CONFIG: commentedFile, HOME: '' },
  )
  assert.equal(commentedResult.hyprlandZeroScaling, false, 'a commented force_zero_scaling line must not force scale 2')
  assert.equal(commented.hasSwitch('force-device-scale-factor'), false)

  const plainHypr = mockCommandLine()
  const plainFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-hypr-')), 'hyprland.conf')
  temporaryProfiles.push(path.dirname(plainFile))
  fs.writeFileSync(plainFile, 'xwayland {\n  force_zero_scaling = false\n}\n')
  const plainResult = configureLinuxInputPlatform(
    { commandLine: plainHypr },
    { FANOTES_HYPRLAND_CONFIG: plainFile, HOME: '' },
  )
  assert.equal(plainResult.hyprlandZeroScaling, false)
  assert.equal(plainResult.scaleFactor, null)
  assert.equal(plainHypr.hasSwitch('force-device-scale-factor'), false)

  const missingHypr = mockCommandLine()
  const missingResult = configureLinuxInputPlatform(
    { commandLine: missingHypr },
    { HOME: path.join(os.tmpdir(), 'fanotes-no-hypr-home') },
  )
  assert.equal(missingResult.hyprlandZeroScaling, false)
  assert.equal(missingHypr.hasSwitch('force-device-scale-factor'), false)

  const chrome = linuxWindowFrameOptions()
  assert.equal(chrome.frame, true, 'Hyprland must own the real window frame')
  assert.equal(chrome.titleBarStyle, 'default', 'no custom in-app title bar')
  assert.notEqual(chrome.titleBarStyle, 'hidden')
  assert.equal(chrome.autoHideMenuBar, true)

  const ozonePlan = linuxOzoneLaunchPlan()
  assert.equal(ozonePlan.platform, 'x11')
  assert.equal(ozonePlan.env.ELECTRON_OZONE_PLATFORM_HINT, 'x11')
  assert.deepEqual(ozonePlan.argv, ['--ozone-platform=x11', '--ozone-platform-hint=x11'])
  const launchEnv = {}
  const launchArgv = ['fanotes']
  const injected = applyLinuxOzoneLaunchEnvironment(launchEnv, launchArgv)
  assert.equal(injected.ozone, 'x11')
  assert.equal(launchEnv.ELECTRON_OZONE_PLATFORM_HINT, 'x11')
  assert.deepEqual(launchArgv, ['fanotes', '--ozone-platform=x11', '--ozone-platform-hint=x11'])
  assert.equal(
    linuxOzoneAppRunExecLine('"${APPDIR}/fanotes"'),
    'export ELECTRON_OZONE_PLATFORM_HINT=x11\nexec "${APPDIR}/fanotes" --ozone-platform=x11 --ozone-platform-hint=x11 ${extra_args[@]+"${extra_args[@]}"} "$@"',
  )
  assert.equal(linuxOzoneDesktopExec(), 'fanotes --ozone-platform=x11 --ozone-platform-hint=x11')

  const leanChromium = mockCommandLine({ 'disable-features': 'ExistingFeature' })
  configureLeanChromiumStartup({ commandLine: leanChromium })
  assert.equal(leanChromium.hasSwitch('disable-background-networking'), true)
  assert.equal(leanChromium.hasSwitch('disable-component-update'), true)
  assert.ok(leanChromium.getSwitchValue('disable-features').includes('OptimizationHints'))
  const gpuChromium = mockCommandLine()
  assert.equal(configureDesktopGpu({ commandLine: gpuChromium }).gpuRasterization, true)
  assert.equal(gpuChromium.hasSwitch('enable-gpu-rasterization'), true)
  assert.ok(gpuChromium.getSwitchValue('enable-features').includes('CanvasOopRasterization'))
  const winGpu = mockCommandLine()
  assert.equal(configureDesktopGpu({ commandLine: winGpu }, {}, 'win32').ignoreGpuBlocklist, true)
  assert.equal(winGpu.hasSwitch('ignore-gpu-blocklist'), true)
  const winRespect = mockCommandLine()
  assert.equal(configureDesktopGpu({ commandLine: winRespect }, { FANOTES_RESPECT_GPU_BLOCKLIST: '1' }, 'win32').ignoreGpuBlocklist, false)
  assert.equal(winRespect.hasSwitch('ignore-gpu-blocklist'), false)
  assert.equal(configureDesktopGpu({ commandLine: mockCommandLine() }, {}, 'linux').ignoreGpuBlocklist, false)

  const resourceProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-resource-test-'))
  temporaryProfiles.push(resourceProfile)
  fs.writeFileSync(path.join(resourceProfile, 'config.json'), JSON.stringify({ settings: { memoryBudgetMb: 3072 } }))
  assert.deepEqual(readStartupResourceLimits(resourceProfile), { memoryBudgetMb: 3072 })
  assert.deepEqual(ALLOWED_MEMORY_BUDGETS_MB, [1536, 2048, 3072, 4096, 6144, 8192])
  const limitedChromium = mockCommandLine({ 'js-flags': '--expose-gc --max-old-space-size=9999' })
  assert.equal(configureLeanChromiumStartup({ commandLine: limitedChromium }, { memoryBudgetMb: 3072 }).memoryBudgetMb, 3072)
  assert.equal(limitedChromium.getSwitchValue('js-flags'), '--expose-gc --max-old-space-size=3072')
  fs.writeFileSync(path.join(resourceProfile, 'config.json'), JSON.stringify({ settings: { memoryBudgetMb: '3072' } }))
  assert.deepEqual(readStartupResourceLimits(resourceProfile), { memoryBudgetMb: 0 }, 'Ein typfremder RAM-Wert darf nicht als Startflag übernommen werden.')
  fs.writeFileSync(path.join(resourceProfile, 'config.json'), JSON.stringify({ settings: { memoryBudgetMb: 1024 } }))
  assert.deepEqual(readStartupResourceLimits(resourceProfile), { memoryBudgetMb: 0 }, 'Nicht angebotene oder manipulierte RAM-Werte müssen ignoriert werden.')

  const symlinkProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-resource-test-'))
  temporaryProfiles.push(symlinkProfile)
  fs.symlinkSync(path.join(resourceProfile, 'config.json'), path.join(symlinkProfile, 'config.json'))
  assert.deepEqual(readStartupResourceLimits(symlinkProfile), { memoryBudgetMb: 0 }, 'Die Startkonfiguration darf keinem Symlink folgen.')

  const root = path.resolve(__dirname, '..')
  const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
  const installArch = fs.readFileSync(path.join(root, 'packaging', 'INSTALL_ARCH.md'), 'utf8')
  const desktopSource = fs.readFileSync(path.join(root, 'packaging', 'fanotes.desktop'), 'utf8')
  const pkgbuildSource = fs.readFileSync(path.join(root, 'packaging', 'PKGBUILD'), 'utf8')
  const applyAt = mainSource.indexOf('applyLinuxOzoneLaunchEnvironment()')
  const electronAt = mainSource.indexOf("require('electron')")
  assert.ok(applyAt !== -1 && electronAt !== -1 && applyAt < electronAt, 'Ozone argv/env must be injected before require(electron)')
  assert.match(desktopSource, new RegExp(`^Exec=${linuxOzoneDesktopExec().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} %U$`, 'mu'))
  assert.match(desktopSource, /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;$/mu, 'the package registers fanotes:// share links and .fanote notes')
  assert.match(pkgbuildSource, /ELECTRON_OZONE_PLATFORM_HINT=x11/u)
  assert.match(pkgbuildSource, /--ozone-platform=x11 --ozone-platform-hint=x11/u)
  assert.match(installArch, /Ozone X11/u, 'Arch notes must describe Ozone X11 as the Linux seat-sharing path')
  assert.match(installArch, /source =/u, 'Arch notes must mention Hyprland source includes for force_zero_scaling')
  assert.doesNotMatch(installArch, /Electron erkennt eine Wayland-Sitzung/u)
  assert.doesNotMatch(installArch, /fanotes --ozone-platform=x11/u, 'X11 is the built-in default, not an optional fallback')
  assert.match(mainSource, /configureLinuxInputPlatform\(app\)/)
  assert.match(mainSource, /linuxWindowFrameOptions\(\)/, 'the shipped window chrome helper must create the Linux window')
  assert.doesNotMatch(mainSource, /titleBarStyle:\s*'hidden'|titleBarOverlay/u, 'Hyprland decorations need the compositor-owned frame')
  assert.doesNotMatch(mainSource, /evdev|uinput|virtual tablet/i)
  const preloadSource = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8')
  const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')
  const packageMetadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.deepEqual(packageMetadata.build.asarUnpack, ['dist/ocr/pylaia-iam.onnx', 'dist/ocr/fanotes-ink/ink.onnx'])
  const hardeningSource = fs.readFileSync(path.join(root, 'scripts', 'harden-appimage.cjs'), 'utf8')
  assert.match(hardeningSource, /linuxOzoneAppRunExecLine\(/u, 'AppRun must be generated from the shipped Ozone helper, not a copy')
  assert.deepEqual(packageMetadata.build?.appImage?.executableArgs, [...ozonePlan.argv])
  assert.doesNotMatch(mainSource.slice(0, 4000), /require\('\.\/updater\.cjs'\)/u, 'Der Updater darf den Main-Prozess nicht vor dem Fenster blockieren.')
  assert.doesNotMatch(mainSource.slice(0, 4000), /onnxruntime|native-ocr\.cjs/u, 'Die native OCR-Laufzeit darf nicht während des Starts geladen werden.')
  assert.match(mainSource, /function ensureUpdateManager\(\)[\s\S]*require\('\.\/updater\.cjs'\)/u)
  assert.match(mainSource, /show:\s*false/u, 'Das Fenster wird verborgen erzeugt und erst gezielt eingeblendet.')
  assert.match(mainSource, /ready-to-show/u, 'ready-to-show bleibt als Rückfall zum Einblenden.')
  assert.match(mainSource, /webContents\.once\('dom-ready', revealWindow\)/u, 'Das Fenster wird eingeblendet, sobald das Dokument geparst ist: Bootfläche und Fensterhintergrund folgen dem Theme, und ein verborgenes Fenster bekäme seinen ersten Frame erst rund eine Sekunde später.')
  assert.match(mainSource, /configureDesktopGpu\(app\)/u, 'GPU-Rasterisierung muss vor dem Fenster aktiv sein.')
  assert.match(mainSource, /render-process-gone/u, 'Ein abgestürztes Notizfenster muss sich selbst neu laden.')
  assert.match(mainSource, /unhandledRejection/u, 'Unbehandelte Main-Promises dürfen den Prozess nicht still beenden.')
  assert.match(mainSource, /const \{ createEnhancedMathService \} = require\('\.\/enhanced-math\.cjs'\)/u, 'Formel-OCR darf den Main-Prozess nicht vor der ersten Nutzung laden.')
  assert.match(mainSource, /const \{ createQwenVisionService \} = require\('\.\/qwen-vision\.cjs'\)/u, 'Qwen darf den Main-Prozess nicht vor der ersten Nutzung laden.')
  assert.doesNotMatch(mainSource.slice(0, 2500), /require\('\.\/enhanced-math\.cjs'\)/u, 'enhanced-math.cjs darf nicht oben in main.cjs stehen.')
  assert.match(mainSource, /spellcheck:\s*false/u, 'Die lokale FaNotes-Prüfung darf Chromiums native Wörterbuchprozesse beim Start nicht laden.')
  assert.doesNotMatch(mainSource, /setSpellCheckerLanguages|configureSpellChecker/u, 'Native Chromium-Wörterbücher würden CPU und I/O doppelt zur lokalen Prüfung verbrauchen.')
  assert.match(mainSource, /const updaterTimer = setTimeout\(\(\) => \{[\s\S]*?\}, 5_000\)/u, 'Der Auto-Updater muss weit außerhalb des interaktiven Startfensters bleiben.')
  assert.match(mainSource, /secretSettings\(\)\.fromDisk/u, 'Geschützte AI-Schlüssel dürfen den Linux-Keyring nicht während des normalen Starts wecken.')
  assert.match(mainSource, /handle\(IPC\.loadSecureSettings/u, 'Geschützte AI-Schlüssel werden erst beim Öffnen des AI-Menüs geladen.')
  assert.match(fs.readFileSync(path.join(root, 'electron', 'tree-reader.cjs'), 'utf8'), /async function readFastTreeDirectory/u)
  assert.match(mainSource, /function treeCachePath/u)
  assert.match(mainSource, /LEGACY_MIGRATION_COMPLETE/u, 'Die einmalige Altprofil-Suche braucht einen persistenten Abschlussmarker.')
  assert.match(mainSource, /ROOT_VALIDATION_LEASE_MS/u, 'Doppelte Root-Prüfungen desselben Startvorgangs müssen zusammengefasst werden.')
  assert.match(mainSource, /handle\(IPC\.getCachedTree[\s\S]*ensureQuickBootstrap\(\)/u, 'Der lokale Baum-Cache darf nicht auf den NAS-Vault warten.')
  assert.match(preloadSource, /getCachedTree:\s*\(\)/u)
  assert.match(preloadSource, /getFastTree:\s*\(\)/u)
  assert.match(preloadSource, /reportRendererReady:\s*\(\)/u)
  assert.match(appSource, /startupBootstrap\s*\?\?\s*window\.fanotes\.bootstrap\(\)/u, 'Lokale Config und englischer Katalog sollen parallel laden.')
  assert.match(appSource, /cachedTree\s*\?\?\s*await window\.fanotes\.getFastTree\(\)/u)
  assert.match(appSource, /markdownEditorModulePromise/u, 'Der Editor-Chunk soll beim parallelen Warmup nur einmal angefordert werden.')
  assert.match(appSource, /const FirstRunOnboarding = lazy/u, 'Die einmalige Fächerauswahl darf normale Starts nicht vergrößern.')
  assert.match(appSource, /requestIdleCallback[\s\S]*loadFreshTree/u)
  assert.match(appSource, /STARTUP_TREE_REFRESH_DELAY_MS\s*=\s*18_000/u, 'Der vollständige Vault-Abgleich darf nicht in die Startphase fallen.')
  assert.match(appSource, /STARTUP_DOCUMENT_LAYER_DELAY_MS\s*=\s*160/u, 'Tinte der ersten Notiz lädt schnell, ohne den Editor zu blockieren.')
  assert.match(mainSource, /require\('\.\/onenote-importer\.cjs'\)/u, 'Der OneNote-Importer muss explizit und verzögert geladen werden.')
  assert.match(mainSource, /function ensureNativeOcrHost\(model\) \{[\s\S]*?require\('\.\/native-ocr\.cjs'\)/u, 'Native ONNX-Inferenz wird erst bei der ersten Umwandlung geladen.')
  assert.match(fs.readFileSync(path.join(root, 'electron', 'native-ocr.cjs'), 'utf8'), /spawnImpl\(checkedExecutable\(executable\)/u, 'Native ONNX-Inferenz muss in einem eigenen Prozess ausserhalb von Electron laufen.')
  assert.match(mainSource, /currentSettings\.ocrModelKeepAliveSeconds/u, 'Der native Modellworker muss das konfigurierbare RAM-Freigabeintervall verwenden.')
  assert.deepEqual(packageMetadata.dependencies ?? {}, {}, 'Vollständig gebündelte Renderer-Abhängigkeiten dürfen nicht nochmals als Laufzeit-node_modules ausgeliefert werden.')
  assert.deepEqual(
    packageMetadata.build?.electronLanguages,
    ['de', 'en-US'],
    'FaNotes darf nicht alle Chromium-Sprachpakete ausliefern; die Oberfläche unterstützt Deutsch und Englisch.',
  )
  assert.equal(packageMetadata.build?.compression, 'normal', 'Die Linux-Auslieferung darf nicht mit CPU-intensiver Maximum-/XZ-Kompression starten.')
  const nativeFilters = [
    ...(packageMetadata.build?.linux?.extraResources?.flatMap((entry) => entry.filter ?? []) ?? []),
    ...(packageMetadata.build?.win?.extraResources?.flatMap((entry) => entry.filter ?? []) ?? []),
  ]
  assert.doesNotMatch(nativeFilters.join('\n'), /cuda|tensorrt|directml/iu, 'FaNotes darf keine ungenutzten GPU-Runtimes in den nativen CPU-Pfad packen.')
  assert.match(hardeningSource, /'-comp',\s*'gzip'/u, 'Die AppImage-Härtung darf die startfreundliche Gzip-Kompression nicht wieder durch XZ ersetzen.')
  assert.doesNotMatch(hardeningSource, /'-comp',\s*'xz'/u, 'XZ verursacht bei AppImage-Fallback-Starts unnötig hohe CPU-Last.')

  console.log('Startup-Preflight: Lock-/Grafik-Szenarien sowie schlanker Chromium-Start, lokaler Cache, lazy Keyring, Editor-Warmup, startfreundliches AppImage und stark verzögerte Hintergrundarbeit bestanden.')
} finally {
  // The async checks (hyprctl refresh) use the temporary directories: clean up after they settle.
  void Promise.allSettled(asyncChecks).then((results) => {
    temporaryProfiles.forEach((directory) => fs.rmSync(directory, { recursive: true, force: true }))
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) {
      console.error(failed.reason)
      process.exitCode = 1
    }
  })
}
