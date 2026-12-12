#!/usr/bin/env node

// Deletes GitHub Actions cache entries that nothing will read again. GitHub allows 10 GB per repository and evicts the
// least recently used entries above it, so outdated ones push out useful ones and builds run cold.
//
//   node scripts/release/clean-caches.mjs [--delete]      without --delete it only lists them
//
// Outdated are:
//   - every entry of a pull request that is closed;
//   - a pull request's copy of an entry main has as well (pull requests can read main's);
//   - setup-gradle's "gradle-home" entries on main except the newest of each job;
//   - its "gradle-transforms" entries on main (about 280 MB each, a new one for nearly every push): each gradle-home entry
//     points to at most one, so as many of the last used ones are kept as there are jobs, plus two.
// A wrong guess only costs one slower build. Entries used or written in the last hour are never touched.

import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ghApi } from './checks.mjs'

const MAIN = 'refs/heads/main'

export const outdated = (caches, { openPulls, now }) => {
  const out = new Map()
  const drop = (entry, reason) => { if (!out.has(entry.id) && now - Math.max(Date.parse(entry.last_accessed_at), Date.parse(entry.created_at)) > 3_600_000) out.set(entry.id, { ...entry, reason }) }
  const onMain = caches.filter((entry) => entry.ref === MAIN)
  const mainKeys = new Set(onMain.map((entry) => `${entry.key} ${entry.version}`))
  for (const entry of caches) {
    const pull = /^refs\/pull\/(\d+)\/merge$/u.exec(entry.ref)
    if (pull && !openPulls.has(Number(pull[1]))) drop(entry, `#${pull[1]} is closed`)
    else if (pull && mainKeys.has(`${entry.key} ${entry.version}`)) drop(entry, 'main has the same entry')
  }
  const newest = new Map()
  for (const entry of onMain.filter((item) => item.key.startsWith('gradle-home-')).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
    const job = entry.key.replace(/-[0-9a-f]{40}$/u, '')
    if (newest.has(job)) drop(entry, 'a newer one exists for this job')
    else newest.set(job, entry)
  }
  const transforms = onMain.filter((entry) => entry.key.startsWith('gradle-transforms-')).sort((a, b) => Date.parse(b.last_accessed_at) - Date.parse(a.last_accessed_at))
  for (const entry of transforms.slice(newest.size + 2)) drop(entry, 'superseded')
  return [...out.values()]
}

const pages = (path, pick) => {
  const all = []
  for (let page = 1; ; page += 1) {
    const rows = pick(ghApi(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`))
    all.push(...rows)
    if (rows.length < 100) return all
  }
}

const main = () => {
  const repository = process.env.GITHUB_REPOSITORY || 'Nikoheld/FaNotes'
  const caches = pages(`repos/${repository}/actions/caches`, (answer) => answer.actions_caches)
  const openPulls = new Set(pages(`repos/${repository}/pulls?state=open`, (answer) => answer).map((pull) => pull.number))
  const gigabytes = (list) => `${(list.reduce((sum, entry) => sum + entry.size_in_bytes, 0) / 1e9).toFixed(1)} GB`
  const old = outdated(caches, { openPulls, now: Date.now() })
  console.log(`${caches.length} entries, ${gigabytes(caches)}; outdated: ${old.length}, ${gigabytes(old)}`)
  for (const entry of old) {
    console.log(`${(entry.size_in_bytes / 1e6).toFixed(0).padStart(5)} MB  ${entry.reason}: ${entry.ref} ${entry.key}`)
    if (!process.argv.includes('--delete')) continue
    try {
      execFileSync('gh', ['api', '-X', 'DELETE', `repos/${repository}/actions/caches/${entry.id}`], { stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (error) {
      // GitHub may have evicted it in the meantime.
      if (!/HTTP 404/u.test(String(error.stderr))) throw error
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
