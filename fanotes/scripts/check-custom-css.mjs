// Custom CSS filter: the renderer sanitizer must refuse everything the main-process one refuses, including
// a "/*" inside a string that used to hide a url() from the keyword check.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isCustomCssBlocked, sanitizeCustomCss } from '../src/lib/customCss.ts'

const require = createRequire(import.meta.url)
const { sanitizeSettings } = require('../electron/settings-sanitize.cjs')
const main = (value) => sanitizeSettings({ customCss: value }).customCss

const blocked = [
  'a{background:url(https://x.test/a.png)}',
  'a{background:URL (https://x.test/a.png)}',
  '@import "https://x.test/a.css";',
  'a{background:u/**/rl(x)}',
  'a{background:\\75 rl(https://x.test/a.png)}',
  'a{background:ur\\6c(https://x.test/a.png)}',
  '@\\69mport "https://x.test/a.css";',
  'a{background-image:image-set("https://x.test/a.png" 1x)}',
  'a{background-image:image("https://x.test/a.png")}',
  '</style><script>1</script>',
  // A "/*" inside a string is not a comment.
  'a{content:"/*"}b{background:url(https://evil.example/x.png)}/*"*/',
  "a{content:'/*'}b{background:url(x)}/*'*/",
  'a{content:"\\"/*"}b{background:url(x)}/*"*/',
  'a{content:"/*"}b{background:\\75 rl(x)}/*"*/',
  'a{content:"/*"} @import "x.css"; /*"*/',
  'a{content:"/*"}b{background:image("x")}/*"*/',
  'a{content:"x"}/* c */b{background:url(x)}',
  '/* c */a{content:"/*"}/* d */b{background:url(x)}/*"*/',
  // An escaped slash is not the start of a comment: the browser reads the url() between `\\/*` and `*/` as code.
  '#d{--u:\\/*;background-image:url(https://x.test/a.png);--v:*/}',
  '#d{--u:\\/*;}@import "https://x.test/a.css";#d{--v:*/}',
  '#d{--u:\\2f*;background-image:url(x);--v:*/}',
]
for (const sheet of blocked) {
  assert.equal(sanitizeCustomCss(sheet), '', `renderer: ${sheet}`)
  assert.equal(main(sheet), '', `main: ${sheet}`)
  assert.equal(isCustomCssBlocked(sheet), true, `flag: ${sheet}`)
}

const kept = [
  ':root {\n  --radius: 14px;\n  --accent: #336699;\n}\n.note::after { content: "\\201C"; }\n/* comment */\n',
  'a{content:"/*"}b{color:red}',
  'a{content:"x"}/* url(x) is only a comment */b{color:red}',
  '.img-box{background-image:linear-gradient(red,blue)}',
  'a{content:"x"}\\\\/* url(x) is a comment after an escaped backslash */b{color:red}',
]
for (const sheet of kept) {
  assert.equal(sanitizeCustomCss(sheet), sheet, `renderer: ${sheet}`)
  assert.equal(main(sheet), sheet, `main: ${sheet}`)
  assert.equal(isCustomCssBlocked(sheet), false, `flag: ${sheet}`)
}
assert.equal(isCustomCssBlocked('  '), false)
assert.equal(isCustomCssBlocked(undefined), false)
console.log('custom CSS filter checks passed')
