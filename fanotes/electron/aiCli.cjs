'use strict'

// Subscription access through the vendors' OFFICIAL local command line tools.
//
// FaNotes never reads, copies or reuses the consumer login tokens of Claude, ChatGPT or Gemini. The user signs in to
// the vendor's own CLI (which keeps the login itself); FaNotes only starts that CLI, writes the prompt to its stdin and
// reads the answer. Flags were checked against each CLI's own `--help` (Claude Code 2.1, Codex CLI 0.174); the Gemini
// CLI follows its documented headless interface (`gemini -p`, `--output-format json`).
//
// Every argument is a fixed constant or a validated model id. The prompt travels over stdin and is never part of a
// command line or a shell string.
//
// Pictures, checked 2026-12-18 with Claude Code 2.1.353 and Codex CLI 0.178 against a local test server:
//   claude: `--input-format stream-json` takes a user message with an image block on stdin, like the Messages API.
//   codex:  `exec -i <file>` ("Optional image(s) to attach to the initial prompt").
//   gemini: none. `-p` has no option for a picture, and 0.74.1 finds an `@file` picture but then skips it ("not explicitly
//           requested"): the model would answer without it. A picture for this provider is refused with `notVision`.
// Other tools, checked 2026-12-25 against a local test server with a probe MCP server in each CLI's user settings: all
// three CLIs started it and offered its tools to the model. Every run now leaves the user's MCP servers out:
//   claude: `--strict-mcp-config` without `--mcp-config` (2.1.358).
//   codex:  0.180 has no flag for it, `-c mcp_servers={}` is merged and changes nothing, and `--ignore-user-config` would
//           also drop the model and the provider the user set. Each server is switched off by name (`codex mcp list`), and
//           so are plugins and apps (connectors), which bring servers of their own.
//   gemini: `--allowed-mcp-server-names` with a name no server has (0.74.1).
// The picture file lives in the private temp folder of the run, which is removed afterwards.
//
// Trust, checked 2026-12-18 with Gemini CLI 0.74.1: headless runs end with exit code 55 unless the working folder is
// trusted. GEMINI_CLI_TRUST_WORKSPACE=true (what `--skip-trust` sets) trusts it for this one process and writes nothing to
// the user's settings; older versions ignore the variable, while an unknown flag could stop them. A trusted run also reads
// `.gemini/.env` and `.env` from every parent folder, so the run folder must not lie below a shared folder such as /tmp.

const { spawn: nodeSpawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { AiError } = require('./aiErrors.mjs')
const { parseImage } = require('./aiProviders.mjs')

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 180_000
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/u

/** Provider id -> CLI description. `login` is what the "Anmelden" button starts in a terminal. */
const CLI_PROVIDERS = Object.freeze({
  claudecli: {
    label: 'Claude Code', binary: 'claude', login: ['auth', 'login'],
    install: 'npm install -g @anthropic-ai/claude-code',
    docs: 'https://docs.claude.com/en/docs/claude-code',
  },
  codexcli: {
    label: 'OpenAI Codex', binary: 'codex', login: ['login'],
    install: 'npm install -g @openai/codex',
    docs: 'https://developers.openai.com/codex/cli',
  },
  geminicli: {
    label: 'Gemini CLI', binary: 'gemini', login: [],
    install: 'npm install -g @google/gemini-cli',
    docs: 'https://github.com/google-gemini/gemini-cli',
  },
})
/** CLIs that take pictures in a headless run. */
const PICTURE_CLIS = new Set(['claudecli', 'codexcli'])
const readsPictures = (provider) => PICTURE_CLIS.has(provider)
const isCliProvider = (provider) => Object.hasOwn(CLI_PROVIDERS, provider)

/** API keys in the environment would make the CLI bill an API account instead of the subscription. */
const STRIPPED_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']
const cleanEnv = (env) => Object.fromEntries(Object.entries(env).filter(([key]) => !STRIPPED_ENV.includes(key)))

const defaultDeps = () => ({
  env: process.env,
  platform: process.platform,
  home: os.homedir(),
  spawn: nodeSpawn,
  exists: (file) => { try { return fs.statSync(file).isFile() } catch { return false } },
  readdir: (dir) => { try { return fs.readdirSync(dir) } catch { return [] } },
  tmpdir: os.tmpdir(),
})
const withDeps = (deps) => ({ ...defaultDeps(), ...(deps ?? {}) })

/** PATH plus the places the vendors' installers and npm put the binaries (a desktop launcher often has a short PATH). */
function searchDirectories(deps) {
  const { env, platform, home, readdir } = deps
  const sep = platform === 'win32' ? ';' : ':'
  const join = platform === 'win32' ? path.win32.join : path.posix.join
  const fromPath = String(env.PATH ?? env.Path ?? '').split(sep).filter(Boolean)
  const extra = platform === 'win32'
    ? [
      env.APPDATA && join(env.APPDATA, 'npm'),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'claude'),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
      env.ProgramFiles && join(env.ProgramFiles, 'nodejs'),
      join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.bun', 'bin'), join(home, 'scoop', 'shims'),
    ]
    : [
      join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), join(home, '.claude', 'local'), join(home, '.bun', 'bin'),
      join(home, '.volta', 'bin'), join(home, '.cargo', 'bin'), '/usr/local/bin', '/usr/bin', '/opt/homebrew/bin', '/snap/bin',
      ...readdir(join(home, '.nvm', 'versions', 'node')).map((version) => join(home, '.nvm', 'versions', 'node', version, 'bin')),
    ]
  return [...new Set([...fromPath, ...extra.filter(Boolean)])]
}

