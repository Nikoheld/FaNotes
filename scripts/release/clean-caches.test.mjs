import assert from 'node:assert/strict'
import test from 'node:test'
import { outdated } from './clean-caches.mjs'

const now = Date.parse('2026-12-12T20:00:00Z')
let id = 0
const entry = (key, hoursAgo, ref = 'refs/heads/main', version = 'v') => {
  const at = new Date(now - hoursAgo * 3_600_000).toISOString()
  id += 1
  return { id, key, version, ref, size_in_bytes: 1, created_at: at, last_accessed_at: at }
}
const keysOf = (caches) => outdated(caches, { openPulls: new Set([5]), now }).map((item) => `${item.ref.split('/')[2]} ${item.key}`).sort()
const sha = (digit) => String(digit).repeat(40)

test('keeps the newest gradle-home of each job', () => {
  assert.deepEqual(keysOf([
    entry(`gradle-home-v1|Linux-X64|build[a]-${sha(1)}`, 5), entry(`gradle-home-v1|Linux-X64|build[a]-${sha(2)}`, 3),
    entry(`gradle-home-v1|Linux-X64|companion[b]-${sha(1)}`, 9),
  ]), [`main gradle-home-v1|Linux-X64|build[a]-${sha(1)}`])
})

test('keeps as many transforms as jobs plus two, the last used ones', () => {
  const homes = [entry(`gradle-home-v1|Linux-X64|build[a]-${sha(1)}`, 2)]
  const transforms = [2, 3, 4, 5, 6].map((hours) => entry(`gradle-transforms-v1-${hours}`, hours))
  assert.deepEqual(keysOf([...homes, ...transforms]), ['main gradle-transforms-v1-5', 'main gradle-transforms-v1-6'])
})

test('pull requests: closed ones go, copies of main go, the rest stays', () => {
  const caches = [entry('npm', 9), entry('npm', 2, 'refs/pull/5/merge'), entry('npm', 2, 'refs/pull/5/merge', 'other'), entry('own', 2, 'refs/pull/5/merge'), entry('own', 2, 'refs/pull/4/merge')]
  assert.deepEqual(outdated(caches, { openPulls: new Set([5]), now }).map((item) => item.reason).sort(), ['#4 is closed', 'main has the same entry'])
})

test('nothing used in the last hour is touched, other entries on main stay', () => {
  assert.deepEqual(keysOf([entry('own', 0.5, 'refs/pull/4/merge'), entry('electron-Linux', 900), entry('gradle-dependencies-v1-x', 900)]), [])
})
