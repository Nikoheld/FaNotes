import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createGithubReleases } from '../../fanotes-site/github-release.mjs'
import { TARGET, handOver } from './hand-over-releases.mjs'

const release = (version, more = {}) => ({ tag_name: `v${version}`, draft: false, prerelease: /beta/u.test(version), assets: [{ name: 'SHA256SUMS', size: 5, uploader: { login: 'x' } }], ...more })

test('the list goes to the website without drafts, and the service reads it', async () => {
  const work = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'hand-over-'))
  try {
    const copy = path.join(work, 'release-list.json')
    const asked = []
    const put = (file, target) => { assert.equal(target, TARGET); fs.copyFileSync(file, copy) }
    const api = (route) => { asked.push(route); return route.endsWith('/latest') ? release('2026.12.1') : [release('2026.12.3-beta.1', { draft: true }), release('2026.12.2-beta.6')] }
    await handOver({ expect: '2026.12.2-beta.6', api, now: () => 5_000, put })
    assert.equal(asked.length, 2)
    assert.doesNotMatch(fs.readFileSync(copy, 'utf8'), /beta\.1"|uploader/u)
    const site = createGithubReleases({ handover: copy, ask: false, now: () => 6_000, log: { warn() {} } })
    assert.deepEqual((await site.load()).map((item) => item.tag_name), ['v2026.12.2-beta.6', 'v2026.12.1'])
  } finally { fs.rmSync(work, { recursive: true, force: true }) }
})

test('a list without the release is not handed over', async () => {
  let asked = 0
  const put = () => assert.fail('nothing may be written')
  await assert.rejects(handOver({ expect: '2026.12.2', api: () => { asked += 1; return [release('2026.12.1')] }, put, sleep: async () => {} }), /does not have v2026\.12\.2/u)
  assert.equal(asked, 4)
})
