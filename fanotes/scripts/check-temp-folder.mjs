// lib/temp-folder.cjs: the temporary folders of a check are gone when it ends, however it ends. Run: node scripts/check-temp-folder.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const helper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'temp-folder.cjs')
const scratch = tempFolder('fanotes-temp-folder-check-')
const START = `const { removeFolder, tempFolder } = require(${JSON.stringify(helper)}); const fs = require('node:fs')
const folder = tempFolder('one-'); fs.writeFileSync(folder + '/note.md', 'x'); fs.mkdirSync(tempFolder('two-') + '/deep/er', { recursive: true }); console.log('ready ' + folder)
`
/** Runs `body` in a process of its own, ends it with `signal`, and says how it ended and what is left of its folders. */
const ends = (body, { signal, env = {} } = {}) => new Promise((resolve) => {
  const own = fs.mkdtempSync(path.join(scratch, 'run-'))
  const child = spawn(process.execPath, ['-e', START + body], { env: { ...process.env, KEEP_TEMP: '', ...env, TMPDIR: own }, stdio: ['ignore', 'pipe', 'ignore'] })
  let output = ''
  child.stdout.on('data', (chunk) => { if (!output && signal) child.kill(signal); output += chunk })
  child.on('close', (code, by) => resolve({ code, by, output, left: fs.readdirSync(own).sort().map((name) => name.slice(0, 4)) }))
})
const wait = 'setTimeout(() => {}, 30000)'
const cases = {
  'at its end': [ends(''), 0],
  'process.exit': [ends('process.exit(3)'), 3],
  'an exception': [ends('throw new Error("made up")'), 1],
  'a rejected promise': [ends('Promise.reject(new Error("made up"))'), 1],
  'SIGTERM (a time limit)': [ends(wait, { signal: 'SIGTERM' }), 143],
  'SIGINT (Ctrl+C)': [ends(wait, { signal: 'SIGINT' }), 130],
  'SIGTERM in a check that ends itself': [ends(`process.on('SIGTERM', () => setTimeout(() => process.exit(7), 50)); ${wait}`, { signal: 'SIGTERM' }), 7],
}
if (process.platform !== 'win32') for (const [name, [run, code]] of Object.entries(cases)) {
  const { left, ...end } = await run
  assert.equal(end.code, code, `${name}: ${JSON.stringify(end)}`)
  assert.deepEqual(left, [], `${name}: folders are left behind`)
}
const early = await ends('removeFolder(folder); console.log(fs.existsSync(folder)); removeFolder("/nowhere-of-ours"); process.exit(0)')
assert.match(early.output, /\nfalse\n/u, 'removed earlier than at the end')
const kept = await ends('removeFolder(folder)', { env: { KEEP_TEMP: '1' } })
assert.deepEqual(kept.left, ['one-', 'two-'], 'KEEP_TEMP=1 keeps them')
assert.equal(kept.output.match(/^KEEP_TEMP=1, kept: /gmu)?.length, 2, 'and says where they are')
const foreign = fs.mkdtempSync(path.join(scratch, 'foreign-'))
removeFolder(foreign)
assert.ok(fs.existsSync(foreign), 'a folder the helper did not make is never removed')
console.log('temp folder: ok')
