// lib/vault-files.mjs lists a vault while the app moves folders in it: what goes in the middle of the walk is gone, not an error.
// Run: node scripts/check-vault-files.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tempFolder } from './lib/temp-folder.cjs'
import { vaultFiles } from './lib/vault-files.mjs'

const vault = tempFolder('fanotes-vault-files-')
const put = (name) => { fs.mkdirSync(path.dirname(path.join(vault, name)), { recursive: true }); fs.writeFileSync(path.join(vault, name), name) }
for (const name of ['Eins.md', 'Garten/Rose.md', 'Garten/Tief/Zwei.famd', '.fanotes/history/ab12/1.md', 'Garten/.versteckt', 'Weg/Alt.md']) put(name)
if (process.platform !== 'win32') { fs.symlinkSync('Eins.md', path.join(vault, 'Verweis.md')); fs.symlinkSync('nirgends', path.join(vault, 'Tot.md')) }
const link = process.platform === 'win32' ? [] : ['Verweis.md']

assert.deepEqual(vaultFiles(vault), ['Eins.md', 'Garten/Rose.md', 'Garten/Tief/Zwei.famd', ...link, 'Weg/Alt.md'], 'the files of the user')
assert.deepEqual(vaultFiles(vault, { hidden: true }).filter((name) => /(?:^|\/)\./u.test(name)), ['.fanotes/history/ab12/1.md', 'Garten/.versteckt'], 'the files of the app too')
assert.deepEqual(vaultFiles(vault, { folders: true }).filter((name) => !name.includes('.')), ['Garten', 'Garten/Tief', 'Weg'], 'the folders too')

// The app moves a folder between the look at its parent and the look into it.
const { readdirSync } = fs
const during = (folder, act, list) => {
  fs.readdirSync = (at, ...rest) => { if (at === path.join(vault, folder)) act(); return readdirSync(at, ...rest) }
  try { return list() } finally { fs.readdirSync = readdirSync }
}
const move = () => fs.renameSync(path.join(vault, 'Weg'), path.join(vault, '.fanotes/Weg'))
assert.deepEqual(during('Weg', move, () => vaultFiles(vault)), ['Eins.md', 'Garten/Rose.md', 'Garten/Tief/Zwei.famd', ...link], 'a folder that goes meanwhile')
const drop = () => fs.rmSync(path.join(vault, '.fanotes/history/ab12'), { recursive: true })
assert.ok(!during('.fanotes/history/ab12', drop, () => vaultFiles(vault, { hidden: true })).some((name) => name.includes('ab12')), 'a history folder that goes meanwhile')

// Everything else stays an error: a missing vault, a folder that must not be read.
assert.throws(() => vaultFiles(path.join(vault, 'Nirgends')), { code: 'ENOENT' }, 'a vault that is not there')
const refuse = () => { throw Object.assign(new Error('made up'), { code: 'EACCES' }) }
assert.throws(() => during('Garten', refuse, () => vaultFiles(vault)), { code: 'EACCES' }, 'a folder that cannot be read')
console.log('vault files: ok')
