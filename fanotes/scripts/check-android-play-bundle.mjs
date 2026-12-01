#!/usr/bin/env node

// Google Play checks of the FaNotes Play App Bundle (android/README.md, "GitHub and Google Play builds").
// Usage:
//   node scripts/check-android-play-bundle.mjs --aab <app-play-release.aab> --manifest <merged play manifest>
//     [--github-manifest <merged github manifest>] [--version <name>] [--version-code <code>]
// The merged manifests are the text XML files Gradle writes under
// android/app/build/intermediates/merged_manifest/<variant>/. The bundle is read with `unzip`.
// Fails when:
//   - the bundle lacks its base module (manifest, dex, resources);
//   - a native library exists for a 32-bit ABI without its 64-bit build (armeabi-v7a -> arm64-v8a, x86 -> x86_64);
//   - a 64-bit native library is not aligned for 16 KB pages (Play rejects it for apps targeting Android 15+);
//   - the Play manifest asks for REQUEST_INSTALL_PACKAGES, a Play-restricted permission, or any permission that is
//     not in the reviewed list below (a new one has to be justified here first);
//   - the Play code contains the sideload updater (APK download, installer hand-off) or loads code at run time;
//   - backups are not restricted (allowBackup="false" plus the data extraction and backup rules);
//   - targetSdk is below 35, or the version name/code differ from the expected ones.
// --github-manifest also checks that the sideload build kept its updater permission and FileProvider path.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const argument = (name) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? '' : process.argv[index + 1] ?? ''
}

/** Every permission the Play build may ask for, with the reason given in Play Console. */
export const REVIEWED_PERMISSIONS = Object.freeze({
  'android.permission.INTERNET': 'Account login and end-to-end encrypted sync with fanotes.fasrv.ch; on-demand handwriting model download.',
  'android.permission.ACCESS_NETWORK_STATE': 'Sync waits while offline and resumes when the network returns (also used by WorkManager).',
  'android.permission.POST_NOTIFICATIONS': 'Calendar and homework reminders the user sets, and the ongoing sync notification.',
  'android.permission.FOREGROUND_SERVICE': 'The sync service runs as a foreground service while signed in.',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC': 'Foreground service type dataSync: uploads and downloads the user\'s notes to their account.',
  'android.permission.SCHEDULE_EXACT_ALARM': 'User-set calendar and homework reminders at the chosen minute; inexact alarms are used when denied.',
  'android.permission.RECEIVE_BOOT_COMPLETED': 'Re-plans reminders after a reboot (alarms do not survive one) and restarts WorkManager jobs.',
  'android.permission.WAKE_LOCK': 'WorkManager keeps the CPU awake while a background job (reminder planning, handwriting learning) runs.',
  'ch.fasrv.fanotes.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION': 'AndroidX signature permission that keeps the app\'s runtime broadcast receivers private.',
})

/** Never in the Play build: installer access, and permissions Play restricts to declared core use cases. */
const FORBIDDEN_PERMISSIONS = [
  'android.permission.REQUEST_INSTALL_PACKAGES',
  'android.permission.REQUEST_DELETE_PACKAGES',
  'android.permission.USE_EXACT_ALARM',
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.MANAGE_EXTERNAL_STORAGE',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.READ_SMS',
  'android.permission.READ_CALL_LOG',
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.BIND_ACCESSIBILITY_SERVICE',
  'com.google.android.gms.permission.AD_ID',
]

/** Strings that only the sideload updater or run-time code loading put into dex files. */
const FORBIDDEN_CODE = [
  ['application/vnd.android.package-archive', 'hands an APK to the package installer'],
  ['canRequestPackageInstalls', 'asks for the install-unknown-apps permission'],
  ['android.settings.MANAGE_UNKNOWN_APP_SOURCES', 'opens the install-unknown-apps setting'],
  ['Lch/fasrv/fanotes/AndroidUpdateInstallKt;', 'is the sideload APK downloader and installer'],
  ['api.github.com/repos/Nikoheld/FaNotes/releases', 'checks GitHub for a newer APK'],
  ['Ldalvik/system/DexClassLoader;', 'loads dex code at run time'],
  ['Ldalvik/system/InMemoryDexClassLoader;', 'loads dex code at run time'],
  ['Ldalvik/system/DelegateLastClassLoader;', 'loads dex code at run time'],
]

const unzipList = (file) => execFileSync('unzip', ['-Z1', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean)
const unzipBytes = (file, entry) => execFileSync('unzip', ['-p', file, entry], { maxBuffer: 512 * 1024 * 1024 })

/** Smallest PT_LOAD alignment of a 64-bit little-endian ELF file, or null when it is not one. */
export const elfLoadAlignment = (bytes) => {
  if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46 || bytes[4] !== 2 || bytes[5] !== 1) return null
  const phoff = Number(bytes.readBigUInt64LE(0x20))
  const phentsize = bytes.readUInt16LE(0x36)
  const phnum = bytes.readUInt16LE(0x38)
  let smallest = null
  for (let index = 0; index < phnum; index += 1) {
    const at = phoff + index * phentsize
    if (bytes.readUInt32LE(at) !== 1) continue
    const align = Number(bytes.readBigUInt64LE(at + 0x30))
    if (smallest === null || align < smallest) smallest = align
  }
  return smallest
}

