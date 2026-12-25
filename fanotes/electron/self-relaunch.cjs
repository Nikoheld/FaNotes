'use strict'

const path = require('node:path')

/** The AppImage this process runs from, or null. */
const runningAppImage = ({ platform = process.platform, env = process.env } = {}) => (
  platform === 'linux' && typeof env.APPIMAGE === 'string' && path.isAbsolute(env.APPIMAGE) ? env.APPIMAGE : null)

// Arguments: the pid to wait for, then the program and its arguments. After 60 seconds it starts anyway: FaNotes runs once
// per profile, so that start only brings the open window to the front.
const START_AFTER_EXIT = 'pid="$1"; shift; n=0; while kill -0 "$pid" 2>/dev/null && [ "$n" -lt 300 ]; do n=$((n + 1)); sleep 0.2; done; exec "$@"'

/**
 * app.relaunch() for every installation; the caller ends the app afterwards.
 *
 * Electron waits for the end of the app in a helper process of its own binary. In an AppImage that binary lies in a
 * temporary mount (/tmp/.mount_*) that goes away with the app and takes the helper with it, so FaNotes never came back,
 * even with the AppImage named as the program to start. There a shell from the system waits instead.
 * @param {{ relaunch: (options?: object) => void }} app
 * @param {{ args?: string[], keepFiles?: boolean, platform?: string, env?: NodeJS.ProcessEnv, argv?: string[], pid?: number, spawn?: Function }} [options]
 *   args: the whole command line; without it, the switches of this start are repeated.
 *   keepFiles: with the files and links of this start (nothing has opened them yet).
 */
function relaunchSelf(app, { args, keepFiles = false, platform = process.platform, env = process.env, argv = process.argv, pid = process.pid, spawn = require('node:child_process').spawn } = {}) {
  const appImage = runningAppImage({ platform, env })
  if (!appImage) { app.relaunch(args ? { args } : undefined); return }
  const files = keepFiles ? argv.slice(1).filter((arg) => typeof arg === 'string' && arg !== '' && !arg.startsWith('-')) : []
  const list = args ?? [...require('./updater.cjs').collectRelaunchArgs(argv, env), ...files]
  const child = spawn('/bin/sh', ['-c', START_AFTER_EXIT, 'sh', String(pid), appImage, ...list], { detached: true, stdio: 'ignore', env })
  child.on('error', () => {})
  if (child.pid) child.unref()
  else app.relaunch({ execPath: appImage, args: list })
}

module.exports = { relaunchSelf, runningAppImage }
