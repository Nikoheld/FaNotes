'use strict'

// The system calls of replace-read.cjs, one right after the other. As a worker thread of the app, or called directly.

const fs = require('node:fs')
const { isMainThread, parentPort } = require('node:worker_threads')

const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK', 'ENOSYS', 'EACCES', 'EINVAL'])

const lookAt = (file) => { try { return fs.lstatSync(file) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }
const same = (info, since) => Boolean(info) && info.isFile() && info.ino === since.ino && info.size === since.size && info.mtimeMs === since.mtimeMs
const remove = (file) => { try { fs.unlinkSync(file) } catch { /* swept later (a temporary file), or found by the next listing */ } }

/** Back to its place, unless something is there by now: then it stays aside and is `kept`. */
const giveBack = (aside, target) => {
  try {
    fs.linkSync(aside, target)
    remove(aside)
    return { kept: false }
  } catch (error) {
    if (error?.code === 'EEXIST') return { kept: true }
    if (lookAt(target)) return { kept: true }
    fs.renameSync(aside, target)
    return { kept: false }
  }
}

/**
 * `since`: the file as last looked at (null: replace whatever is there). `aside`: where to set it aside, null for a rename over it.
 * Returns `{ state, kept }`: `done`, `changed` (nothing was written), `no-links` (nothing was written, this drive has none);
 * `kept`: what is aside now has to become a copy. An error leaves the file in its place.
 */
const replaceStep = ({ temporary, target, aside, since }) => {
  if (since && !same(lookAt(target), since)) return { state: 'changed' }
  if (!aside || !since) {
    fs.renameSync(temporary, target)
    return { state: 'done' }
  }
  try { fs.renameSync(target, aside) } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'changed' }
    throw error
  }
  let failure = null
  try {
    if (!same(lookAt(aside), since)) return { state: 'changed', ...giveBack(aside, target) }
    fs.linkSync(temporary, target)
  } catch (error) { failure = error }
  if (failure?.code === 'EEXIST') {
    // Somebody wrote a new version meanwhile, made from this one or not: the caller reads it. This one it knows already.
    remove(aside)
    return { state: 'changed' }
  }
  if (failure) {
    const { kept } = giveBack(aside, target)
    if (kept || NO_LINKS.has(failure.code)) return { state: kept ? 'changed' : 'no-links', kept }
    throw failure
  }
  remove(temporary)
  let untouched = false
  try { untouched = same(lookAt(aside), since) } catch { /* not known: kept */ }
  if (untouched) remove(aside)
  return { state: 'done', kept: !untouched }
}

if (!isMainThread && parentPort && require.main === module) {
  parentPort.on('message', (step) => {
    try { parentPort.postMessage({ result: replaceStep(step) }) } catch (error) { parentPort.postMessage({ error: { message: String(error?.message ?? error), code: error?.code } }) }
  })
}

module.exports = { replaceStep }
