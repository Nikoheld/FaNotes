#!/usr/bin/env node

// Release notes from the merged pull requests since the last published release.
//
// A pull request says what users notice in its body:
//   Release note: Rotate the lasso selection with a handle.        (English)
//   Versionshinweis: Lasso-Auswahl mit einem Griff drehen.         (German)
//   Release note: none                                             (nothing for users)
//   Release app: fanotes | kantiplus | both | desktop              (optional, else from the title and the changed files)
// Without such a line the pull request's title is used on GitHub, and in Google Play's English text only when no pull
// request of that app has a line; German then says "improvements and fixes". Play allows 500 characters per language.
//
//   node scripts/release/notes.mjs [--sha origin/main] [--since v2026.12.1-beta.10] [--out <dir>] [--changelog]
//
// --out writes fanotes-de-DE.txt, fanotes-en-US.txt, kantiplus-de-DE.txt, kantiplus-en-US.txt and github.md;
// --changelog prints only the GitHub lines. Texts are data: they are never passed through a shell.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLAY_LIMIT = 500
export const APPS = ['fanotes', 'kantiplus']
const REST = { 'de-DE': '• Weitere Verbesserungen und Fehlerbehebungen.', 'en-US': '• More improvements and fixes.' }
const ONLY = { 'de-DE': '• Verbesserungen und Fehlerbehebungen.', 'en-US': '• Improvements and fixes.' }
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 << 20 }).trim()

const plain = (text) => text.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\*\*|`/gu, '').replace(/\s+/gu, ' ').trim()
const field = (body, name) => {
  const match = new RegExp(String.raw`^[ \t]*(?:[-*][ \t]+)?\**${name}\**[ \t]*:\**[ \t]*(\S.*)$`, 'imu').exec(body ?? '')
  return match ? plain(match[1]) : ''
}

/** What one pull request tells users. files: the paths it changed. */
export const noteOf = ({ number, title, body, files }) => {
  const en = field(body, 'Release note')
  const de = field(body, 'Versionshinweis')
  const none = [en, de].some((text) => /^(?:none|keine?r?)\.?$/iu.test(text))
  const given = field(body, 'Release app').toLowerCase().replace('kanti+', 'kantiplus')
  const apps = given === 'both' ? [...APPS] : APPS.includes(given) ? [given] : given === 'desktop' ? [] : /^Kanti\+/u.test(title) ? ['kantiplus'] : [
    ...(files.some((file) => /^android\/(?:app|core)\/src\/(?!test)/u.test(file)) ? ['fanotes'] : []),
    ...(files.some((file) => /^(?:android\/(?:companion|core)\/src\/(?!test)|fanotes-site\/schulnetz)/u.test(file)) ? ['kantiplus'] : []),
  ]
  return { number, title: plain(title), en: none ? '' : en, de: none ? '' : de, none, apps }
}

export const githubLines = (notes) => notes.filter((note) => !note.none).map((note) => `- ${note.en || note.title}${note.number ? ` (#${note.number})` : ''}`)

/** The Play text of one app and language, at most 500 characters, whole lines only. */
export const playText = (notes, app, language) => {
  const mine = notes.filter((note) => !note.none && note.apps.includes(app))
  const key = language === 'de-DE' ? 'de' : 'en'
  let lines = mine.map((note) => note[key]).filter(Boolean)
  let complete = lines.length === mine.length
  if (!lines.length && key === 'en') { lines = mine.map((note) => note.title); complete = true }
  if (!lines.length) return ONLY[language]
  const out = []
  const size = (list) => [...list.join('\n')].length
  for (const line of [...new Set(lines)].map((text) => `• ${text}`)) {
    if (size([...out, line, REST[language]]) > PLAY_LIMIT) { complete = false; continue }
    out.push(line)
  }
  if (!complete) out.push(REST[language])
  return out.length ? out.join('\n') : ONLY[language]
}

export const playFiles = (notes) => Object.fromEntries(APPS.flatMap((app) => Object.keys(REST).map((language) => [`${app}-${language}.txt`, `${playText(notes, app, language)}\n`])))

const pullRequests = (numbers, repository) => {
  const [owner, name] = repository.split('/')
  const found = new Map()
  for (let start = 0; start < numbers.length; start += 50) {
    const fields = numbers.slice(start, start + 50).map((number) => `p${number}: pullRequest(number: ${number}) { number title body }`).join(' ')
    const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`
    const answer = JSON.parse(execFileSync('gh', ['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${query}`], { encoding: 'utf8', maxBuffer: 64 << 20 }))
    for (const pull of Object.values(answer.data.repository)) if (pull) found.set(pull.number, pull)
  }
  return found
}

/** The last published release before `sha`: an unpublished tag is no baseline, its changes belong to the next release. */
const lastPublished = (sha, repository) => {
  let tag = git('describe', '--tags', '--abbrev=0', sha)
  for (;;) {
    try {
      const draft = execFileSync('gh', ['release', 'view', tag, '-R', repository, '--json', 'isDraft', '--jq', '.isDraft'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
      if (draft === 'false') return tag
    } catch (error) {
      // Only "release not found" may move the baseline back; a network error must not.
      if (!/release not found|HTTP 404/iu.test(String(error.stderr))) throw error
    }
    tag = git('describe', '--tags', '--abbrev=0', `${tag}^`)
  }
}

export const collectNotes = ({ sha, since = '', repository = 'Nikoheld/FaNotes' }) => {
  const base = since || lastPublished(sha, repository)
  const commits = git('log', '--no-merges', '--invert-grep', '--grep=^Set the version to ', '--format=%H%x09%s', `${base}..${sha}`).split('\n').filter(Boolean).map((line) => {
    const [id, subject] = [line.slice(0, 40), line.slice(41)]
    const number = Number(/\(#(\d+)\)$/u.exec(subject)?.[1] ?? 0)
    return { number, subject: subject.replace(/ \(#\d+\)$/u, ''), files: git('show', '--format=', '--name-only', '--no-renames', id).split('\n').filter(Boolean) }
  })
  const pulls = pullRequests([...new Set(commits.map((commit) => commit.number).filter(Boolean))], repository)
  return { base, notes: commits.map((commit) => noteOf({ number: commit.number, title: commit.subject, body: pulls.get(commit.number)?.body ?? '', files: commit.files })) }
}

const main = () => {
  const argument = (name, fallback = '') => {
    const index = process.argv.indexOf(name)
    return index === -1 ? fallback : process.argv[index + 1] ?? fallback
  }
  const { base, notes } = collectNotes({ sha: argument('--sha', 'origin/main'), since: argument('--since'), repository: argument('--repo', 'Nikoheld/FaNotes') })
  const lines = githubLines(notes)
  if (process.argv.includes('--changelog')) { process.stdout.write(lines.map((line) => `${line}\n`).join('')); return }
  const files = { ...playFiles(notes), 'github.md': `${lines.join('\n')}\n` }
  const out = argument('--out')
  if (out) {
    fs.mkdirSync(out, { recursive: true })
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(out, name), text)
  }
  console.log(`Changes since ${base}: ${notes.length}; without a "Release note" line: ${notes.filter((note) => !note.none && !note.en).map((note) => `#${note.number}`).join(' ') || 'none'}`)
  for (const [name, text] of Object.entries(files)) console.log(`\n== ${name} (${[...text.trim()].length} characters)\n${text.trim()}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
