// Builds the renderer (dist/) for a check on a computer that many agents share: the generated files first, then
// `vite build` through the job queue and its cache. A renderer that was built before from the same content comes back in
// about a second instead of taking 45 s and 3.7 GB.
//
// The cache (`heavy --cached --trace`, see `heavy-cache --help`) records every file the build opens, looks for or lists,
// and the environment. If one of them differs, it builds. It keeps only builds that passed, for 12 hours.
//
// Never for a release: those build with `npm run build:web`, always fresh. On GitHub (CI) and without the queue this
// script builds fresh too. scripts/check-cache-stays-local.mjs watches over that.
// After a commit that changes dependencies run `npm ci` first: packages count by their install list, not file by file.
//
// Usage: node scripts/build-local.mjs [--fresh]
import { spawn, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const fresh = process.argv.includes('--fresh') || Boolean(process.env.CI)

const run = (command, args) => new Promise((done, failed) => {
  const child = spawn(command, args, { cwd: appRoot, stdio: 'inherit' })
  child.on('error', failed)
  child.on('exit', (code) => (code === 0 ? done() : failed(new Error(`${args.at(-1)} failed (${code})`))))
})
// These write files the build reads (public/), so they always run: about 9 s together. The last one is for the main process.
await Promise.all(['stage-glyphenwerk.cjs', 'build-spelling-filters.cjs', 'build-english-proper-names.cjs', 'stage-main-i18n.cjs']
  .map((script) => run(process.execPath, [join('scripts', script)])))
const queue = !process.env.CI && spawnSync('sh', ['-c', 'command -v heavy && command -v heavy-cache'], { stdio: 'ignore' }).status === 0
if (queue) await run('heavy', ['--cached', '--trace', '--out', 'dist', ...(fresh ? ['--fresh'] : []), '--label', 'fanotes renderer build', 'npx', 'vite', 'build'])
else await run('npx', ['vite', 'build'])
