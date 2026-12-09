'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createUpdateLocks } = require('./update-lock.cjs')

const tempDir = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-lock-'))

test('a racer that read a stale updater lock cannot delete a fresh lock another process created meanwhile', () => {
  const dir = tempDir()
  try {
    const lockPath = path.join(dir, 'updater.lock')
    fs.writeFileSync(lockPath, `${JSON.stringify({ pid: 111, at: new Date().toISOString() })}\n`)
    const fresh = `${JSON.stringify({ pid: 222, at: new Date().toISOString() })}\n`
    let interleaved = false
    // While racer B judges the lock stale (its pid check), racer A replaces it with a fresh lock.
    const alive = (pid) => {
      if (pid === 111 && !interleaved) {
        interleaved = true
        fs.rmSync(lockPath)
        fs.writeFileSync(lockPath, fresh)
        return false
      }
      return pid === 222
    }
    const racerB = createUpdateLocks(dir, { pid: 333, alive })
    assert.equal(racerB.acquireWork(), false, 'B must not win against the fresh lock')
    assert.equal(fs.readFileSync(lockPath, 'utf8'), fresh, 'A keeps its lock')
    assert.deepEqual(fs.readdirSync(dir), ['updater.lock'], 'no leftover files')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a genuinely stale lock is still taken over', () => {
  const dir = tempDir()
  try {
    const lockPath = path.join(dir, 'updater.lock')
    fs.writeFileSync(lockPath, `${JSON.stringify({ pid: 111, at: new Date().toISOString() })}\n`)
    const locks = createUpdateLocks(dir, { pid: 333, alive: () => false })
    assert.equal(locks.acquireWork(), true)
    assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, 333)
    assert.deepEqual(fs.readdirSync(dir), ['updater.lock'])
    fs.writeFileSync(path.join(dir, 'install.lock'), 'not json')
    assert.equal(locks.acquireInstall(), true, 'an unreadable lock is replaced')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
