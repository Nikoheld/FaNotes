// The unit tests of the system search and of the Hyprland theme make a folder for nearly every test. They left all of them
// behind, more than fifty a run. Both must leave the temporary folder as empty as it was, also when a test fails.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const electron = join(dirname(fileURLToPath(import.meta.url)), '../electron')
const own = mkdtempSync(join(tmpdir(), 'fanotes-clean-'))
try {
  for (const file of ['os-search.test.cjs', 'hyprland-theme.test.cjs']) {
    // Only the start of the file (its own helper `tmp`) with one test that passes and one that fails: the real tests take 12 s.
    const source = readFileSync(join(electron, file), 'utf8')
    const head = source.slice(0, source.search(/^test\(/mu)).replace(/require\('(?=\.\.?\/)/gu, `require('${electron.replaceAll('\\', '/')}/`)
    assert.match(head, /const tmp = /u, `${file} makes its folders with tmp()`)
    assert.equal(source.match(/mkdtemp|tempFolder\(/gu)?.length, 1, `${file} makes no folder without tmp()`)
    const script = join(own, file)
    writeFileSync(script, `${head}
test('passes', () => { fs.writeFileSync(path.join(tmp(), 'file'), 'x') })
test('fails', () => { fs.writeFileSync(path.join(tmp(), 'file'), 'x'); assert.equal(1, 2) })
`)
    const temporary = mkdtempSync(join(own, 'tmp-'))
    const env = { ...process.env, TMPDIR: temporary, TMP: temporary, TEMP: temporary }
    delete env.NODE_TEST_CONTEXT
    const { stdout, stderr } = spawnSync(process.execPath, ['--test', '--test-reporter=tap', script], { encoding: 'utf8', env })
    assert.match(stdout, /# pass 1\n# fail 1\n/u, `${file}: one test passes, one fails\n${stdout}${stderr}`)
    assert.deepEqual(readdirSync(temporary), [], `${file} leaves nothing behind`)
  }
} finally {
  rmSync(own, { recursive: true, force: true })
}
console.log('Tests clean up: the system search and Hyprland theme tests leave no folders behind.')
