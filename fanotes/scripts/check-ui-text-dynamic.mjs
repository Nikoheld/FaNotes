// Lint for UI strings that embed values. `uiText(`...${x}...`, ...)` looks the German text up in the catalog by exact match, so
// a sentence with a number or name in it never matches and French and Italian fall back to English. Such a sentence must be a
// `uiFormat('... {p1} ...', 'English {p1}', { p1: value })` call: the plain string with placeholders is the catalog key and
// has an entry in en.json, fr.json and it.json with the same placeholders. Also fails on date or time formatting with a
// hard-coded German locale (it must follow the UI language: getUiDateLocale()).
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const files = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full)
    else if (/\.(?:ts|tsx)$/u.test(name) && !/\.d\.ts$/u.test(name)) files.push(full)
  }
}
walk(join(root, 'src'))

const catalogs = Object.fromEntries(['en', 'fr', 'it'].map((language) => [language, JSON.parse(readFileSync(join(root, 'resources/i18n', `${language}.json`), 'utf8'))]))
const placeholders = (text) => [...text.matchAll(/\{(p\d+)\}/gu)].map((match) => match[1]).sort().join(',')
const failures = []
const lineOf = (text, index) => text.slice(0, index).split('\n').length

// First argument of a call: from the opening parenthesis to the first top-level comma, strings and templates skipped.
const firstArgument = (text, start) => {
  let depth = 0
  let index = start
  while (index < text.length) {
    const char = text[index]
    if (char === '\'' || char === '"') {
      index += 1
      while (text[index] !== char) index += text[index] === '\\' ? 2 : 1
    } else if (char === '`') {
      index += 1
      let braces = 0
      while (!(text[index] === '`' && braces === 0)) {
        if (text[index] === '\\') { index += 2; continue }
        if (text.startsWith('${', index)) { braces += 1; index += 2; continue }
        if (text[index] === '}' && braces > 0) braces -= 1
        index += 1
      }
    } else if ('([{'.includes(char)) depth += 1
    else if (')]}'.includes(char)) { if (depth === 0) return text.slice(start, index); depth -= 1 }
    else if (char === ',' && depth === 0) return text.slice(start, index)
    index += 1
  }
  return text.slice(start)
}

let formats = 0
const seen = new Set()
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const name = relative(root, file)
  for (const match of text.matchAll(/\buiText\(/gu)) {
    const argument = firstArgument(text, match.index + match[0].length).trim()
    if ((argument.startsWith('`') && argument.includes('${')) || /^(?:'[^']*'|"[^"]*")\s*\+/u.test(argument) || /\+\s*(?:'|")/u.test(argument)) {
      failures.push(`${name}:${lineOf(text, match.index)} uiText with a built German string; use uiFormat('... {p1} ...', 'English {p1}', { p1: value })`)
    }
  }
  for (const match of text.matchAll(/\buiFormat\(/gu)) {
    const argument = firstArgument(text, match.index + match[0].length).trim()
    const literal = /^'((?:[^'\\]|\\.)*)'$/u.exec(argument)
    if (!literal) { failures.push(`${name}:${lineOf(text, match.index)} uiFormat needs a plain string literal as its German text (it is the catalog key)`); continue }
    const key = literal[1].replace(/\\'/gu, '\'')
    formats += 1
    if (seen.has(key)) continue
    seen.add(key)
    for (const [language, catalog] of Object.entries(catalogs)) {
      const translated = catalog[key]
      if (typeof translated !== 'string') failures.push(`${name}:${lineOf(text, match.index)} «${key}» is missing in ${language}.json`)
      else if (placeholders(translated) !== placeholders(key)) failures.push(`${name}:${lineOf(text, match.index)} «${key}» has other placeholders in ${language}.json`)
    }
  }
  for (const match of text.matchAll(/(?:toLocale(?:Date|Time)?String|DateTimeFormat)\(\s*'(de(?:-[A-Z]{2})?)'/gu)) {
    failures.push(`${name}:${lineOf(text, match.index)} date or time format with the fixed locale '${match[1]}'; use getUiDateLocale()`)
  }
}
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log(`ui-text-dynamic ok: ${files.length} files, ${formats} uiFormat calls, no built uiText strings`)
