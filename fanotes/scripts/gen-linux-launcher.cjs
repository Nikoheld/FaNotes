'use strict'

// Writes packaging/fanotes-launcher.sh, the /usr/bin/fanotes of the Arch package, from the same generator the AppImage
// AppRun uses (electron/startup-preflight.cjs -> electron/display-mode.cjs). `--check` only compares.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { linuxPackageLauncher } = require('../electron/startup-preflight.cjs')

const target = path.join(__dirname, '..', 'packaging', 'fanotes-launcher.sh')
const text = linuxPackageLauncher('"/opt/fanotes/fanotes"')
const sha256 = crypto.createHash('sha256').update(text).digest('hex')

if (process.argv.includes('--check')) {
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
  if (current !== text) {
    process.stderr.write('packaging/fanotes-launcher.sh is out of date: run node scripts/gen-linux-launcher.cjs and update the sha256sums line of packaging/PKGBUILD\n')
    process.exit(1)
  }
  const pkgbuild = fs.readFileSync(path.join(__dirname, '..', 'packaging', 'PKGBUILD'), 'utf8')
  if (!pkgbuild.includes(`'${sha256}'`)) {
    process.stderr.write(`packaging/PKGBUILD does not list the checksum ${sha256} of fanotes-launcher.sh\n`)
    process.exit(1)
  }
} else {
  fs.writeFileSync(target, text, { mode: 0o755 })
  process.stdout.write(`${sha256}  packaging/fanotes-launcher.sh\n`)
}
