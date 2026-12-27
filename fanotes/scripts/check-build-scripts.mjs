// Checks of the build and release helper scripts with synthetic data only:
//  - the dev-server pdf.js asset route answers a malformed percent escape with "not an asset", not an exception;
//  - write-update-manifests.mjs signs before it writes anything, so a bad key leaves no half-written release;
//  - publish-github-releases.py reads every page of the release list;
//  - stage-enhanced-math-runtime.cjs leaves no temp directories behind when it reuses the committed runtime.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer } from 'vite'
import { pdfjsAssetPath, pdfjsAssetsPlugin } from './pdfjs-assets-plugin.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(here, '..')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-build-scripts-'))
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }))

// ---- pdf.js asset route
const packageRoot = path.join(appRoot, 'node_modules/pdfjs-dist')
assert.equal(pdfjsAssetPath('/pdfjs/cmaps/%E0%A4%A', packageRoot), null, 'A malformed escape is not an asset.')
assert.equal(pdfjsAssetPath('/pdfjs/cmaps/%', packageRoot), null)
assert.equal(pdfjsAssetPath('/pdfjs/cmaps/a%2Fb', packageRoot), null, 'An encoded slash cannot leave the directory.')
assert.equal(pdfjsAssetPath('/pdfjs/cmaps/78-EUC-H.bcmap', packageRoot), path.join(packageRoot, 'cmaps', '78-EUC-H.bcmap'))

// ---- pdf.js files are copied into the built folder by a build, never by a dev server: about 200 checks start one, and each
// wrote into the dist/ that an app under test may be reading.
fs.writeFileSync(path.join(scratch, 'entry.js'), 'export default 1\n')
const viteWith = (outDir) => ({
  root: appRoot, configFile: false, logLevel: 'error', publicDir: false, plugins: [pdfjsAssetsPlugin()], optimizeDeps: { noDiscovery: true },
  build: { outDir, emptyOutDir: true, rollupOptions: { input: path.join(scratch, 'entry.js') } },
})
const served = path.join(scratch, 'served')
await (await createServer({ ...viteWith(served), server: { middlewareMode: true, ws: false } })).close()
assert.equal(fs.existsSync(served), false, 'A dev server writes nothing into the built folder.')
const built = path.join(scratch, 'built')
await build(viteWith(built))
assert.ok(fs.existsSync(path.join(built, 'pdfjs/cmaps/78-EUC-H.bcmap')), 'A build brings the pdf.js files along.')

// ---- update manifests
const version = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version
const stageRelease = (name) => {
  const directory = path.join(scratch, name)
  fs.mkdirSync(directory)
  for (const file of [
    `FaNotes-${version}-x86_64.AppImage`,
    `FaNotes-${version}-x86_64.tar.gz`,
    `FaNotes-Setup-${version}-x64.exe`,
    `FaNotes-Portable-${version}-x64.exe`,
  ]) fs.writeFileSync(path.join(directory, file), `${file} bytes`)
  return directory
}
const runManifests = (directory, key) => spawnSync(process.execPath, [path.join(here, 'write-update-manifests.mjs'), '--dir', directory, '--version', version], {
  encoding: 'utf8',
  env: { ...process.env, FANOTES_UPDATE_SIGNING_KEY: key, REUSED_PLATFORMS: '' },
})

const brokenKey = '-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----\n'
const brokenDirectory = stageRelease('broken-key')
const broken = runManifests(brokenDirectory, brokenKey)
assert.notEqual(broken.status, 0, 'A key that cannot sign fails the script.')
assert.deepEqual(
  fs.readdirSync(brokenDirectory).filter((name) => name === 'SHA256SUMS' || name.endsWith('.json')),
  [],
  'A failed signature must not leave SHA256SUMS or a manifest behind.',
)

const { privateKey } = crypto.generateKeyPairSync('ed25519')
const goodDirectory = stageRelease('good-key')
const good = runManifests(goodDirectory, privateKey.export({ type: 'pkcs8', format: 'pem' }))
assert.equal(good.status, 0, good.stderr)
const written = fs.readdirSync(goodDirectory).filter((name) => name === 'SHA256SUMS' || name.endsWith('.json')).sort()
assert.equal(written.length, 3, written.join(', '))
assert.ok(written.includes('SHA256SUMS'))

// ---- GitHub release list paging
const pagingProbe = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location('publish_github_releases', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class FakeGitHub:
    def __init__(self):
        self.paths = []
    def request(self, method, path, payload=None, expected=(200,)):
        self.paths.append(path)
        page = int(path.split('&page=')[1])
        return [{'tag_name': 'v%d.%d' % (page, index)} for index in range(100 if page < 3 else 37)]

github = FakeGitHub()
releases = module.list_releases(github)
print(len(releases), len({release['tag_name'] for release in releases}), len(github.paths))
`
const paging = spawnSync('python3', ['-I', '-c', pagingProbe, path.join(here, 'publish-github-releases.py')], { encoding: 'utf8' })
assert.equal(paging.status, 0, paging.stderr)
assert.equal(paging.stdout.trim(), '237 237 3', 'Every page of the release list is read, and a short page ends the loop.')

// ---- native math runtime reuse
if (process.platform === 'linux' || process.platform === 'win32') {
  const tempRoot = path.join(scratch, 'tmp')
  fs.mkdirSync(tempRoot)
  const reuse = spawnSync(process.execPath, [path.join(here, 'stage-enhanced-math-runtime.cjs')], {
    encoding: 'utf8',
    env: { ...process.env, FANOTES_NATIVE_MATH_REUSE: '1', TMPDIR: tempRoot, TEMP: tempRoot, TMP: tempRoot },
  })
  assert.equal(reuse.status, 0, reuse.stderr)
  assert.deepEqual(fs.readdirSync(tempRoot), [], 'Reusing the committed runtime must not leave temp directories behind.')
}

console.log('Build script checks ok: pdf.js route, manifest signing order, release list paging, math runtime reuse.')
