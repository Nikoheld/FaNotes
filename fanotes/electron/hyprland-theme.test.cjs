'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const theme = require('./hyprland-theme.cjs')

const FIXTURES = path.join(__dirname, 'fixtures', 'hyprland')
// Every folder goes when the tests end, also when one of them failed.
const folders = []
process.on('exit', () => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }) })
const tmp = () => {
  const folder = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-hypr-'))
  folders.push(folder)
  return folder
}
/** A temp HOME holding a copy of one fixture directory. */
function homeWith(name) {
  const home = tmp()
  fs.cpSync(path.join(FIXTURES, name), home, { recursive: true })
  return home
}
const noGtk = (command, args, options, callback) => callback(new Error('no gsettings'), '')
const options = (home, extra = {}) => ({ home, env: {}, platform: 'linux', execFile: noGtk, nativeTheme: { shouldUseDarkColors: true }, ...extra })
const hex = (color) => `#${[color.r, color.g, color.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`

test('colour formats: hash, rgb(), rgba(), decimal rgb, 0xAARRGGBB, garbage', () => {
  assert.equal(hex(theme.parseColor('#1a1b26')), '#1a1b26')
  assert.equal(hex(theme.parseColor('#abc')), '#aabbcc')
  assert.equal(hex(theme.parseColor('rgb(7aa2f7)')), '#7aa2f7')
  assert.equal(hex(theme.parseColor('rgba(33ccffee)')), '#33ccff')
  assert.equal(hex(theme.parseColor('rgba(10, 20, 30, 0.5)')), '#0a141e')
  assert.equal(hex(theme.parseColor('0xff112233')), '#112233')
  assert.equal(hex(theme.parseColor('"0x1a1b26"')), '#1a1b26')
  for (const bad of ['', 'red', 'rgb(300,0,0)', '#12', '#ggg', '0x123', 'rgba(zzzzzz)', 'x'.repeat(500), null, 42]) assert.equal(theme.parseColor(bad), null, String(bad))
})

test('Omarchy theme directory: colors.toml, name from theme.name, dark', async () => {
  const state = await theme.detect(options(homeWith('omarchy')))
  assert.equal(state.available, true)
  assert.equal(state.source.kind, 'omarchy')
  assert.equal(state.source.label, 'Omarchy – Tokyo Night')
  assert.equal(state.dark, true)
  assert.equal(state.vars['--bg'], '#1a1b26')
  assert.equal(state.vars['--accent'], '#7aa2f7')
})

test('Omarchy without colors.toml still works from alacritty.toml and waybar.css', async () => {
  const home = homeWith('omarchy')
  fs.rmSync(path.join(home, '.config/omarchy/current/theme/colors.toml'))
  const state = await theme.detect(options(home))
  assert.equal(state.source.kind, 'omarchy')
  assert.equal(state.vars['--bg'], '#1a1b26')
  fs.rmSync(path.join(home, '.config/omarchy/current/theme/alacritty.toml'))
  assert.equal((await theme.detect(options(home))).source.kind, 'omarchy')
})

test('matugen colors.conf ($primary, $surface, ...)', async () => {
  const state = await theme.detect(options(homeWith('matugen')))
  assert.equal(state.source.kind, 'matugen')
  assert.equal(state.vars['--bg'], '#141218')
  assert.equal(state.vars['--accent'], '#d0bcff')
})

test('pywal colors.json (light palette decides light)', async () => {
  const state = await theme.detect(options(homeWith('pywal')))
  assert.equal(state.source.kind, 'pywal')
  assert.equal(state.dark, false)
  assert.equal(state.vars['color-scheme'], 'light')
  assert.equal(state.vars['--bg'], '#fdf6e3')
  assert.equal(state.vars['--accent'], '#268bd2')
})

test('wallust colors.json is read like pywal', async () => {
  const home = tmp()
  fs.mkdirSync(path.join(home, '.cache/wallust'), { recursive: true })
  fs.copyFileSync(path.join(FIXTURES, 'pywal/.cache/wal/colors.json'), path.join(home, '.cache/wallust/colors.json'))
  assert.equal((await theme.detect(options(home))).source.kind, 'wallust')
})

test('hyprland.conf: source includes (home, relative, glob, cycle), gradient border, variables, rounding', async () => {
  const state = await theme.detect(options(homeWith('conf')))
  assert.equal(state.source.kind, 'hyprland-conf')
  assert.equal(state.vars['--accent'], '#33ccff')
  assert.equal(state.vars['--bg'], '#1e1e2e')
  assert.equal(state.vars['--radius'], '10px')
})

