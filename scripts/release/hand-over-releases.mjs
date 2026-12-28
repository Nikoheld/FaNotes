#!/usr/bin/env node

// Gives the website GitHub's current release list, so a new release shows up in the update feed within a minute, also
// while GitHub refuses the website's own requests. Runs on the release host after a release (finish-beta.mjs does it):
// it asks GitHub with the login of `gh` and puts the list next to the website's server.mjs, a folder only the deployer can
// write to. The service only reads the file, so it needs no secret and no signature. No restart.
//
//   node scripts/release/hand-over-releases.mjs --expect 2026.12.2 [--out <file>]
//
// --expect: stops unless the list has this release. --out: writes there without sudo (to look at it, or for tests).

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reduceReleases } from '../../fanotes-site/github-release.mjs'
import { ghApi } from './checks.mjs'

const RELEASES = 'repos/Nikoheld/FaNotes/releases'
export const TARGET = '/opt/fanotes-site/release-list.json'

/** The file's content: the public releases only (a login also sees drafts), with the time before GitHub was asked. */
export const releaseList = ({ expect, api = ghApi, now = Date.now }) => {
  const at = now()
  const releases = reduceReleases(api(`${RELEASES}?per_page=100`))
  if (!releases.some((item) => !item.prerelease)) releases.push(...reduceReleases([api(`${RELEASES}/latest`)]))
  if (!releases.some((item) => item.tag_name === `v${expect}`)) throw new Error(`GitHub's list does not have v${expect} yet.`)
  return { v: 1, at, releases }
}

const install = (file, target) => {
  if (!fs.existsSync(path.dirname(target))) throw new Error(`${path.dirname(target)} is not there: this is not the release host.`)
  execFileSync('sudo', ['-n', 'install', '-o', 'root', '-g', 'root', '-m', '0644', file, target], { stdio: ['ignore', 'ignore', 'pipe'] })
}

export const handOver = async ({ expect, out = '', api, now, put = install, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) => {
  let list
  for (let attempt = 1; !list; attempt += 1) {
    try { list = releaseList({ expect, api, now }) } catch (error) {
      if (attempt === 4) throw error
      await sleep(5_000)
    }
  }
  const text = `${JSON.stringify(list)}\n`
  if (out) { fs.writeFileSync(out, text); return list }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-release-list-'))
  try {
    const file = path.join(directory, 'release-list.json')
    fs.writeFileSync(file, text)
    await put(file, TARGET)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
  return list
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argument = (name) => { const index = process.argv.indexOf(name); return index === -1 ? '' : process.argv[index + 1] ?? '' }
  const expect = argument('--expect')
  if (!/^\d{4}\.\d{1,2}\.\d+(?:-beta\.\d+)?$/u.test(expect)) {
    console.error('Use --expect <version>')
    process.exitCode = 1
  } else {
    handOver({ expect, out: argument('--out') }).then(
      (list) => console.log(`Handed over ${list.releases.length} releases, with v${expect}.`),
      (error) => { console.error(String(error.stderr || error.message).trim()); process.exitCode = 1 },
    )
  }
}
