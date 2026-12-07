'use strict'

// Launcher icons must show the current FaNotes logo on every platform, also after an in-app update.
//   1. No launcher or shell icon file is byte-identical to the previous logo (hashes of the files before commit ec3a16f47).
//   2. The Android manifest, adaptive icon and legacy PNGs are all present; the Electron icon sets are complete.
//   3. electron/launcher-icons.cjs refreshes the managed Linux launcher and the Windows shortcuts after an update.
// Kanti+ (android/companion) has its own icons and is not part of this check.
// Usage: node scripts/check-launcher-icons.cjs

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { refreshLinuxLauncherIcon, refreshWindowsLauncherIcons } = require('../electron/launcher-icons.cjs')

const root = path.resolve(__dirname, '..', '..')
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

// sha256 of the files in ec3a16f47^ (the purple notebook-and-pencil logo).
const OLD_LOGO = new Set([
  '32eb5ba031c4a467e80c922430615c5e079a2fdfd5dd03811ce340706b63c769', // android ic_launcher_foreground.xml
  '36b411bced9deb84670f85e63494102237f626204937fdb1192f47cabbf78b3a', // android ic_stat_pen.xml
  '32715ff646f6b9fef7c321138e4a14556c4a1f98a87b06070b56f41643dad718', // android adaptive ic_launcher.xml
  'e1d71ba024ff13a69564c79ad1f71144347c6d9218de4d9b96a742c6ff410473', // build/icon.ico
  'ddbc48b2ae0bcc92417058943e4369bf8c8c9b0e1a85eedc3b6e611bac6cd13d', // build/icon.png
  '37a77c21f0c1e6e9f5a781ec91a405bf4667a7b3fd7a93c635999d2636fc366d', // build/icon.svg, packaging/fanotes.svg, site fanotes.svg
  'dc6816917dbc4d8253bd4d83ba5732f97d0056b74f377e094299028357780460', // public/fanotes-app.svg
  '3de87d9cc74dfdedc65f432809944ca0c7d56fd5f49aac7e8221dbb8d359194f', // site fanotes-logo-512.png
  '3b6eb8188cd85c8bfbc46dd9115894e97e0a49e5232483a288f0efe6d79caf30', // site apple-touch-icon.png
])

// sha256 of the desktop icon files while the default icon was still the light variant (before the dark default).
const LIGHT_DESKTOP_LOGO = new Set([
  '10e6a775430bff2f29f700f7a4baa1e3efe42a5c8dd609089f39f7f2c65e9c86', // build/icon.ico
  '737f1935ad99492800cd3025a131eb2f4fec0a36d21ed486ef0d9c25d07370e3', // build/icon.png
  '11a272dbe4d6230ba18a70350106ce7cd3caa698919a6a8175c79cb2a98e6008', // build/icon.svg, packaging/fanotes.svg, public/fanotes-app.svg
  '589a25cf1ab3022edbb678220a6f691fdf9564357d4825132513fc707b26381e', // build/fanote.ico
  '1d883b54cd50100fc6d43302353b0baefa234a2ed22c65636d60ac5c620e0307', '1436259360c60eb4494ff387f24bf0a02f67d0c872f15780e0f4ccaa20b78065',
  '49d655b89c85b65b7c7abe9356928a0d688c630abb6bffb4f7bfc0e75c2373be', 'd8c3560344decc2526a56fbacd3d1bf82236e7c24a4cc14e452d6bca0001bc74',
  'ec05a47b148b1133499299e56959590fdcc665b851fe1f089858d321e69bf165', '0b97f6b873c364932b09779c08cc0b2f2a17e2bf2ba29a4a810916a704533536',
  '96261a95903e130f061a0d654edfa7aaabec65d01a10e964ec2bc0c0aa749f34', '633f7112db7862ef5d5cda8b70f9e74863c71fc00d96fce0bd16369a47154ed8', // build/icons/*.png
])
for (const file of ['fanotes/build/icon.ico', 'fanotes/build/icon.png', 'fanotes/build/icon.svg', 'fanotes/build/fanote.ico', 'fanotes/packaging/fanotes.svg', 'fanotes/public/fanotes-app.svg']) {
  assert.ok(!LIGHT_DESKTOP_LOGO.has(sha(path.join(root, file))), `${file} is still the light icon; the desktop default is the dark variant`)
}
// The dark variant: one SVG with a dark background is the source of every desktop icon.
const svgSource = fs.readFileSync(path.join(root, 'fanotes/build/icon.svg'), 'utf8')
assert.match(svgSource, /<rect[^>]*fill="#14171C"/u, 'build/icon.svg has the dark background')
assert.equal(fs.readFileSync(path.join(root, 'fanotes/packaging/fanotes.svg'), 'utf8'), svgSource, 'the Linux SVG is the same icon')
assert.equal(fs.readFileSync(path.join(root, 'fanotes/public/fanotes-app.svg'), 'utf8'), svgSource)
assert.match(fs.readFileSync(path.join(root, 'fanotes/packaging/fanotes.desktop'), 'utf8'), /^Icon=fanotes$/mu)

