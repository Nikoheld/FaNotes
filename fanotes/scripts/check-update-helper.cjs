'use strict'

/**
 * What the Linux install helper (updater.cjs) does after it has put the new version in place, with stand-in programs:
 * when it frees the install lock, which early end of the new version it accepts and which one it rolls back.
 *
 * The last part runs the helper of 2026.12.2-beta.5 (a frozen copy): it installs the first version that has this code.
 */

require('./lib/test-run.cjs')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { relaunchSelf } = require('../electron/self-relaunch.cjs')
const { INSTALL_HELPER } = require('../electron/updater.cjs')
const { APP_STARTED_FILE, createUpdateLocks, stayForUpdateHelper, takeOverAfterUpdate } = require('../electron/update-lock.cjs')

if (process.platform === 'win32') {
  console.log('Update helper: skipped (the Linux helper needs /bin/sh)')
  process.exit(77)
}

const FROM = '2026.12.2'
const TO = '2026.12.3'
const OLD_PROGRAM = `#!/bin/sh\necho "old $*" >>"$(dirname "$0")/starts.log"\n`
const lockModule = path.join(__dirname, '..', 'electron', 'update-lock.cjs')
const beta5Helper = fs.readFileSync(path.join(__dirname, 'fixtures', 'updater', 'install-helper-2026.12.2-beta.5.sh'), 'utf8')
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-update-helper-'))
  const others = []

  /**
   * Runs the helper once. `start`: shell lines of the new version's normal start. `selfTest`: extra lines of its self-test.
   * `during(run)`: called as soon as the self-test runs, for what the user does meanwhile.
   */
  const install = async (name, { start, selfTest = '', helper = INSTALL_HELPER, during }) => {
    const directory = path.join(root, name)
    const updates = path.join(directory, 'updates')
    fs.mkdirSync(updates, { recursive: true })
    const target = path.join(directory, 'FaNotes.AppImage')
    const staged = path.join(directory, 'next.AppImage')
    const program = `#!/bin/sh
here='${directory}'
updates='${updates}'
if [ "$1" = --fanotes-self-test ]; then : >"$here/self-test-runs"; ${selfTest || ':'}; printf '{"ok":true,"version":"${TO}"}' >"$FANOTES_SELF_TEST_FILE"; exit 0; fi
if [ -e "$updates/install.lock" ]; then lock=held; else lock=free; fi
echo "new lock=$lock $*" >>"$here/starts.log"
${start}
`
    fs.writeFileSync(target, OLD_PROGRAM, { mode: 0o755 })
    fs.writeFileSync(staged, program, { mode: 0o755 })
    const helperPath = path.join(updates, 'install-update.sh')
    fs.writeFileSync(helperPath, helper, { mode: 0o700 })
    const resultFile = path.join(updates, 'install-result.json')
    const child = spawn('/bin/sh', [helperPath, '99999999', target, staged, crypto.createHash('sha256').update(program).digest('hex'), FROM, TO, path.join(updates, 'install.log'), resultFile, 'relaunch'], { stdio: 'ignore' })
    createUpdateLocks(updates).handInstallTo(child.pid, { version: TO })
    const ended = new Promise((resolve) => { child.once('exit', (code) => resolve(code)) })
    const run = { directory, updates, target, resultFile }
    if (during) {
      while (!fs.existsSync(path.join(directory, 'self-test-runs')) && child.exitCode === null) await sleep(20)
      await during(run)
    }
    const code = await ended
    await sleep(200)
    const read = (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
    return {
      ...run,
      code,
      installed: read(target) === program,
      result: JSON.parse(read(resultFile)),
      starts: read(path.join(directory, 'starts.log')).split('\n').filter(Boolean),
      log: read(path.join(updates, 'install.log')),
      backupLeft: fs.existsSync(`${target}.fanotes-backup`),
    }
  }
  const good = (run, name) => {
    assert.equal(run.installed, true, `${name}: the new version stays\n${run.log}`)
    assert.equal(run.result.ok, true, name)
    assert.equal(run.backupLeft, false, name)
    assert.equal(run.starts.some((line) => line.startsWith('old')), false, `${name}: the old version is not started again`)
  }
  const rolledBack = (run, name) => {
    assert.equal(run.installed, false, `${name}: the old version is back\n${run.log}`)
    assert.equal(fs.readFileSync(run.target, 'utf8'), OLD_PROGRAM, name)
    assert.equal(run.result.ok, false, name)
    assert.equal(run.backupLeft, false, name)
    assert.ok(run.starts.includes(`old --fanotes-update-rollback=${TO}`), `${name}: the old version starts again`)
  }

  /** A second FaNotes: a process of its own, as the locks see it. */
  const otherProcess = () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    others.push(child)
    return child
  }
  const marker = (version) => `printf '{"version":"${version}","pid":%s,"at":"x"}\\n' "$$" >"$updates/${APP_STARTED_FILE}"`
  const stay = `'${process.execPath}' -e 'require(process.argv[1]).stayForUpdateHelper(process.argv[2], { argv: ["x", process.argv[3]] })' '${lockModule}' "$updates" "$1"`

  const checks = {
    'the window may open at once': async (name) => {
      const run = await install(name, { start: 'exec sleep 30 >/dev/null 2>&1' })
      good(run, name)
      assert.deepEqual(run.starts, [`new lock=free --fanotes-updated-from=${FROM}`], 'the install lock is free when the new version starts')
    },
    'the result is told once': async (name) => {
      // The new version reads and removes the result while the helper still watches it.
      const directory = path.join(root, name, 'updates')
      const run = await install(name, { start: 'sleep 1; mv "$updates/install-result.json" "$updates/seen.json"; exec sleep 30' }).catch((error) => error)
      assert.ok(run instanceof SyntaxError, 'no second result is written after the first one was read')
      assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'seen.json'), 'utf8')).ok, true)
    },
    'FaNotes opened during the update': async (name) => {
      const run = await install(name, {
        start: 'exit 0',
        selfTest: 'sleep 1',
        // The opened FaNotes holds the single instance and waits for the lock (waitForInstallToFinish).
        during: ({ updates }) => { createUpdateLocks(updates, { pid: otherProcess().pid }).requestLaunchAfterInstall() },
      })
      good(run, name)
      assert.deepEqual(run.starts, [], 'the waiting window goes on by itself; no second start')
    },
    'a request left by a FaNotes that is gone': async (name) => {
      const run = await install(name, {
        start: 'exec sleep 30',
        selfTest: 'sleep 1',
        during: ({ updates }) => { fs.writeFileSync(path.join(updates, 'launch-request.json'), '{"pid":99999999,"at":"x"}\n') },
      })
      good(run, name)
      assert.equal(run.starts.length, 1, 'the new version is started')
    },
    'FaNotes opened just before the new version starts': async (name) => {
      const run = await install(name, {
        start: 'exit 0',
        selfTest: 'sleep 1',
        during: async ({ directory, updates }) => {
          while (!fs.existsSync(path.join(directory, 'starts.log'))) await sleep(20)
          await sleep(1000)
          createUpdateLocks(updates, { pid: otherProcess().pid }).markAppRunning({ version: TO })
        },
      })
      good(run, name)
    },
    'closed by the user after two seconds': async (name) => {
      good(await install(name, { start: `${marker(TO)}; sleep 2; exit 0` }), name)
    },
    'ends at once without a reason': async (name) => {
      rolledBack(await install(name, { start: 'exit 0' }), name)
    },
    'crashes after its window showed': async (name) => {
      rolledBack(await install(name, { start: `${marker(TO)}; sleep 1; exit 139` }), name)
    },
    'a start mark of another version': async (name) => {
      rolledBack(await install(name, { start: `${marker(FROM)}; exit 0` }), name)
    },
    'crashes while an old FaNotes is open': async (name) => {
      rolledBack(await install(name, {
        start: 'sleep 1; exit 1',
        during: ({ updates }) => { createUpdateLocks(updates, { pid: otherProcess().pid }).markAppRunning({ version: FROM }) },
      }), name)
    },
    'beta.5 helper: a second start that ends at once is rolled back': async (name) => {
      // The fault itself, so that the next check proves something.
      rolledBack(await install(name, { helper: beta5Helper, start: 'exit 0' }), name)
    },
    'beta.5 helper: a second start stays until the helper is done': async (name) => {
      good(await install(name, { helper: beta5Helper, start: `${stay}; exit 0` }), name)
    },
  }

  try {
    // Only the start made by the helper waits, and never without a helper or without an end.
    const idle = path.join(root, 'idle')
    const updated = ['fanotes', `--fanotes-updated-from=${FROM}`]
    assert.equal(stayForUpdateHelper(idle, { argv: updated, platform: 'linux' }), false, 'no helper, no wait')
    createUpdateLocks(idle, { pid: otherProcess().pid }).acquireInstall({ version: TO })
    assert.equal(stayForUpdateHelper(idle, { argv: ['fanotes'], platform: 'linux' }), false, 'a start by the user does not wait')
    const began = Date.now()
    assert.equal(stayForUpdateHelper(idle, { argv: updated, platform: 'linux', timeoutMs: 400 }), true)
    assert.ok(Date.now() - began < 3000, 'the wait has an end')

    // After the wait: the old version ends, and the new one takes its place (beta.5 cannot start it from an AppImage).
    const takeOver = (name, { running, helper = true, free }) => {
      const directory = path.join(root, name)
      const locks = createUpdateLocks(directory, { pid: otherProcess().pid })
      if (helper) locks.acquireInstall({ version: TO })
      if (running) locks.markAppRunning({ version: running })
      let asked = 0
      const taken = takeOverAfterUpdate(directory, { version: TO, argv: updated, platform: 'linux', timeoutMs: 200, takeOverMs: 1000, request: () => { asked += 1; return free } })
      return { taken, asked: asked > 0 }
    }
    assert.deepEqual(takeOver('left', { free: true }), { taken: true, asked: true }, 'the other FaNotes has ended')
    assert.deepEqual(takeOver('new-open', { running: TO, free: true }), { taken: false, asked: false }, 'the new version is open already')
    assert.deepEqual(takeOver('old-stays', { running: FROM, free: false }), { taken: false, asked: false }, 'an old version that stays is left alone')
    assert.deepEqual(takeOver('no-helper', { helper: false, free: true }), { taken: false, asked: false }, 'an ordinary second start ends at once')

    // relaunchSelf: an AppImage is started again by a shell from outside its mount, after the app has ended.
    {
      const directory = path.join(root, 'relaunch')
      fs.mkdirSync(directory)
      const appImage = path.join(directory, "Fa Notes' $(x).AppImage")
      const log = path.join(directory, 'log')
      fs.writeFileSync(appImage, `#!/bin/sh\nif kill -0 "$(cat '${directory}/pid')" 2>/dev/null; then echo early; fi >>'${log}'\nfor a in "$@"; do echo "$a"; done >>'${log}'\necho end >>'${log}'\n`, { mode: 0o755 })
      const app = spawn(process.execPath, ['-e', `
        const { relaunchSelf } = require(process.argv[1])
        require('node:fs').writeFileSync(process.argv[2], String(process.pid))
        relaunchSelf({ relaunch() { throw new Error('Electron\\'s own restart') } }, { keepFiles: true, argv: ['fanotes', '--use-gl=angle', '--fanotes-updated-from=1', '/home/u/a "b" $(c).fanote'] })
        setTimeout(() => {}, 700)
      `, path.join(__dirname, '..', 'electron', 'self-relaunch.cjs'), path.join(directory, 'pid')], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, APPIMAGE: appImage } })
      assert.equal(await new Promise((resolve) => { app.once('exit', resolve) }), 0)
      for (let waited = 0; waited < 10_000 && !(fs.existsSync(log) && fs.readFileSync(log, 'utf8').endsWith('end\n')); waited += 50) await sleep(50)
      assert.equal(fs.readFileSync(log, 'utf8'), '--use-gl=angle\n/home/u/a "b" $(c).fanote\nend\n')
      const calls = []
      relaunchSelf({ relaunch: (options) => calls.push(options) }, { platform: 'win32', env: { APPIMAGE: appImage } })
      relaunchSelf({ relaunch: (options) => calls.push(options) }, { platform: 'linux', env: {}, args: ['--x'] })
      assert.deepEqual(calls, [undefined, { args: ['--x'] }], 'every other installation restarts the usual way')
    }

    const results = await Promise.all(Object.entries(checks).map(async ([name, check], index) => {
      try { await check(`${index} ${name}`.replaceAll(/[^a-z0-9]+/giu, '-')); return null } catch (error) { return `${name}: ${error?.stack ?? error}` }
    }))
    const failed = results.filter(Boolean)
    for (const line of failed) console.error(`FAIL ${line}\n`)
    console.log(`Update helper: ${results.length - failed.length}/${results.length} passed`)
    if (failed.length) process.exitCode = 1
  } finally {
    for (const child of others) child.kill()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
