// Rebuilds the wasm modules from the Rust workspace at the repo root. The recognition module is
// written as a `.wasm` asset; the others are embedded as base64 `bytes.ts`.
//
//   node scripts/build-rust-wasm.mjs
//
// Needs the toolchain from rust-toolchain.toml with the wasm32-unknown-unknown
// target and wasm-bindgen-cli at the version Cargo.lock pins. The Electron and
// web builds do not run this: they use the committed glue and bytes.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = join(appRoot, '..')

const allModules = [
  {
    crate: 'fanotes-wasm',
    artifact: 'fanotes_wasm',
    dir: join(appRoot, 'src', 'lib', 'paperWasm'),
    constant: 'PAPER_WASM_BASE64',
    bindgenFlags: [],
  },
  {
    crate: 'fanotes-raster-wasm',
    artifact: 'fanotes_raster_wasm',
    dir: join(appRoot, 'src', 'lib', 'rasterWasm'),
    constant: 'RASTER_WASM_BASE64',
    bindgenFlags: ['--remove-name-section', '--remove-producers-section'],
  },
  {
    crate: 'fanotes-recog-wasm',
    artifact: 'fanotes_recog_wasm',
    dir: join(appRoot, 'src', 'lib', 'recogWasm'),
    // Shipped as a binary asset next to the glue and fetched on first use (see recogCore.ts),
    // not as a base64 string in the startup bundle.
    asset: true,
    bindgenFlags: ['--remove-name-section', '--remove-producers-section'],
  },
  {
    crate: 'fanotes-spell-wasm',
    artifact: 'fanotes_spell_wasm',
    dir: join(appRoot, 'src', 'lib', 'spellWasm'),
    constant: 'SPELL_WASM_BASE64',
    bindgenFlags: ['--remove-name-section', '--remove-producers-section'],
  },
]

// Optional crate names on the command line limit the rebuild (e.g. `fanotes-spell-wasm`).
const only = process.argv.slice(2)
const modules = only.length ? allModules.filter((module) => only.includes(module.crate)) : allModules
if (only.length && modules.length !== only.length) throw new Error(`unknown crate in: ${only.join(' ')}`)

const lockedBindgen = () => {
  const lock = readFileSync(join(repoRoot, 'Cargo.lock'), 'utf8')
  const match = lock.match(/name = "wasm-bindgen"\r?\nversion = "([^"]+)"/u)
  if (!match) throw new Error('wasm-bindgen is not in Cargo.lock')
  return match[1]
}

const installed = execFileSync('wasm-bindgen', ['--version'], { encoding: 'utf8' }).trim().split(/\s+/u).at(-1)
const wanted = lockedBindgen()
if (installed !== wanted) {
  throw new Error(`wasm-bindgen ${installed} is installed, Cargo.lock pins ${wanted}: cargo install wasm-bindgen-cli --version ${wanted} --locked`)
}

execFileSync('cargo', [
  'build',
  '--release',
  '--target', 'wasm32-unknown-unknown',
  ...modules.flatMap((module) => ['-p', module.crate]),
], { cwd: repoRoot, stdio: 'inherit' })

const writeIfChanged = (file, contents) => {
  let previous = null
  try {
    previous = readFileSync(file)
  } catch {
    previous = null
  }
  const next = Buffer.isBuffer(contents) ? contents : Buffer.from(contents)
  if (previous && previous.equals(next)) return false
  writeFileSync(file, next)
  return true
}

for (const module of modules) {
  const out = mkdtempSync(join(tmpdir(), `${module.artifact}-`))
  try {
    execFileSync('wasm-bindgen', [
      '--target', 'web',
      ...module.bindgenFlags,
      '--out-dir', out,
      join(repoRoot, 'target', 'wasm32-unknown-unknown', 'release', `${module.artifact}.wasm`),
    ], { stdio: 'inherit' })
    mkdirSync(module.dir, { recursive: true })
    const changed = []
    for (const glue of [`${module.artifact}.js`, `${module.artifact}.d.ts`]) {
      const target = join(module.dir, glue)
      const before = (() => { try { return readFileSync(target) } catch { return null } })()
      copyFileSync(join(out, glue), target)
      if (!before || !before.equals(readFileSync(target))) changed.push(glue)
    }
    const bytes = readFileSync(join(out, `${module.artifact}_bg.wasm`))
    if (module.asset) {
      if (writeIfChanged(join(module.dir, `${module.artifact}_bg.wasm`), bytes)) changed.push(`${module.artifact}_bg.wasm`)
      console.log(`${module.crate}: ${bytes.length} bytes${changed.length ? `, updated ${changed.join(', ')}` : ', unchanged'}`)
      continue
    }
    const source = `/* Generated from ${module.crate}. Do not edit. */\nexport const ${module.constant} = ${JSON.stringify(bytes.toString('base64'))}\n`
    if (writeIfChanged(join(module.dir, 'bytes.ts'), source)) changed.push('bytes.ts')
    console.log(`${module.crate}: ${bytes.length} bytes${changed.length ? `, updated ${changed.join(', ')}` : ', unchanged'}`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