/** Absolute path of the CLI for a provider id, or null when it is not installed. */
function findCli(provider, rawDeps) {
  if (!isCliProvider(provider)) return null
  const deps = withDeps(rawDeps)
  const join = deps.platform === 'win32' ? path.win32.join : path.posix.join
  const names = deps.platform === 'win32'
    ? ['.exe', '.cmd', '.bat'].map((extension) => `${CLI_PROVIDERS[provider].binary}${extension}`)
    : [CLI_PROVIDERS[provider].binary]
  for (const directory of searchDirectories(deps)) {
    for (const name of names) {
      const candidate = join(directory, name)
      if (deps.exists(candidate)) return candidate
    }
  }
  return null
}

const isWindowsShim = (file, platform) => platform === 'win32' && /\.(?:cmd|bat)$/iu.test(file)
/** A shim needs cmd.exe. Every argument is a constant or a validated id, so nothing user-controlled reaches the shell. */
const quoteForCmd = (value) => (value === '' || /[\s"&|<>^()]/u.test(value) ? `"${value.replaceAll('"', '')}"` : value)

function startProcess(file, args, options, deps) {
  if (isWindowsShim(file, deps.platform)) {
    return deps.spawn(quoteForCmd(file), args.map(quoteForCmd), { ...options, shell: true, windowsHide: true })
  }
  return deps.spawn(file, args, { ...options, shell: false, windowsHide: true })
}

function killProcess(child, deps) {
  if (!child || child.killed || child.exitCode !== null) return
  try {
    if (deps.platform === 'win32' && child.pid) deps.spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
    else child.kill('SIGKILL')
  } catch { /* already gone */ }
}

/**
 * Runs a process, writes `stdin`, collects stdout/stderr. Rejects with AiError('cliMissing' | 'timeout' | 'cancelled').
 * Resolves { code, stdout, stderr }.
 */
function runProcess(file, args, { stdin = '', cwd, env = {}, signal, timeoutMs = DEFAULT_TIMEOUT_MS, provider = '' } = {}, rawDeps) {
  const deps = withDeps(rawDeps)
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new AiError('cancelled', provider)); return }
    let settled = false
    let child
    const finish = (action) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); action() }
    const onAbort = () => { killProcess(child, deps); finish(() => reject(new AiError('cancelled', provider))) }
    const timer = setTimeout(() => { killProcess(child, deps); finish(() => reject(new AiError('timeout', provider))) }, timeoutMs)
    try {
      child = startProcess(file, args, { cwd, env: { ...cleanEnv(deps.env), ...env }, stdio: ['pipe', 'pipe', 'pipe'] }, deps)
    } catch (error) {
      finish(() => reject(error?.code === 'ENOENT' ? new AiError('cliMissing', provider) : new AiError('cliFailed', provider)))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const out = []
    const err = []
    let size = 0
    const collect = (target) => (chunk) => {
      size += chunk.length
      if (size > MAX_OUTPUT_BYTES) { killProcess(child, deps); finish(() => reject(new AiError('tooBig', provider))); return }
      target.push(chunk)
    }
    child.stdout?.on('data', collect(out))
    child.stderr?.on('data', collect(err))
    child.on('error', (error) => finish(() => reject(error?.code === 'ENOENT' ? new AiError('cliMissing', provider) : new AiError('cliFailed', provider))))
    child.on('close', (code) => finish(() => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })))
    child.stdin?.on('error', () => {})
    try { child.stdin?.end(stdin) } catch { /* the close handler reports it */ }
  })
}