/** Problems with the native libraries of a bundle listing (64-bit coverage); the alignment is checked separately. */
export const abiProblems = (entries) => {
  const problems = []
  const byAbi = new Map()
  for (const entry of entries) {
    const match = /^[^/]+\/lib\/([^/]+)\/([^/]+\.so)$/u.exec(entry)
    if (!match) continue
    if (!byAbi.has(match[1])) byAbi.set(match[1], new Set())
    byAbi.get(match[1]).add(match[2])
  }
  for (const [narrow, wide] of [['armeabi-v7a', 'arm64-v8a'], ['x86', 'x86_64']]) {
    for (const name of byAbi.get(narrow) ?? []) {
      if (!byAbi.get(wide)?.has(name)) problems.push(`${narrow}/${name} has no ${wide} build (Play requires 64-bit native code).`)
    }
  }
  return { problems, byAbi }
}

/** Permission names of a text AndroidManifest.xml (uses-permission without tools:node="remove"). */
export const manifestPermissions = (xml) => [...xml.matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*>/gu)]
  .map((match) => match[0])
  .filter((tag) => !/tools:node="remove"/u.test(tag))
  .map((tag) => /android:name="([^"]+)"/u.exec(tag)?.[1])
  .filter(Boolean)

export const permissionProblems = (permissions) => {
  const problems = []
  for (const name of permissions) {
    if (FORBIDDEN_PERMISSIONS.includes(name)) problems.push(`The Play build must not ask for ${name}.`)
    else if (!Object.hasOwn(REVIEWED_PERMISSIONS, name)) problems.push(`${name} is not reviewed for Play: justify it in REVIEWED_PERMISSIONS (scripts/check-android-play-bundle.mjs) or remove it.`)
  }
  return problems
}

export const codeProblems = (dexFiles) => {
  const problems = []
  for (const [needle, why] of FORBIDDEN_CODE) {
    const bytes = Buffer.from(needle, 'utf8')
    const hit = dexFiles.find(({ bytes: dex }) => dex.includes(bytes))
    if (hit) problems.push(`${hit.name} contains "${needle}", which ${why}; the Play build must not.`)
  }
  return problems
}

