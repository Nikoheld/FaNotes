// French and Italian catalogs must mirror English: same key set (German source text), same placeholders,
// markup and entities, no empty values, no absurd length. Android string resources get the same treatment
// against the German values-de file. Run: node scripts/check-i18n-locales.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (file) => readFileSync(`${root}/${file}`, 'utf8')
const json = (file) => JSON.parse(read(file))
const LANGUAGES = ['fr', 'it']
const CATALOGS = [
  ['fanotes/resources/i18n', 'en.json', '{lang}.json'],
  ['fanotes-site/public/i18n', 'en.json', '{lang}.json'],
  ['fanotes-site/public/i18n', 'site.en.json', 'site.{lang}.json'],
  ['fanotes-site/public/i18n', 'share.en.json', 'share.{lang}.json'],
]
// Tokens that must survive translation unchanged (compared as a sorted multiset).
const TOKEN = /\{\{[^{}]*\}\}|\{[^{}\s]*\}|%(?:\d+\$)?[sdifx]|%%|\$\{[^}]*\}|<\/?(?:b|i|u|em|strong|br|kbd|code|a|span|p|ul|ol|li|div|small|sub|sup|h[1-6]|mark|pre|img)(?:\s[^<>]*)?\/?>|&[a-zA-Z#0-9]+;|`[^`]*`|\bVERSION\b|\\n|https?:\/\/[^\s)"'»”]*[^\s)"'»”.,;:]|https?:\/\/|\.(?:fanote|famd)\b/gu
// Code spans keep their backticks but may carry localized content (`Strg+Z` -> `Ctrl+Z`).
const signature = (text) => (text.match(TOKEN) ?? []).map((token) => (token.startsWith('`') ? '`' : token)).sort().join('\u0001')
const outerSpace = (text) => [text.match(/^\s*/u)[0], text.match(/\s*$/u)[0]].join('|')

let checked = 0
for (const [dir, englishName, pattern] of CATALOGS) {
  const english = json(`${dir}/${englishName}`)
  for (const language of LANGUAGES) {
    const name = pattern.replace('{lang}', language)
    const file = `${dir}/${name}`
    assert.ok(existsSync(`${root}/${file}`), `${file} is missing`)
    const catalog = json(file)
    const missing = Object.keys(english).filter((key) => !(key in catalog))
    const extra = Object.keys(catalog).filter((key) => !(key in english))
    assert.deepEqual(missing, [], `${file}: ${missing.length} key(s) missing, e.g. ${JSON.stringify(missing.slice(0, 3))}`)
    assert.deepEqual(extra, [], `${file}: ${extra.length} unknown key(s), e.g. ${JSON.stringify(extra.slice(0, 3))}`)
    for (const [key, value] of Object.entries(catalog)) {
      assert.equal(typeof value, 'string', `${file}: value of ${JSON.stringify(key)} is not a string`)
      assert.ok(value.trim(), `${file}: empty translation for ${JSON.stringify(key)}`)
      assert.equal(signature(value), signature(key), `${file}: placeholders or markup differ for ${JSON.stringify(key)} -> ${JSON.stringify(value)}`)
      assert.equal(outerSpace(value), outerSpace(key), `${file}: leading/trailing whitespace differs for ${JSON.stringify(key)}`)
      const source = key.trim()
      if (source.length > 8) assert.ok(value.trim().length <= source.length * 3 + 20, `${file}: translation far too long for ${JSON.stringify(key)}`)
      if (source.length > 14) assert.ok(value.trim().length >= source.length * 0.2, `${file}: translation far too short for ${JSON.stringify(key)}`)
    }
    checked += Object.keys(catalog).length
  }
}

// Message templates (src/lib/uiTemplates.ts): German pattern -> translation, same {pN}/{nN}/{cN}/{vN} placeholders.
const PLACEHOLDER = /\{[pcnv]\d\}/gu
const templatesFr = json('fanotes/resources/i18n/templates.fr.json')
const templatesIt = json('fanotes/resources/i18n/templates.it.json')
assert.deepEqual(Object.keys(templatesFr).sort(), Object.keys(templatesIt).sort(), 'templates.fr.json and templates.it.json need the same keys')
const templateRules = readFileSync(`${root}/fanotes/src/lib/uiTemplates.ts`, 'utf8')
for (const [language, templates] of [['fr', templatesFr], ['it', templatesIt]]) {
  for (const [german, translated] of Object.entries(templates)) {
    assert.ok(translated.trim(), `templates.${language}.json: empty translation for ${JSON.stringify(german)}`)
    assert.equal((translated.match(PLACEHOLDER) ?? []).sort().join(), (german.match(PLACEHOLDER) ?? []).sort().join(), `templates.${language}.json: placeholders differ for ${JSON.stringify(german)}`)
    assert.ok(templateRules.includes(german.replace(/'/gu, "\\'")), `templates.${language}.json: ${JSON.stringify(german)} is not a rule in uiTemplates.ts`)
  }
  checked += Object.keys(templates).length
}

// Android companion resources: same names, same format specifiers, plural quantities present.
const resourceDir = 'android/companion/src/main/res'
const parseResources = (file) => {
  const xml = read(file)
  const strings = new Map()
  for (const match of xml.matchAll(/<string name="([^"]+)"[^>]*>([\s\S]*?)<\/string>/g)) strings.set(match[1], match[2])
  const plurals = new Map()
  for (const match of xml.matchAll(/<plurals name="([^"]+)">([\s\S]*?)<\/plurals>/g)) {
    plurals.set(match[1], new Map([...match[2].matchAll(/<item quantity="([a-z]+)">([\s\S]*?)<\/item>/g)].map((item) => [item[1], item[2]])))
  }
  return { strings, plurals }
}
const FORMAT = /%(?:\d+\$)?[sdf]|%%|\\n|\\'|&[a-z]+;/g
const formatSignature = (text) => (text.match(FORMAT) ?? []).filter((token) => token !== "\\'" && token !== '&apos;').sort().join('|')
const german = parseResources(`${resourceDir}/values-de/strings.xml`)
for (const language of LANGUAGES) {
  const file = `${resourceDir}/values-${language}/strings.xml`
  assert.ok(existsSync(`${root}/${file}`), `${file} is missing`)
  const target = parseResources(file)
  assert.deepEqual([...german.strings.keys()].filter((key) => !target.strings.has(key)), [], `${file}: strings missing`)
  assert.deepEqual([...target.strings.keys()].filter((key) => !german.strings.has(key)), [], `${file}: unknown strings`)
  for (const [name, value] of target.strings) {
    assert.ok(value.trim(), `${file}: ${name} is empty`)
    assert.equal(formatSignature(value), formatSignature(german.strings.get(name)), `${file}: format specifiers differ in ${name}`)
    assert.ok(!/(?<!\\)'/.test(value), `${file}: ${name} has an unescaped apostrophe`)
  }
  for (const [name, items] of german.plurals) {
    const mine = target.plurals.get(name)
    assert.ok(mine, `${file}: plurals ${name} missing`)
    for (const quantity of ['one', 'many', 'other']) {
      assert.ok(mine.get(quantity)?.trim(), `${file}: plurals ${name} lacks ${quantity}`)
      assert.equal(formatSignature(mine.get(quantity)), formatSignature(items.get('other')), `${file}: format specifiers differ in plurals ${name}/${quantity}`)
    }
  }
  checked += target.strings.size
}
console.log(`i18n locales ok: ${checked} entries in fr and it`)