test('hyprland.conf: source depth is bounded and sources outside HOME are ignored', () => {
  const home = tmp()
  const hypr = path.join(home, '.config/hypr')
  fs.mkdirSync(hypr, { recursive: true })
  for (let i = 0; i < 12; i += 1) fs.writeFileSync(path.join(hypr, `${i}.conf`), `$deep${i} = rgb(0000${i.toString(16).padStart(2, '0')})\nsource = ${i + 1}.conf\n`)
  const outside = tmp()
  fs.writeFileSync(path.join(outside, 'x.conf'), '$leak = rgb(010203)\n')
  fs.writeFileSync(path.join(hypr, 'hyprland.conf'), `source = 0.conf\nsource = ${outside}/x.conf\n`)
  const reader = theme.createReader(home)
  const state = theme.parseHyprlangTree({ ...reader }, {}, path.join(hypr, 'hyprland.conf'))
  assert.ok('deep0' in state.vars)
  assert.ok(!('deep9' in state.vars), 'depth limit')
  assert.ok(!('leak' in state.vars), 'outside HOME')
})

test('Lua: inline colours in nested tables, gradient with colors table, rounding', async () => {
  const state = await theme.detect(options(homeWith('lua-inline')))
  assert.equal(state.source.kind, 'hyprland-lua')
  assert.equal(state.source.label, 'Hyprland (Lua)')
  assert.equal(state.vars['--accent'], '#cba6f7')
  assert.equal(state.vars['--radius'], '8px')
})

test('Lua: required colors module, ["col.active_border"] key, concatenation, nested module config', async () => {
  const home = homeWith('lua-module')
  const state = await theme.detect(options(home))
  assert.equal(state.source.kind, 'hyprland-lua')
  assert.equal(state.vars['--accent'], '#cba6f7')
  assert.equal(state.vars['--bg'], '#1e1e2e')
  assert.equal(state.vars['--radius'], '6px')
})

test('Lua: local tables, field and ["key"] references, assignment to table fields; nothing is executed', async () => {
  const state = await theme.detect(options(homeWith('lua-table')))
  assert.equal(state.vars['--accent'], '#89b4fa')
  assert.equal(state.vars['--bg'], '#11111b')
})

test('Lua: require cycles terminate and requires outside the config folder are ignored', async () => {
  const state = await theme.detect(options(homeWith('lua-cycle')))
  assert.equal(state.source.kind, 'hyprland-lua')
  assert.equal(state.vars['--accent'], '#ff8800')
})

test('Lua is preferred over hyprland.conf when both exist; conf is the fallback when Lua has no colours', async () => {
  const home = homeWith('conf')
  fs.copyFileSync(path.join(FIXTURES, 'lua-inline/.config/hypr/hyprland.lua'), path.join(home, '.config/hypr/hyprland.lua'))
  assert.equal((await theme.detect(options(home))).source.kind, 'hyprland-lua')
  fs.writeFileSync(path.join(home, '.config/hypr/hyprland.lua'), 'hl.config({ general = { gaps_in = 5 } })\n')
  assert.equal((await theme.detect(options(home))).source.kind, 'hyprland-conf')
})

test('Lua: never executes code and survives garbage, huge and hostile input', () => {
  const home = tmp()
  const hypr = path.join(home, '.config/hypr')
  fs.mkdirSync(hypr, { recursive: true })
  const marker = path.join(home, 'executed')
  const reader = () => theme.createReader(home)
  const run = (text) => {
    const file = path.join(hypr, 'hyprland.lua')
    fs.writeFileSync(file, text)
    return theme.extractLua(reader(), hypr, file, text)
  }
  run(`os.execute("touch ${marker}")\nio.open("${marker}", "w")\nlocal f = load("os.execute('touch ${marker}')")\nf()\nrequire("os").execute("touch ${marker}")`)
  assert.equal(fs.existsSync(marker), false)
  assert.doesNotThrow(() => run('\u0000\u0001{{{{ ((( "unterminated \n [[long'))
  assert.doesNotThrow(() => run('{'.repeat(100_000)))
  assert.doesNotThrow(() => run(`local a = ${'('.repeat(5000)}1${')'.repeat(5000)}`))
  assert.doesNotThrow(() => run(`x = "${'a'.repeat(400_000)}"`))
  assert.doesNotThrow(() => run('hl.config(' + '{ general = '.repeat(3000) + '1' + ' }'.repeat(3000) + ')'))
  assert.doesNotThrow(() => run(Buffer.from(Array.from({ length: 50_000 }, (_, i) => (i * 131) % 256)).toString('latin1')))
  const started = Date.now()
  run(`local t = {${'"#112233",'.repeat(40_000)}}\n` + 'a = b .. c\n'.repeat(20_000))
  assert.ok(Date.now() - started < 3000, 'bounded work')
})