const main = () => {
  const aab = argument('--aab')
  const manifestPath = argument('--manifest')
  if (!aab || !fs.existsSync(aab)) throw new Error('--aab <bundle> is required.')
  if (!manifestPath || !fs.existsSync(manifestPath)) throw new Error('--manifest <merged play manifest> is required.')
  const problems = []
  const entries = unzipList(aab)
  for (const required of ['BundleConfig.pb', 'base/manifest/AndroidManifest.xml', 'base/dex/classes.dex', 'base/resources.pb']) {
    if (!entries.includes(required)) problems.push(`The bundle has no ${required}.`)
  }

  const { problems: abi, byAbi } = abiProblems(entries)
  problems.push(...abi)
  const libraries = entries.filter((entry) => /^[^/]+\/lib\/(arm64-v8a|x86_64)\/[^/]+\.so$/u.test(entry))
  for (const entry of libraries) {
    const align = elfLoadAlignment(unzipBytes(aab, entry))
    if (align === null) problems.push(`${entry} is not a 64-bit ELF file.`)
    else if (align < 16384) problems.push(`${entry} is aligned for ${align}-byte pages; Play needs 16 KB (link with -z max-page-size=16384).`)
  }
  const abiSummary = [...byAbi].map(([abi, names]) => `${abi}: ${[...names].sort().join(', ')}`).join('; ') || 'none'

  // The protobuf manifest keeps attribute values as plain strings: no installer permission may appear in it.
  const protoManifest = unzipBytes(aab, 'base/manifest/AndroidManifest.xml')
  if (protoManifest.includes(Buffer.from('REQUEST_INSTALL_PACKAGES'))) problems.push('The bundle manifest still names REQUEST_INSTALL_PACKAGES.')

  const xml = fs.readFileSync(manifestPath, 'utf8')
  if (!/package="ch\.fasrv\.fanotes"/u.test(xml)) problems.push(`${path.basename(manifestPath)} is not the ch.fasrv.fanotes manifest.`)
  const permissions = manifestPermissions(xml)
  problems.push(...permissionProblems(permissions))
  if (/android:name="androidx\.core\.content\.FileProvider"/u.test(xml) && /cache-path[^>]*name="updates"/u.test(xml)) problems.push('The Play manifest still shares the updates/ cache path.')
  // Settings, secrets, the sync session and state never go to a cloud backup (res/xml/data_extraction_rules.xml).
  for (const xmlText of [xml, ...(argument('--github-manifest') ? [fs.readFileSync(argument('--github-manifest'), 'utf8')] : [])]) {
    if (!/android:allowBackup="false"/u.test(xmlText) || !/android:dataExtractionRules="@xml\/data_extraction_rules"/u.test(xmlText) || !/android:fullBackupContent="@xml\/backup_rules"/u.test(xmlText)) {
      problems.push('Both builds need allowBackup="false" with the data_extraction_rules and backup_rules that keep secrets out of backups.')
      break
    }
  }
  const targetSdk = Number(/android:targetSdkVersion="(\d+)"/u.exec(xml)?.[1])
  if (!(targetSdk >= 35)) problems.push(`targetSdk is ${targetSdk || 'missing'}; Play needs 35 or newer.`)
  const versionCode = /android:versionCode="(\d+)"/u.exec(xml)?.[1]
  const versionName = /android:versionName="([^"]+)"/u.exec(xml)?.[1]
  if (argument('--version-code') && versionCode !== argument('--version-code')) problems.push(`versionCode is ${versionCode}, expected ${argument('--version-code')}.`)
  if (argument('--version') && versionName !== argument('--version')) problems.push(`versionName is ${versionName}, expected ${argument('--version')}.`)
  if (!(Number(versionCode) >= 51_100_051)) problems.push(`versionCode ${versionCode} is below 51100051, the first published FaNotes code.`)

  const dexFiles = entries.filter((entry) => /^[^/]+\/dex\/classes\d*\.dex$/u.test(entry)).map((name) => ({ name, bytes: unzipBytes(aab, name) }))
  problems.push(...codeProblems(dexFiles))

  const githubManifest = argument('--github-manifest')
  if (githubManifest) {
    const github = fs.readFileSync(githubManifest, 'utf8')
    if (!manifestPermissions(github).includes('android.permission.REQUEST_INSTALL_PACKAGES')) problems.push('The GitHub build lost REQUEST_INSTALL_PACKAGES; its updater could not install the APK.')
    if (/android:versionCode="(\d+)"/u.exec(github)?.[1] !== versionCode) problems.push('The GitHub and Play builds have different versionCodes.')
  }

  console.log(`Play bundle ${path.basename(aab)}: versionCode ${versionCode}, versionName ${versionName}, targetSdk ${targetSdk}`)
  console.log(`Native libraries: ${abiSummary}`)
  console.log('Permissions:')
  for (const name of permissions) console.log(`  ${name}: ${REVIEWED_PERMISSIONS[name] ?? 'NOT REVIEWED'}`)
  if (problems.length) {
    for (const problem of problems) console.error(`::error::${problem}`)
    process.exitCode = 1
    return
  }
  console.log(`Play bundle ok: ${libraries.length} 64-bit libraries, 16 KB aligned; ${dexFiles.length} dex files without updater or code-loading code.`)
}

if (process.argv.includes('--self-test')) {
  const assert = (await import('node:assert/strict')).default
  assert.deepEqual(abiProblems(['base/lib/arm64-v8a/liba.so', 'base/lib/armeabi-v7a/liba.so']).problems, [])
  assert.equal(abiProblems(['base/lib/armeabi-v7a/libb.so']).problems.length, 1, 'a 32-bit-only library fails')
  assert.equal(abiProblems(['base/lib/x86/libc.so', 'base/lib/arm64-v8a/libc.so']).problems.length, 1, 'x86 needs x86_64')
  assert.deepEqual(manifestPermissions('<uses-permission android:name="a.B" /><uses-permission android:name="c.D" tools:node="remove" />'), ['a.B'])
  assert.deepEqual(permissionProblems(['android.permission.INTERNET']), [])
  assert.equal(permissionProblems(['android.permission.REQUEST_INSTALL_PACKAGES']).length, 1)
  assert.equal(permissionProblems(['android.permission.CAMERA']).length, 1, 'an unreviewed permission fails')
  assert.equal(codeProblems([{ name: 'classes.dex', bytes: Buffer.from('xx canRequestPackageInstalls xx') }]).length, 1)
  assert.deepEqual(codeProblems([{ name: 'classes.dex', bytes: Buffer.from('plain code') }]), [])
  const elf = (align) => {
    const bytes = Buffer.alloc(64 + 56)
    bytes.writeUInt32BE(0x7f454c46, 0); bytes[4] = 2; bytes[5] = 1
    bytes.writeBigUInt64LE(64n, 0x20); bytes.writeUInt16LE(56, 0x36); bytes.writeUInt16LE(1, 0x38)
    bytes.writeUInt32LE(1, 64); bytes.writeBigUInt64LE(BigInt(align), 64 + 0x30)
    return bytes
  }
  assert.equal(elfLoadAlignment(elf(16384)), 16384)
  assert.equal(elfLoadAlignment(elf(4096)), 4096)
  assert.equal(elfLoadAlignment(Buffer.from('not elf')), null)
  console.log('Play bundle checks self-test ok')
} else {
  try {
    main()
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