const launcherFiles = [
  'android/app/src/main/res/drawable/ic_launcher_foreground.xml',
  'android/app/src/main/res/drawable/ic_stat_pen.xml',
  'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
  'fanotes/build/icon.ico',
  'fanotes/build/icon.png',
  'fanotes/build/icon.svg',
  'fanotes/packaging/fanotes.svg',
  'fanotes/public/fanotes-app.svg',
  'fanotes-site/public/assets/fanotes.svg',
  'fanotes-site/public/assets/fanotes-logo-512.png',
  'fanotes-site/public/assets/apple-touch-icon.png',
]
for (const file of launcherFiles) {
  const full = path.join(root, file)
  assert.ok(fs.existsSync(full), `${file} is missing`)
  assert.ok(!OLD_LOGO.has(sha(full)), `${file} still holds the old FaNotes logo`)
}

// Every Android flavor source set (main, play, github) must not carry its own launcher resources that override main.
for (const flavor of ['play', 'github', 'test']) {
  const res = path.join(root, 'android/app/src', flavor, 'res')
  if (!fs.existsSync(res)) continue
  const stray = fs.readdirSync(res, { recursive: true }).filter((name) => /ic_launcher|ic_stat_pen/u.test(String(name)))
  assert.deepEqual(stray, [], `android/app/src/${flavor}/res overrides the launcher icon: ${stray.join(', ')}`)
}

// Android: manifest, adaptive icon (foreground, background, themed monochrome) and legacy PNGs.
const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8')
assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/u)
assert.match(manifest, /android:roundIcon="@mipmap\/ic_launcher"/u)
const adaptive = fs.readFileSync(path.join(root, 'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml'), 'utf8')
for (const part of ['background', 'foreground', 'monochrome']) assert.match(adaptive, new RegExp(`<${part} `, 'u'))
const pngSizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }
for (const [density, size] of Object.entries(pngSizes)) {
  const png = fs.readFileSync(path.join(root, `android/app/src/main/res/mipmap-${density}/ic_launcher.png`))
  assert.equal(png.readUInt32BE(16), size, `mipmap-${density} icon is not ${size}px`)
  assert.equal(png.readUInt32BE(20), size)
}