test('hyprlang: garbage and huge input never throw and yield no colours', () => {
  for (const text of ['', '\u0000\u0000', '{{{}}}===', '$='.repeat(10_000), 'a = b\n'.repeat(100_000), '$x = ' + 'rgba('.repeat(5000), 'source = ' + '$a'.repeat(50_000)]) {
    assert.doesNotThrow(() => theme.parseHyprlang(text))
  }
  const state = theme.parseHyprlang('general {\n col.active_border = not a color\n}\n$foo = bar\n')
  assert.equal(state.activeBorder, null)
})

test('huge or binary files are capped / skipped by detection', async () => {
  const home = tmp()
  fs.mkdirSync(path.join(home, '.cache/wal'), { recursive: true })
  fs.writeFileSync(path.join(home, '.cache/wal/colors.json'), '{"special":{"background":"#000000"},"pad":"' + 'x'.repeat(2_000_000) + '"}')
  const state = await theme.detect(options(home))
  assert.equal(state.available, false)
  fs.mkdirSync(path.join(home, '.config/hypr'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config/hypr/hyprland.conf'), Buffer.alloc(3_000_000, 1))
  assert.equal((await theme.detect(options(home))).available, false)
})

test('availability: hidden without any signal; shown with HYPRLAND_INSTANCE_SIGNATURE using the GTK fallback; Linux only', async () => {
  const home = tmp()
  assert.equal((await theme.detect(options(home))).available, false)
  const dark = await theme.detect(options(home, {
    env: { HYPRLAND_INSTANCE_SIGNATURE: 'abc' },
    execFile: (c, args, o, cb) => cb(null, "'prefer-dark'\n"),
  }))
  assert.equal(dark.available, true)
  assert.equal(dark.source.kind, 'gtk')
  assert.equal(dark.dark, true)
  const light = await theme.detect(options(home, {
    env: { XDG_CURRENT_DESKTOP: 'Hyprland' },
    execFile: (c, args, o, cb) => cb(null, "'prefer-light'\n"),
  }))
  assert.equal(light.dark, false)
  assert.equal(light.vars['color-scheme'], 'light')
  const byName = await theme.detect(options(home, {
    env: { HYPRLAND_INSTANCE_SIGNATURE: 'x' },
    execFile: (c, args, o, cb) => cb(null, args.includes('gtk-theme') ? "'Adwaita-dark'\n" : "'default'\n"),
  }))
  assert.equal(byName.dark, true)
  assert.equal((await theme.detect(options(homeWith('pywal'), { platform: 'win32' }))).available, false)
})

test('source order: Omarchy beats matugen beats pywal beats the Hyprland config', async () => {
  const home = homeWith('conf')
  fs.cpSync(path.join(FIXTURES, 'pywal'), home, { recursive: true })
  assert.equal((await theme.detect(options(home))).source.kind, 'pywal')
  fs.cpSync(path.join(FIXTURES, 'matugen'), home, { recursive: true })
  assert.equal((await theme.detect(options(home))).source.kind, 'matugen')
  fs.cpSync(path.join(FIXTURES, 'omarchy'), home, { recursive: true })
  assert.equal((await theme.detect(options(home))).source.kind, 'omarchy')
})

// --- contrast ---------------------------------------------------------------------------------------------------

const rgb = (hexValue) => theme.parseColor(hexValue)
const SURFACES = ['--bg', '--bg-elevated', '--panel', '--panel-strong', '--panel-hover', '--panel-active']
function assertAA(vars, label) {
  for (const foreground of ['--text', '--text-soft', '--text-muted', '--danger', '--success', '--warning', '--accent-readable', '--accent-secondary-readable']) {
    for (const surface of SURFACES) {
      const ratio = theme.contrast(rgb(vars[foreground]), rgb(vars[surface]))
      assert.ok(ratio >= 4.5, `${label}: ${foreground} on ${surface} is ${ratio.toFixed(2)}:1`)
    }
  }
  assert.ok(theme.contrast(rgb(vars['--accent']), rgb(vars['--on-accent'] === '#ffffff' ? '#ffffff' : '#000000')) >= 3, `${label}: on-accent`)
}

test('contrast: every derived palette reaches WCAG AA, including hostile palettes', () => {
  const c = (value) => theme.parseColor(value)
  const palettes = {
    tokyo: { background: c('#1a1b26'), foreground: c('#a9b1d6'), accent: c('#7aa2f7') },
    solarizedLight: { background: c('#fdf6e3'), foreground: c('#93a1a1'), accent: c('#b58900') },
    sameColour: { background: c('#777777'), foreground: c('#777777'), accent: c('#777777') },
    midGrey: { background: c('#808080'), foreground: c('#8a8a8a'), accent: c('#909090'), danger: c('#808080'), success: c('#808080'), warning: c('#808080') },
    black: { background: c('#000000'), foreground: c('#000000'), accent: c('#000000') },
    white: { background: c('#ffffff'), foreground: c('#ffffff'), accent: c('#ffffff') },
    neon: { background: c('#ff00ff'), foreground: c('#00ff00'), accent: c('#ffff00'), muted: c('#ff00ff') },
    empty: {},
  }
  for (const [name, palette] of Object.entries(palettes)) {
    for (const hint of [true, false]) assertAA(theme.deriveTokens(palette, hint).vars, name)
  }
  let seed = 7
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  for (let i = 0; i < 300; i += 1) {
    const colour = () => ({ r: Math.floor(random() * 256), g: Math.floor(random() * 256), b: Math.floor(random() * 256) })
    assertAA(theme.deriveTokens({ background: colour(), foreground: colour(), accent: colour(), muted: colour(), danger: colour(), success: colour(), warning: colour() }).vars, `random ${i}`)
  }
})

test('panel colour: a source surface is used only when clearly distinct from the background (both probe cases)', () => {
  const c = (value) => theme.parseColor(value)
  const base = { background: c('#1a1b26'), foreground: c('#a9b1d6'), accent: c('#7aa2f7') }
  // Probe 1: the surface equals the background, so a panel from it would vanish: the derived mix is used.
  const same = theme.deriveTokens({ ...base, surface: c('#1a1b26') }).vars
  assert.notEqual(same['--panel'], same['--bg'], 'identical surface must not become the panel')
  assert.equal(same['--panel'], theme.deriveTokens(base).vars['--panel'], 'identical surface falls back to the derived mix')
  assertAA(same, 'surface equals background')
  // Probe 2: a clearly distinct surface is taken over as is.
  const distinct = theme.deriveTokens({ ...base, surface: c('#2a2e45') }).vars
  assert.equal(distinct['--panel'], '#2a2e45', 'distinct surface is used')
  assertAA(distinct, 'distinct surface')
  // Light palettes behave the same way.
  const light = { background: c('#faf4ed'), foreground: c('#575279'), accent: c('#b4637a') }
  const lightSame = theme.deriveTokens({ ...light, surface: c('#faf4ed') }).vars
  assert.notEqual(lightSame['--panel'], lightSame['--bg'])
  assertAA(lightSame, 'light surface equals background')
  assertAA(theme.deriveTokens({ ...light, surface: c('#e4dccf') }).vars, 'light distinct surface')
})

test('mapping: light or dark comes from the background luminance, rounding is clamped, no accent pass-through of garbage', () => {
  const c = (value) => theme.parseColor(value)
  assert.equal(theme.deriveTokens({ background: c('#fdf6e3') }).dark, false)
  assert.equal(theme.deriveTokens({ background: c('#1a1b26') }).dark, true)
  assert.equal(theme.deriveTokens({ rounding: 40 }, true).vars['--radius'], '16px')
  assert.equal(theme.deriveTokens({}, false).vars['color-scheme'], 'light')
  assert.equal(theme.deriveTokens({}, true, true).vars['color-scheme'], 'light', 'Omarchy light.mode marker')
})

// --- live reload ------------------------------------------------------------------------------------------------

const until = async (check, what, timeout = 6000) => {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
}

test('watcher: re-applies when the Omarchy theme directory is swapped (symlink swap, atomic rename)', async () => {
  const home = homeWith('omarchy')
  const current = path.join(home, '.config/omarchy/current')
  const events = []
  const watcher = theme.createWatcher({ ...options(home), debounceMs: 40 }, (state) => events.push(state))
  try {
    const first = await watcher.refresh()
    assert.equal(first.vars['--bg'], '#1a1b26')
    assert.equal(events.length, 1)
    // Omarchy writes a new theme into next-theme and renames it over `theme`.
    const next = path.join(current, 'next-theme')
    fs.mkdirSync(next)
    fs.writeFileSync(path.join(next, 'colors.toml'), 'background = "#fafafa"\nforeground = "#222222"\naccent = "#ff5500"\n')
    fs.rmSync(path.join(current, 'theme'), { recursive: true })
    fs.renameSync(next, path.join(current, 'theme'))
    fs.writeFileSync(path.join(current, 'theme.name'), 'rose-pine\n')
    await until(() => events.length >= 2 && events.at(-1).vars['--bg'] === '#fafafa', 'swap seen')
    assert.equal(events.at(-1).dark, false)
    assert.equal(events.at(-1).source.label, 'Omarchy – Rose Pine')
    // The new directory is watched too: a plain edit of the new files is seen as well.
    fs.writeFileSync(path.join(current, 'theme/colors.toml'), 'background = "#101010"\nforeground = "#eeeeee"\naccent = "#00aaff"\n')
    await until(() => events.at(-1).vars['--bg'] === '#101010', 'edit after swap seen')
    // A symlinked `theme` pointing at a theme folder that is swapped by re-pointing the link.
    const other = path.join(home, 'themes/other')
    fs.mkdirSync(other, { recursive: true })
    fs.writeFileSync(path.join(other, 'colors.toml'), 'background = "#202e20"\nforeground = "#e0f0e0"\naccent = "#66cc66"\n')
    fs.rmSync(path.join(current, 'theme'), { recursive: true })
    fs.symlinkSync(other, path.join(current, 'theme'))
    await until(() => events.at(-1).vars['--bg'] === '#202e20', 'symlink re-point seen')
    fs.writeFileSync(path.join(other, 'colors.toml'), 'background = "#303e30"\nforeground = "#e0f0e0"\naccent = "#66cc66"\n')
    await until(() => events.at(-1).vars['--bg'] === '#303e30', 'edit behind symlink seen')
  } finally { watcher.close() }
})

test('watcher: Lua colours module edits and a newly created source are picked up; no event without a change', async () => {
  const home = homeWith('lua-module')
  const events = []
  const watcher = theme.createWatcher({ ...options(home), debounceMs: 40 }, (state) => events.push(state))
  try {
    await watcher.refresh()
    assert.equal(events.at(-1).vars['--accent'], '#cba6f7')
    const count = events.length
    fs.writeFileSync(path.join(home, '.config/hypr/modules/colors.lua'), 'return { base = "#ffffff", text = "#111111", mauve = "#aa00aa" }\n')
    await until(() => events.at(-1).vars['--accent'] === '#aa00aa', 'lua module edit seen')
    assert.equal(events.at(-1).dark, false)
    // Touching an unrelated file does not emit.
    const settled = events.length
    fs.writeFileSync(path.join(home, '.config/hypr/modules/unrelated.txt'), 'x')
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(events.length, settled)
    assert.ok(settled > count)
  } finally { watcher.close() }
  const lateHome = tmp()
  fs.mkdirSync(path.join(lateHome, '.cache/wal'), { recursive: true })
  const late = []
  const second = theme.createWatcher({ ...options(lateHome, { env: { HYPRLAND_INSTANCE_SIGNATURE: '1' } }), debounceMs: 40 }, (state) => late.push(state))
  try {
    await second.refresh()
    assert.equal(late.at(-1).source.kind, 'gtk')
    fs.copyFileSync(path.join(FIXTURES, 'pywal/.cache/wal/colors.json'), path.join(lateHome, '.cache/wal/colors.json'))
    await until(() => late.at(-1).source.kind === 'pywal', 'new pywal file seen')
  } finally { second.close() }
})

test('watcher: a refresh during the first detection waits for it instead of reporting nothing', async () => {
  const home = homeWith('omarchy')
  const watcher = theme.createWatcher({ ...options(home), debounceMs: 40 }, () => {})
  try {
    const first = watcher.refresh()
    const second = watcher.refresh()
    const [a, b] = await Promise.all([first, second])
    assert.ok(a && b, 'both callers get the state')
    assert.equal(b.vars['--bg'], '#1a1b26')
  } finally { watcher.close() }
})

test('hyprlang: long whitespace lines parse in linear time and normal lines still parse (N1-S4)', () => {
  const started = Date.now()
  const evil = `${' '.repeat(60_000)}x`
  const hostile = `a${' '.repeat(50_000)}b\n${' '.repeat(50_000)}\n`
  const parsed = theme.parseHyprlang(`${evil}\n${hostile}$accent = rgb(112233)\ngeneral {\n  col.active_border = rgba(33ccffee)\n}\n`)
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`)
  assert.equal(parsed.vars.accent, 'rgb(112233)')
  assert.ok(parsed.activeBorder)
  // An 'a=b' line keeps splitting on the first '='.
  assert.equal(theme.parseHyprlang('$x = a=b').vars.x, 'a=b')
})
