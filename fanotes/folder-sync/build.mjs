// Builds the folder sync into one directory that runs with Node 22 alone:
//   node folder-sync/build.mjs [--out <directory>]        default: dist/folder-sync
// The sync engine (src/lib/sync), the desktop's sync host (electron/sync.cjs) and the importer for old-format notes
// (electron/fanote-import.cjs) are bundled as they are; nothing is copied or forked.
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.dirname(here)
const version = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version

/** `importer`: another copy of the importer, for the checks. */
export const bundle = async ({ entry, outfile, banner = '', importer = path.join(appRoot, 'electron', 'fanote-import.cjs') }) => {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'none',
    logLevel: 'error',
    define: { __APP_VERSION__: JSON.stringify(version) },
    // CommonJS modules in the bundle call require() for Node's own modules.
    banner: { js: `${banner}import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);` },
    plugins: [{
      name: 'importer',
      setup(setup) {
        setup.onResolve({ filter: /^fanotes-importer$/ }, () => (fs.existsSync(importer) ? { path: importer } : { path: 'none', namespace: 'no-importer' }))
        setup.onLoad({ filter: /.*/, namespace: 'no-importer' }, () => ({ contents: 'module.exports = null', loader: 'js' }))
      },
    }],
  })
}

export const buildFolderSync = async (out) => {
  fs.mkdirSync(out, { recursive: true })
  await bundle({ entry: path.join(here, 'src', 'main.mjs'), outfile: path.join(out, 'fanotes-folder-sync.mjs'), banner: '#!/usr/bin/env node\n' })
  fs.chmodSync(path.join(out, 'fanotes-folder-sync.mjs'), 0o755)
  for (const name of ['README.md', 'config.example.json', 'fanotes-folder-sync.service']) fs.copyFileSync(path.join(here, name), path.join(out, name))
  return out
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf('--out')
  const out = path.resolve(at > 0 && process.argv[at + 1] ? process.argv[at + 1] : path.join(appRoot, 'dist', 'folder-sync'))
  await buildFolderSync(out)
  process.stdout.write(`${out}\n`)
}