const GEMINI_UNTRUSTED_EXIT = 55

/** Maps CLI output text to the shared error codes. */
function classifyCliFailure(text, provider, exitCode = null) {
  const value = String(text ?? '').toLowerCase()
  if (provider === 'geminicli' && (exitCode === GEMINI_UNTRUSTED_EXIT || value.includes('not running in a trusted directory'))) return new AiError('cliUntrusted', provider)
  if (/not logged in|please (?:run )?.*log ?in|\/login|login required|sign in|not authenticated|authentication (?:required|failed|error)|invalid api key|unauthori[sz]ed|\b401\b|credentials|oauth token (?:has )?expired|run `?codex login|failed to (?:log ?in|authenticate)/u.test(value)) return new AiError('cliLoggedOut', provider)
  if (/rate[ _-]?limit|usage limit|too many requests|\b429\b|quota|limit reached|resource_exhausted/u.test(value)) return new AiError('rateLimit', provider)
  if (/overloaded|\b5\d\d\b|service unavailable|internal server error|bad gateway/u.test(value)) return new AiError('serverError', provider)
  if (/enotfound|econnrefused|econnreset|etimedout|network|getaddrinfo|fetch failed|unable to connect/u.test(value)) return new AiError('unreachable', provider)
  return new AiError('cliFailed', provider)
}

const safeModel = (model) => (typeof model === 'string' && model !== 'default' && MODEL_PATTERN.test(model) ? model : '')

/** Text for stdin: the CLIs take one prompt, so system and user turns become labelled sections. */
function promptFromMessages(messages) {
  const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
  const turns = messages.filter((message) => message.role !== 'system')
  const body = turns.length === 1 && turns[0].role === 'user' ? turns[0].content : turns.map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}:\n${message.content}`).join('\n\n')
  return system ? `<instructions>\n${system}\n</instructions>\n\n${body}` : body
}

/** The `result` event of a stream-json run (one JSON document per line). */
function claudeStreamResult(stdout) {
  for (const line of stdout.split('\n').reverse()) {
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event?.type === 'result') return event
  }
  return null
}

