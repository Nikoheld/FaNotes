const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createMountMemory, folderIdentity, isStillFolder, mountPointsBelow, sameFolder } = require('./entry-presence.cjs')
const { FanoteVault } = require('./fanote-mount.cjs')

const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-presence-'))

test('a folder is only itself with the same creation time, where there is one', async () => {
  const shows = async () => ['note.md']
  const info = (born, changed = 9n) => async () => ({ dev: 248n, ino: 1n, birthtimeNs: born, ctimeNs: changed, isDirectory: () => true })
  const first = await folderIdentity('a', info(5n), shows)
  assert.equal(sameFolder(first, await folderIdentity('a', info(5n, 100n), shows)), true)
  // Two tmpfs: the same device and inode, made at another moment.
  assert.equal(sameFolder(first, await folderIdentity('a', info(7n), shows)), false)
  // No creation time (zero, or the change time stands in for it): device and inode alone, also after a change.
  for (const born of [0n, 9n]) {
    const plain = await folderIdentity('a', info(born), shows)
    assert.equal(sameFolder(plain, await folderIdentity('a', info(born ? 30n : 0n, born ? 30n : 4n), shows)), true)
  }
  assert.equal(await folderIdentity('a', info(5n), async () => ['.fanotes']), null)
  assert.equal(sameFolder(null, first), false)
  assert.equal(sameFolder(first, null), false)
})

test('a folder that was emptied is still itself, the empty one in its place is not', async (context) => {
  const directory = temporary()
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const place = path.join(directory, 'place')
  fs.mkdirSync(place)
  fs.writeFileSync(path.join(place, 'X.md'), '')
  const seen = await folderIdentity(place)
  fs.rmSync(path.join(place, 'X.md'))
  assert.equal(await folderIdentity(place), null)
  assert.equal(await isStillFolder(seen, place), true)
  fs.renameSync(place, path.join(directory, 'away'))
  assert.equal(await isStillFolder(seen, place), false)
  fs.mkdirSync(place)
  assert.equal(await isStillFolder(seen, place), false)
})

test('a drive mounted inside the vault that is away is noticed', async () => {
  const line = (point) => `36 35 98:0 / ${point} rw - ext4 /dev/sda rw`
  assert.deepEqual(mountPointsBelow([line('/v/My\\040Drive'), line('/v'), line('/vx/a')].join('\n'), '/v'), ['/v/My Drive'])
  let table = line('/v/usb')
  const memory = createMountMemory(async () => table)
  await memory.remember('/v')
  assert.equal(await memory.away('/v', '/v/usb/Note.md'), false)
  assert.equal(await memory.away('/v', '/v/other/Note.md'), false)
  table = ''
  assert.equal(await memory.away('/v', '/v/usb/Note.md'), true)
  assert.equal(await memory.away('/v', '/v/usb/Sub/Note.md'), true)
  assert.equal(await memory.away('/v', '/v/usb'), false, 'the empty mount folder itself is an ordinary folder')
  memory.clear()
  assert.equal(await memory.away('/v', '/v/usb/Note.md'), false)
})

test('an archive that cannot be read is not "no such note"', async (context) => {
  const directory = temporary()
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const archive = path.join(directory, 'X.fanote')
  fs.writeFileSync(archive, 'not a zip')
  const resolve = async (name) => {
    const target = path.join(directory, name)
    fs.lstatSync(target)
    return { root: directory, target, relativePath: name }
  }
  const vault = Object.create(FanoteVault.prototype)
  await assert.rejects(vault.archiveFor('X.md', resolve), (error) => error.code !== 'ENOENT')
  await assert.rejects(vault.archiveFor('X.md', async () => { throw Object.assign(new Error('locked'), { code: 'EACCES' }) }), { code: 'EACCES' })
  assert.equal(await vault.archiveFor('Y.md', resolve), null)
})
