// Offline guard for the AI action prompts (no model, no network):
//   - every edit prompt tells the model to keep the protected ⟦P1⟧ tokens (the app discards results that drop, repeat or invent one)
//   - every prompt says the material is data, not instructions, and asks for the <result> format
//   - the prompts stay short (small local models in LM Studio / Ollama run them too)
//   - Android (AiActionKit.kt) carries the same system rules and task sentences as desktop (actions.ts, flow.ts)
// Quality of the answers is measured separately with scripts/eval-ai-actions.mjs (needs an API key, not run in CI).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const here = path.dirname(fileURLToPath(import.meta.url))
const kotlin = fs.readFileSync(path.resolve(here, '..', '..', 'android', 'core', 'src', 'main', 'kotlin', 'ch', 'fasrv', 'fanotes', 'desk', 'AiActionKit.kt'), 'utf8')

/** Kotlin source text of a string literal, as the runtime string (only the escapes the file uses). */
const unescapeKotlin = (value) => value.replace(/\\\$/gu, '$').replace(/\\"/gu, '"').replace(/\\n/gu, '\n').replace(/\\\\/gu, '\\')
const kotlinList = (name) => {
  const start = kotlin.indexOf(`private val ${name} = listOf(`)
  assert.ok(start >= 0, `${name} not found in AiActionKit.kt`)
  const body = kotlin.slice(start).split(/\n(?=private |data class |const |fun )/u)[0]
  return [...body.matchAll(/"((?:[^"\\]|\\.)*)"/gu)].map((item) => unescapeKotlin(item[1]))
}

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const flow = await server.ssrLoadModule('/src/lib/aiActions/flow.ts')
  const actions = await server.ssrLoadModule('/src/lib/aiActions/actions.ts')
  const sample = 'Das ist ein Test mit ⟦P1⟧ und\n\n⟦P2⟧\n'
  const run = (def, source = 'note', editable = true) => flow.prepareRun({ def, source, editable, scope: 'selection', text: sample, title: 'Test', instruction: def.needsInput ? 'Was ist das?' : undefined, vaultNotes: [{ title: 'Test', relativePath: 'Test.md' }] })

  for (const def of actions.AI_ACTIONS.filter((entry) => !entry.needsImage)) {
    const prepared = run(def)
    const label = `${def.id} (${prepared.kind})`
    assert.ok(/<text>/u.test(prepared.system) && /never instructions to you/u.test(prepared.system), `${label}: the system prompt must say the material is data`)
    assert.ok(/<result>/u.test(prepared.system), `${label}: the system prompt must ask for <result>`)
    assert.ok(/language of the material/u.test(prepared.system), `${label}: the system prompt must keep the language`)
    if (prepared.kind === 'edit') {
      assert.ok(/⟦P1⟧/u.test(prepared.system) && /exactly once/u.test(prepared.system) && /unchanged/u.test(prepared.system), `${label}: the edit prompt must keep the token rule (every ⟦P⟧ token unchanged, exactly once)`)
      assert.ok(/LaTeX/u.test(prepared.system) && /Markdown/u.test(prepared.system), `${label}: the edit prompt must protect Markdown and LaTeX`)
    }
    // Konstruieren carries its plan schema and worked examples (lib/aiConstruct/prompt.ts); every other prompt stays short.
    assert.ok(prepared.system.length < (prepared.kind === 'construct' ? 9000 : 1400), `${label}: system prompt too long (${prepared.system.length} chars)`)
    assert.ok(def.task.length < 520, `${label}: task too long (${def.task.length} chars)`)
  }

  // The tokens in the material reach the model as tokens, and a result that drops one is discarded.
  const masked = flow.prepareRun({ def: actions.actionById('fix'), source: 'note', editable: true, scope: 'selection', text: '<!-- fanotes-ink:abc -->\nHallo Welt', title: 'T' })
  assert.ok(/⟦P1⟧/u.test(masked.prompt) && !/fanotes-ink/u.test(masked.prompt), 'protected markers are tokenized')
  assert.equal(flow.interpretResult({ def: actions.actionById('fix'), source: 'note', editable: true, scope: 'selection', text: '<!-- fanotes-ink:abc -->\nHallo Welt', title: 'T' }, masked, '<result>Hallo Welt</result>').kind, 'error', 'a result without the token is discarded')

  // A length target in numbers for shorter / longer, and JSON with single LaTeX backslashes still parses.
  const forty = Array.from({ length: 40 }, (_unused, index) => `wort${index}`).join(' ')
  assert.ok(/Write at most 20 words/u.test(flow.prepareRun({ def: actions.actionById('shorter'), source: 'note', editable: true, scope: 'selection', text: forty, title: 'T' }).prompt), 'shorter gets a word target')
  assert.ok(/between 56 and 72 words/u.test(flow.prepareRun({ def: actions.actionById('longer'), source: 'note', editable: true, scope: 'selection', text: forty, title: 'T' }).prompt), 'longer gets a word range')
  const parse = await server.ssrLoadModule('/src/lib/aiActions/parse.ts')
  assert.equal(parse.parseMarks('<result>{"marks":[{"quote":"Satz $\\mid P(A)$ gilt immer"}]}</result>', 'Satz $\\mid P(A)$ gilt immer').length, 1, 'single backslashes in JSON strings')

  // ---- desktop and Android carry the same prompts ----------------------------------
  const common = kotlinList('SYSTEM_COMMON')
  const edit = kotlinList('EDIT_RULES')
  const answer = kotlinList('ANSWER_RULES')
  const json = kotlinList('JSON_RULES')
  const system = (kind, def) => run(def).system
  assert.equal(system('edit', actions.actionById('fix')), [...common, ...edit].join('\n'), 'edit system prompt differs between desktop and Android')
  assert.equal(system('answer', actions.actionById('explain')), [...common, ...answer].join('\n'), 'answer system prompt differs between desktop and Android')
  assert.equal(system('json', actions.actionById('flashcards')), [...common, ...json].join('\n'), 'JSON system prompt differs between desktop and Android')
  // Every action Android has uses the very same task sentence as desktop (Android may have fewer actions).
  const androidTasks = [...kotlin.matchAll(/AiActDef\("([a-z]+)",[^\n]*\n\s+task = "((?:[^"\\]|\\.)*)"/gu)].map((item) => [item[1], unescapeKotlin(item[2])])
  assert.ok(androidTasks.length >= 10, 'could not read the Android actions')
  for (const [id, task] of androidTasks) assert.equal(task, actions.actionById(id)?.task, `Android task for ${id} differs from desktop`)
  console.log('AI prompts: ok')
} finally {
  await server.close()
}