/** Stdin for Claude Code with pictures: one user message of the Messages API. */
const claudeImageInput = (prompt, images) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: [
  ...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })),
  { type: 'text', text: prompt },
] } })}\n`

/** Per-CLI command line and output parser. No tools, no session on disk, read-only. `imageFiles` are names inside the run's own folder. */
function commandFor(provider, model, outputFile, imageFiles = [], switches = []) {
  const chosen = safeModel(model)
  if (provider === 'claudecli') {
    return {
      args: ['-p', ...(imageFiles.length ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json']), '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', ...(chosen ? ['--model', chosen] : [])],
      parse: ({ stdout }) => {
        const data = imageFiles.length ? claudeStreamResult(stdout) : JSON.parse(stdout)
        if (data?.is_error) return { error: String(data.result ?? '') }
        return { text: typeof data?.result === 'string' ? data.result : '', usage: data?.usage }
      },
    }
  }
  if (provider === 'codexcli') {
    return {
      args: ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--color', 'never', '-c', 'features.shell_tool=false', ...switches.flatMap((entry) => ['-c', entry]), ...(chosen ? ['-m', chosen] : []), ...imageFiles.flatMap((file) => ['-i', file]), '-o', outputFile, '-'],
      parse: () => ({ text: fs.readFileSync(outputFile, 'utf8') }),
    }
  }
  return {
    // The instruction is a constant: the real prompt is appended from stdin by the CLI.
    args: ['-p', 'Follow the instructions given on stdin.', '--output-format', 'json', '--allowed-mcp-server-names', 'fanotes-none', ...(chosen ? ['-m', chosen] : [])],
    parse: ({ stdout }) => {
      const data = JSON.parse(stdout.slice(stdout.indexOf('{')))
      if (data?.error) return { error: String(data.error?.message ?? data.error) }
      return { text: typeof data?.response === 'string' ? data.response : '' }
    },
  }
}

/**
 * The `-c` values that keep the user's own MCP servers, plugins and apps out of a Codex run. Codex refuses to start on
 * a feature name it does not know, so both lists come from the installed version itself; one that gives no list has none.
 */
async function codexSwitches(file, options, deps) {
  const ask = (args) => runProcess(file, args, { ...options, timeoutMs: 12_000, provider: 'codexcli' }, deps).then((result) => (result.code === 0 ? result.stdout : ''), (error) => { if (error?.code === 'cancelled') throw error; return '' })
  const [servers, features] = await Promise.all([ask(['mcp', 'list', '--json']), ask(['features', 'list'])])
  let names = []
  try { names = JSON.parse(servers).map((server) => server?.name) } catch { /* no list */ }
  return [
    // Codex starts no server with another kind of name.
    ...names.filter((name) => /^[\w-]+$/u.test(name)).map((name) => `mcp_servers.${name}.enabled=false`),
    ...['plugins', 'apps'].filter((name) => new RegExp(`^${name}\\s`, 'mu').test(features)).map((name) => `features.${name}=false`),
  ]
}

const RUN_PREFIX = 'fanotes-cli-'
const STALE_RUN_MS = 24 * 60 * 60 * 1000

/** True when `dir` lies inside `home` and no other account can write to a folder from `dir` up to `home`. */
function isPrivateInHome(dir, home, platform) {
  try {
    const top = fs.realpathSync(home)
    let current = fs.realpathSync(dir)
    const inside = path.relative(top, current)
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return false
    for (;;) {
      if (platform !== 'win32' && (fs.statSync(current).mode & 0o002)) return false
      if (current === top) return true
      current = path.dirname(current)
    }
  } catch { return false }
}

/**
 * The run's own empty folder (0700, removed after the run) and the extra environment. The Gemini CLI gets a folder in the
 * user's home and is told to trust it for this process only. Without a private place it runs in the temp folder untrusted.
 */
function makeRunFolder(provider, deps) {
  const inTemp = () => fs.mkdtempSync(path.join(deps.tmpdir, RUN_PREFIX))
  if (provider !== 'geminicli') return { workDir: inTemp(), env: {} }
  // The CLI restarts itself as a child process, which would go on after cancel or a timeout ended the first one.
  const env = { GEMINI_CLI_NO_RELAUNCH: 'true' }
  let base = deps.tmpdir
  if (!isPrivateInHome(base, deps.home, deps.platform)) {
    base = path.join(deps.home, '.cache', 'fanotes-cli')
    try { fs.mkdirSync(base, { recursive: true, mode: 0o700 }) } catch { /* not private then */ }
    if (!isPrivateInHome(base, deps.home, deps.platform)) return { workDir: inTemp(), env }
    // Nothing else empties this folder: remove what a crashed run left behind.
    try {
      for (const name of fs.readdirSync(base)) {
        const old = path.join(base, name)
        if (name.startsWith(RUN_PREFIX) && Date.now() - fs.statSync(old).mtimeMs > STALE_RUN_MS) fs.rmSync(old, { recursive: true, force: true })
      }
    } catch { /* tried again at the next run */ }
  }
  return { workDir: fs.mkdtempSync(path.join(base, RUN_PREFIX)), env: { ...env, GEMINI_CLI_TRUST_WORKSPACE: 'true' } }
}

/**
 * One chat turn through the CLI. Returns the same shape as providers.chat.
 * `request.messages` follow the shared chat format, pictures included.
 */
async function chatWithCli(connection, request, hooks = {}, rawDeps) {
  const deps = withDeps(rawDeps)
  const provider = connection.provider
  if (!isCliProvider(provider)) throw new AiError('cliFailed', provider)
  // Never send the question without its picture.
  if (!readsPictures(provider) && request.messages.some((message) => message.images?.length)) throw new AiError('notVision', provider)
  const file = findCli(provider, deps)
  if (!file) throw new AiError('cliMissing', provider)
  const { workDir, env } = makeRunFolder(provider, deps)
  try {
    const images = request.messages.flatMap((message) => (Array.isArray(message.images) ? message.images : [])).map(parseImage)
    const imageFiles = images.map((image, index) => `picture-${index + 1}.${image.mediaType === 'image/jpeg' ? 'jpg' : image.mediaType.slice(6)}`)
    if (provider !== 'claudecli') images.forEach((image, index) => fs.writeFileSync(path.join(workDir, imageFiles[index]), Buffer.from(image.data, 'base64'), { mode: 0o600 }))
    const switches = provider === 'codexcli' ? await codexSwitches(file, { cwd: workDir, env, signal: hooks.signal }, deps) : []
    const command = commandFor(provider, connection.model, path.join(workDir, 'answer.txt'), imageFiles, switches)
    const prompt = promptFromMessages(request.messages)
    hooks.onStatus?.('generating')
    const result = await runProcess(file, command.args, { stdin: images.length && provider === 'claudecli' ? claudeImageInput(prompt, images) : prompt, cwd: workDir, env, signal: hooks.signal, timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS, provider }, deps)
    let parsed
    try { parsed = result.code === 0 ? command.parse(result) : null } catch { parsed = null }
    if (!parsed || parsed.error !== undefined) throw classifyCliFailure(`${parsed?.error ?? ''}\n${result.stderr}\n${result.stdout.slice(0, 2000)}`, provider, result.code)
    const text = parsed.text.trim()
    if (!text) throw new AiError('empty', provider)
    hooks.onText?.(text)
    return { text, stats: { inputTokens: parsed.usage?.input_tokens, outputTokens: parsed.usage?.output_tokens }, finishReason: 'stop', truncated: false }
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }) } catch { /* temp dir swept later */ }
  }
}

/** { installed, path, loggedIn: true | false | null (unknown) } without reading any credential. */
async function cliStatus(provider, rawDeps) {
  const deps = withDeps(rawDeps)
  const spec = CLI_PROVIDERS[provider]
  if (!spec) return { installed: false, path: '', loggedIn: false, label: '', install: '' }
  const base = { label: spec.label, install: spec.install, docs: spec.docs }
  const file = findCli(provider, deps)
  if (!file) return { ...base, installed: false, path: '', loggedIn: false }
  const run = (args) => runProcess(file, args, { cwd: deps.tmpdir, timeoutMs: 12_000, provider }, deps)
  try {
    if (provider === 'claudecli') {
      const result = await run(['auth', 'status', '--json'])
      let loggedIn = false
      try { loggedIn = JSON.parse(result.stdout)?.loggedIn === true } catch { loggedIn = false }
      return { ...base, installed: true, path: file, loggedIn }
    }
    if (provider === 'codexcli') {
      const result = await run(['login', 'status'])
      return { ...base, installed: true, path: file, loggedIn: result.code === 0 }
    }
    // The Gemini CLI has no status command: only the presence of its own login file is checked, never its content.
    const join = deps.platform === 'win32' ? path.win32.join : path.posix.join
    const loggedIn = deps.exists(join(deps.home, '.gemini', 'oauth_creds.json'))
    return { ...base, installed: true, path: file, loggedIn }
  } catch {
    return { ...base, installed: true, path: file, loggedIn: null }
  }
}

const LINUX_TERMINALS = [
  ['x-terminal-emulator', ['-e']], ['gnome-terminal', ['--']], ['konsole', ['-e']], ['xfce4-terminal', ['-x']],
  ['kitty', []], ['alacritty', ['-e']], ['xterm', ['-e']],
]

/**
 * Opens the CLI's own login in a terminal window. The terminal stays open until Enter so the user can read the result.
 * Resolves { started: true } or { started: false, reason }.
 */
async function startCliLogin(provider, rawDeps) {
  const deps = withDeps(rawDeps)
  const spec = CLI_PROVIDERS[provider]
  const file = spec ? findCli(provider, deps) : null
  if (!spec) return { started: false, reason: 'unknown' }
  if (!file) return { started: false, reason: 'missing' }
  const detached = { detached: true, stdio: 'ignore' }
  if (deps.platform === 'win32') {
    const command = [quoteForCmd(file), ...spec.login.map(quoteForCmd)].join(' ')
    const child = deps.spawn('cmd.exe', ['/d', '/c', 'start', '"FaNotes"', 'cmd.exe', '/k', command], { ...detached, windowsHide: false, windowsVerbatimArguments: true })
    child.on?.('error', () => {})
    child.unref?.()
    return { started: true }
  }
  const script = '"$@"; printf "\\n\\nEnter drücken, um das Fenster zu schließen …"; read -r _'
  for (const [terminal, prefix] of LINUX_TERMINALS) {
    const dirs = searchDirectories(deps)
    const join = path.posix.join
    if (!dirs.some((dir) => deps.exists(join(dir, terminal)))) continue
    const child = deps.spawn(terminal, [...prefix, 'sh', '-c', script, 'fanotes-login', file, ...spec.login], detached)
    child.on?.('error', () => {})
    child.unref?.()
    return { started: true }
  }
  return { started: false, reason: 'noTerminal' }
}

module.exports = {
  CLI_PROVIDERS, MODEL_PATTERN, chatWithCli, classifyCliFailure, cliStatus, commandFor, findCli, isCliProvider, promptFromMessages, readsPictures, runProcess, searchDirectories, startCliLogin,
}