// Electron: Linux PNG set (512 for the launcher) and a Windows ICO with a 256px image.
const icons = path.join(root, 'fanotes/build/icons')
for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
  const png = fs.readFileSync(path.join(icons, `${size}x${size}.png`))
  assert.equal(png.readUInt32BE(16), size)
  assert.ok(!OLD_LOGO.has(crypto.createHash('sha256').update(png).digest('hex')))
}
const ico = fs.readFileSync(path.join(root, 'fanotes/build/icon.ico'))
assert.equal(ico.readUInt16LE(2), 1)
const entries = Array.from({ length: ico.readUInt16LE(4) }, (_, index) => ico[6 + index * 16] || 256)
assert.ok(entries.includes(256) && entries.includes(16), `icon.ico sizes: ${entries.join(',')}`)
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'fanotes/package.json'), 'utf8'))
assert.equal(pkg.build.win.icon, 'build/icon.ico')
assert.equal(pkg.build.linux.icon, 'build/icons')
assert.match(fs.readFileSync(path.join(root, 'fanotes/build/installer.nsh'), 'utf8'), /ie4uinit\.exe"? -show/u)

// Linux: the managed launcher follows the packaged icon after an update.
async function linux() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-icons-'))
  try {
    const data = path.join(tmp, 'share')
    const applications = path.join(data, 'applications')
    const iconDir = path.join(data, 'icons', 'hicolor', '512x512', 'apps')
    fs.mkdirSync(applications, { recursive: true })
    fs.mkdirSync(iconDir, { recursive: true })
    const oldIcon = path.join(iconDir, 'fanotes.png')
    fs.writeFileSync(oldIcon, 'old-logo')
    const desktop = path.join(applications, 'fanotes.desktop')
    fs.writeFileSync(desktop, `[Desktop Entry]\nType=Application\nName=FaNotes\nIcon=${oldIcon}\nX-FaNotes-Managed=true\n`)
    const packaged = path.join(tmp, 'fanotes.png')
    // Like inside an AppImage: fanotes.png is a symlink to the real file.
    fs.writeFileSync(path.join(tmp, 'real.png'), 'new-logo')
    fs.symlinkSync('real.png', packaged)
    const calls = []
    const runCommand = async (command) => { calls.push(command) }
    assert.equal(await refreshLinuxLauncherIcon({ dataHome: data, packagedIconPath: packaged, runCommand }), true)
    assert.equal(fs.readFileSync(oldIcon, 'utf8'), 'new-logo')
    assert.deepEqual(calls, ['gtk-update-icon-cache', 'update-desktop-database', 'xdg-desktop-menu'])
    assert.equal(await refreshLinuxLauncherIcon({ dataHome: data, packagedIconPath: packaged, runCommand }), false, 'second start changes nothing')
    // A leftover old-logo icon of another size is removed, so the theme cannot prefer it.
    const staleDir = path.join(data, 'icons', 'hicolor', '128x128', 'apps')
    fs.mkdirSync(staleDir, { recursive: true })
    fs.writeFileSync(path.join(staleDir, 'fanotes.png'), 'old-logo')
    assert.equal(await refreshLinuxLauncherIcon({ dataHome: data, packagedIconPath: packaged, runCommand }), true)
    assert.ok(!fs.existsSync(path.join(staleDir, 'fanotes.png')), 'stale 128px icon removed')
    assert.equal(fs.readFileSync(oldIcon, 'utf8'), 'new-logo')
    // A launcher without a usable Icon path gets the file path.
    fs.writeFileSync(desktop, '[Desktop Entry]\nName=FaNotes\nIcon=fanotes\nX-FaNotes-Managed=true\n')
    assert.equal(await refreshLinuxLauncherIcon({ dataHome: data, packagedIconPath: packaged, runCommand }), true)
    assert.ok(fs.readFileSync(desktop, 'utf8').includes(`Icon=${oldIcon}\n`))
    // A launcher FaNotes did not write is left alone.
    fs.writeFileSync(desktop, '[Desktop Entry]\nName=FaNotes\nIcon=custom\n')
    fs.writeFileSync(oldIcon, 'old-logo')
    assert.equal(await refreshLinuxLauncherIcon({ dataHome: data, packagedIconPath: packaged, runCommand }), false)
    assert.equal(fs.readFileSync(oldIcon, 'utf8'), 'old-logo')
    assert.equal(fs.readFileSync(desktop, 'utf8'), '[Desktop Entry]\nName=FaNotes\nIcon=custom\n')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// Windows: shortcuts that point at this exe are rewritten once per version, others are not.
async function windows() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-icons-'))
  try {
    const appData = path.join(tmp, 'AppData')
    const programs = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    const pinned = path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar')
    const desktop = path.join(tmp, 'Desktop')
    for (const dir of [programs, pinned, desktop]) fs.mkdirSync(dir, { recursive: true })
    const exe = 'C:\\Users\\a\\AppData\\Local\\Programs\\FaNotes\\FaNotes.exe'
    const targets = new Map([
      [path.join(programs, 'FaNotes.lnk'), exe],
      [path.join(pinned, 'FaNotes.lnk'), exe.toLowerCase()],
      [path.join(desktop, 'FaNotes.lnk'), exe],
      [path.join(desktop, 'Other.lnk'), 'C:\\Other\\other.exe'],
    ])
    for (const file of targets.keys()) fs.writeFileSync(file, '')
    const written = []
    const shell = {
      readShortcutLink: (file) => ({ target: targets.get(file) }),
      writeShortcutLink: (file, operation, options) => { written.push([file, operation, options.icon, options.iconIndex]); return true },
    }
    const commands = []
    const state = path.join(tmp, 'state', 'launcher-icon-version.json')
    const args = { exePath: exe, version: '2026.12.1', stateFile: state, env: { APPDATA: appData, SystemRoot: 'C:\\Windows' }, desktopPath: desktop, shell, runCommand: async (command, argv) => { commands.push([command, argv]) } }
    assert.equal(await refreshWindowsLauncherIcons(args), 3)
    assert.equal(written.length, 3)
    assert.ok(written.every(([, operation, icon, index]) => operation === 'update' && icon === exe && index === 0))
    assert.equal(commands.length, 1)
    assert.ok(/ie4uinit\.exe$/u.test(commands[0][0]) && commands[0][1][0] === '-show')
    assert.equal(await refreshWindowsLauncherIcons(args), -1, 'same version is not refreshed twice')
    assert.equal(await refreshWindowsLauncherIcons({ ...args, version: '2026.12.2' }), 3, 'a new version refreshes again')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

linux().then(windows).then(() => console.log('check-launcher-icons: ok'), (error) => { console.error(error); process.exit(1) })
