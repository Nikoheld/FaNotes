#!/usr/bin/env node
// Review the anonymized Schulnetz page shapes the poller kept (schulnetz-capture.mjs). Run on the server as the
// service user (the files are 0600):
//
//   sudo -u www-data node scripts/schulnetz-captures.mjs [list]
//   sudo -u www-data node scripts/schulnetz-captures.mjs show <hash>          metadata, then the anonymized page
//   sudo -u www-data node scripts/schulnetz-captures.mjs export <hash> [file] anonymized page as a fixture draft
//   sudo -u www-data node scripts/schulnetz-captures.mjs delete <hash>
//   sudo -u www-data node scripts/schulnetz-captures.mjs prune                age and size limits now
//
// FANOTES_SCHULNETZ_DIR selects the data directory (default /var/lib/fanotes-schulnetz). A hash may be shortened
// to its first 6 or more characters. Nothing here contacts Schulnetz.

import { promises as fs } from 'node:fs'
import { resolve } from 'node:path'
import { CAPTURE_DIR, listCaptureFiles, pruneCaptures } from '../schulnetz-capture.mjs'

const root = resolve(process.env.FANOTES_SCHULNETZ_DIR || '/var/lib/fanotes-schulnetz')
const dir = resolve(root, CAPTURE_DIR)
const [command = 'list', target = '', output = ''] = process.argv.slice(2)

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const readRecord = async (file) => JSON.parse(await fs.readFile(resolve(dir, file), 'utf8'))

const find = async (prefix) => {
  if (!/^[0-9a-f]{6,16}$/u.test(prefix)) fail('Give a capture hash (6 to 16 hex characters).')
  const matches = (await listCaptureFiles(dir)).filter((file) => file.hash.startsWith(prefix))
  if (!matches.length) fail(`No capture ${prefix} in ${dir}.`)
  if (matches.length > 1) fail(`${prefix} matches ${matches.length} captures; give more characters.`)
  return matches[0]
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`

if (command === 'list') {
  const files = await listCaptureFiles(dir)
  if (!files.length) {
    console.log(`No captures in ${dir}.`)
    process.exit(0)
  }
  const rows = []
  for (const file of files) {
    let record = {}
    try { record = await readRecord(file.file) } catch { record = {} }
    rows.push([
      file.hash,
      Object.entries(record.reasons || {}).map(([reason, count]) => `${reason}:${count}`).join(',') || '-',
      String(record.seen ?? '-'),
      String(record.firstSeen || '').slice(0, 16).replace('T', ' '),
      String(record.lastSeen || '').slice(0, 16).replace('T', ' '),
      String(record.status ?? '-'),
      kb(file.size),
      String(record.url || '-').slice(0, 70),
    ])
  }
  const header = ['hash', 'reasons', 'seen', 'first seen (UTC)', 'last seen (UTC)', 'status', 'size', 'url']
  const widths = header.map((title, index) => Math.max(title.length, ...rows.map((row) => row[index].length)))
  const line = (row) => row.map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index]))).join('  ')
  console.log(line(header))
  for (const row of rows) console.log(line(row))
  const total = files.reduce((sum, file) => sum + file.size, 0)
  console.log(`\n${files.length} captures, ${kb(total)} in ${dir}`)
} else if (command === 'show') {
  const file = await find(target)
  const record = await readRecord(file.file)
  const { html, ...meta } = record
  console.log(JSON.stringify(meta, null, 2))
  console.log('')
  console.log(html || '(no page body: a redirect or an error status)')
} else if (command === 'export') {
  const file = await find(target)
  const record = await readRecord(file.file)
  const out = resolve(output || `schulnetz-capture-${record.hash}.html`)
  const reasons = Object.keys(record.reasons || {}).join(',')
  const header = `<!-- Anonymized Schulnetz page shape ${record.hash} (${reasons}), status ${record.status}, ${record.url || '-'}, seen ${record.seen}x ${record.firstSeen} .. ${record.lastSeen}.
     Text is masked (x/X/9), dates 01.01.2000, times 08:00, grades 4.5. Put synthetic values back where a test needs them,
     and read the whole file before committing it as a fixture. -->\n`
  // Never overwrite: an existing fixture is reviewed data.
  await fs.writeFile(out, `${header}${record.html || ''}\n`, { flag: 'wx', mode: 0o644 }).catch((error) => fail(error?.code === 'EEXIST' ? `${out} exists.` : `Cannot write ${out}: ${error?.code || error}`))
  console.log(`Wrote ${out}`)
} else if (command === 'delete') {
  const file = await find(target)
  await fs.rm(resolve(dir, file.file), { force: true })
  console.log(`Deleted ${file.hash}`)
} else if (command === 'prune') {
  const removed = await pruneCaptures(dir, Date.now())
  console.log(`Removed ${removed} file(s).`)
} else {
  fail('Usage: schulnetz-captures.mjs [list | show <hash> | export <hash> [file] | delete <hash> | prune]')
}
