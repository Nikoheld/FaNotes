'use strict'

// FN-81: what the documents say about limits, defaults, languages and commands is what the code does.
// Run: node scripts/check-docs.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const problems = []
const expect = (ok, text) => { if (!ok) problems.push(text) }

// 1. docs/SYNC.md, "Limits at a glance": every value against the constant it names.
const UNITS = { KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 }
/** The number a constant gets when no environment variable changes it: the first plain product in its line. */
const valueOf = (source, name) => {
  const line = new RegExp(`^\\s*(?:export )?(?:const )?${name}\\s*[=:](.*)$`, 'mu').exec(source)?.[1]
  const product = line && /(?<![\w.])\d[\d_]*(?:\s*\*+\s*\d[\d_]*)*(?!\w)/u.exec(line.replace(/'[^']*'/gu, ''))?.[0]
  return product ? product.replaceAll('_', '').split(/\s*\*\s*/u).reduce((total, factor) => total * Number(factor), 1) : NaN
}
const sync = read('docs/SYNC.md')
const glance = /## Limits at a glance\n([\s\S]*?)\n## /u.exec(sync)?.[1] ?? ''
const rows = [...glance.matchAll(/^\| ([^|]+) \| ([\d ]+)(?: (KiB|MiB|GiB))? \| `([^`]+)` \| `([^`]+)` \|$/gmu)]
expect(rows.length >= 15, `docs/SYNC.md: only ${rows.length} limits found`)
for (const [, what, number, unit, file, name] of rows) {
  const told = Number(number.replaceAll(' ', '')) * (UNITS[unit] ?? 1)
  const real = valueOf(read(file), name)
  expect(told === real, `docs/SYNC.md: "${what}" is ${told} in the table and ${real} in ${file} (${name})`)
}
// The same numbers in the running text.
const limit = (name) => { const row = rows.find((item) => item[5] === name); return row && Number(row[2].replaceAll(' ', '')) }
for (const [pattern, name] of [[/(\d+) GiB per file/gu, 'DEFAULT_MAX_BLOB_BYTES'], [/(\d+) GiB \(1 GiB for the first/gu, 'QUOTA_BYTES'], [/`stateBytes` \((\d+) M/gu, 'stateBytes'], [/`FANOTES_SHARE_FILE_BYTES` \((\d+) M/gu, 'fileBytes']]) {
  const found = [...sync.matchAll(pattern)]
  expect(found.length > 0, `docs/SYNC.md: no sentence matches ${pattern}`)
  for (const match of found) expect(Number(match[1]) === limit(name), `docs/SYNC.md: "${match[0]}" is not the limit in the table (${limit(name)})`)
}
expect(!/(?:above|over) 100 MB \(|\(above 100 MB|anything above 100 MB|4 GiB/u.test(sync), 'docs/SYNC.md: names the old limit of 100 MB for one file')

// 2. docs/FANOTE_FORMAT.md: the default of the setting, the number of kept versions and their pace.
const format = read('docs/FANOTE_FORMAT.md')
const on = /experimentalFanoteFormat: (true|false)/u.exec(read('src/defaults.ts'))[1] === 'true'
assert.equal(/experimentalFanoteFormat: (true|false)/u.exec(read('electron/main.cjs'))[1] === 'true', on, 'the two defaults of experimentalFanoteFormat differ')
expect(new RegExp(`\`experimentalFanoteFormat\` \\(default \\*\\*${on ? 'on' : 'off'}\\*\\*`, 'u').test(format), `docs/FANOTE_FORMAT.md section 15: the setting is ${on ? 'on' : 'off'} by default`)
expect(new RegExp(`^Status: .*${on ? 'on' : 'off'} by default`, 'mu').test(format), `docs/FANOTE_FORMAT.md, status line: the format is ${on ? 'on' : 'off'} by default`)
const history = read('electron/fanote-history.cjs')
expect(format.includes(`the last ${valueOf(history, 'HISTORY_KEEP')}, listed`), 'docs/FANOTE_FORMAT.md 7.4: number of kept versions')
expect(new RegExp(`at most\\s+every ${valueOf(history, 'HISTORY_MIN_INTERVAL_MS') / 60_000} minutes`, 'u').test(format), 'docs/FANOTE_FORMAT.md 7.4: how often a version is kept')

// 3. The languages of the interface.
const languages = { de: ['German', 'Deutsch'], en: ['English', 'Englisch'], fr: ['French', 'Französisch'], it: ['Italian', 'Italienisch'] }
const offered = ['de', ...fs.readdirSync(path.join(root, 'resources/i18n')).map((file) => /^([a-z]{2})\.json$/u.exec(file)?.[1]).filter(Boolean)]
for (const [file, sentence, column] of [['../README.md', /The interface is in ([^.]+)\./u, 0], ['README.md', /The interface is in ([^.]+)\./u, 0], ['README.md', /Die Oberfläche gibt es auf ([^.]+)\./u, 1]]) {
  const told = sentence.exec(read(file))?.[1] ?? ''
  for (const language of offered) expect(told.includes(languages[language]?.[column] ?? `(${language}: add it to check-docs.cjs)`), `${file}: the interface also speaks ${language}: "${told}"`)
}

// 4. Every command and file the documents name exists.
const scripts = JSON.parse(read('package.json')).scripts
const palette = new Set([...read('src/App.tsx').matchAll(/\{ id: '([a-z0-9-]+)', label:/gu)].map((match) => match[1]))
const surfaces = read('docs/USER_SURFACES.md')
const listed = [...(/^Command-palette action ids[^\n]*$/mu.exec(surfaces)?.[0].split('Commands contributed')[0] ?? '').matchAll(/`([a-z0-9-]+)`/gu)].map((match) => match[1])
for (const id of listed) expect(palette.has(id), `docs/USER_SURFACES.md: the palette has no command "${id}"`)
for (const id of palette) expect(listed.includes(id), `docs/USER_SURFACES.md: the command "${id}" is not in the list`)
for (const file of ['docs/SYNC.md', 'docs/FANOTE_FORMAT.md', 'docs/USER_SURFACES.md', 'README.md']) {
  for (const [, name] of read(file).matchAll(/npm run ([a-z][\w:-]*)/gu)) expect(scripts[name], `${file}: there is no "npm run ${name}"`)
}

if (problems.length) {
  console.error(`${problems.join('\n')}\n\n${problems.length} statement(s) in the documents do not match the code.`)
  process.exit(1)
}
console.log(`docs: ok (${rows.length} limits, ${listed.length} commands, ${offered.length} languages)`)
