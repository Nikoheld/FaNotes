'use strict'

// "Desktop (Hyprland)" colour scheme: finds the palette a Hyprland user themed the desktop with and derives the
// FaNotes colour tokens from it. Everything here only READS small text files and parses them statically. No config
// content is ever executed (not as shell, not as Lua); anything that is not a colour is ignored.
//
// Sources, best first:
//   1. Omarchy     ~/.config/omarchy/current/theme/ (colors.toml, alacritty.toml, hyprland.conf, waybar.css)
//   2. matugen     ~/.config/hypr/colors.conf and friends ($primary, $surface, ... variables)
//   3. pywal       ~/.cache/wal/colors.json            wallust  ~/.cache/wallust/colors.json
//   4. Hyprland    ~/.config/hypr/hyprland.lua (Lua config, 0.55+, preferred when present) or hyprland.conf,
//                  following source = / require() / dofile() includes inside the home folder (bounded)
//   5. GTK / OS    gsettings color-scheme / gtk-theme and Electron's nativeTheme: light or dark only

const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const MAX_FILE_BYTES = 256 * 1024
const MAX_FILES = 40
const MAX_DEPTH = 5
const MAX_LUA_TOKENS = 60_000
const MAX_LUA_STEPS = 250_000

// ---------------------------------------------------------------------------------------------------------------
// Colours

const clamp255 = (value) => Math.max(0, Math.min(255, Math.round(value)))
const toHex = ({ r, g, b }) => `#${[r, g, b].map((channel) => clamp255(channel).toString(16).padStart(2, '0')).join('')}`
const HEX = /^[0-9a-f]+$/iu

/** Parses #rgb, #rrggbb, #rrggbbaa, rgb(rrggbb), rgba(rrggbbaa), rgb(r,g,b), rgba(r,g,b,a), 0xAARRGGBB and 0xRRGGBB. */
function parseColor(input) {
  if (typeof input !== 'string' || input.length > 80) return null
  const text = input.trim().replace(/^["']|["']$/gu, '').trim()
  let match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(text)
  if (match) {
    const hex = match[1].length === 3 ? [...match[1]].map((c) => c + c).join('') : match[1]
    return fromHex6(hex.slice(0, 6))
  }
  match = /^0x([0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(text)
  if (match) return fromHex6(match[1].slice(-6))
  match = /^rgba?\(\s*([0-9a-f]{6}|[0-9a-f]{8})\s*\)$/iu.exec(text)
  if (match && HEX.test(match[1])) return fromHex6(match[1].slice(0, 6))
  match = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+%?\s*)?\)$/iu.exec(text)
  if (match) {
    const [r, g, b] = [match[1], match[2], match[3]].map(Number)
    if (r > 255 || g > 255 || b > 255) return null
    return { r, g, b }
  }
  return null
}
function fromHex6(hex) {
  return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) }
}
/** First colour found in a hyprlang value like "rgba(33ccffee) rgba(00ff99ee) 45deg" (gradient). */
function firstColorIn(value) {
  if (typeof value !== 'string') return null
  const direct = parseColor(value)
  if (direct) return direct
  const found = /(?:rgba?\([^)]{1,60}\)|#[0-9a-f]{3,8}\b|0x[0-9a-f]{6,8}\b)/iu.exec(value)
  return found ? parseColor(found[0]) : null
}

const channel = (value) => {
  const c = value / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
const contrast = (a, b) => {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
const mix = (a, b, amount) => ({
  r: a.r + (b.r - a.r) * amount, g: a.g + (b.g - a.g) * amount, b: a.b + (b.b - a.b) * amount,
})
const WHITE = { r: 255, g: 255, b: 255 }
const BLACK = { r: 0, g: 0, b: 0 }

/** Moves `color` towards white (dark UI) or black (light UI) until it reaches `min` contrast on every surface. */
function ensureContrast(color, surfaces, min, dark) {
  const passes = (candidate) => surfaces.every((surface) => contrast(candidate, surface) >= min)
  if (passes(color)) return color
  const target = dark ? WHITE : BLACK
  for (let step = 1; step <= 40; step += 1) {
    const candidate = mix(color, target, step / 40)
    if (passes(candidate)) return candidate
  }
  return target
}

// ---------------------------------------------------------------------------------------------------------------
// Safe file access

function createReader(home) {
  let realHome
  try { realHome = fs.realpathSync(home) } catch { realHome = path.resolve(home) }
  const files = new Set()
  const dirs = new Set()
  let budget = MAX_FILES
  const roots = [realHome]
  const inside = (real, root) => real === root || real.startsWith(root + path.sep)
  return {
    /** The user's own config folder may be a symlink to a dotfiles repo elsewhere: that target counts as inside. */
    allow(dir) { try { const real = fs.realpathSync(dir); if (!roots.includes(real)) roots.push(real) } catch { /* missing */ } },
    realHome,
    files,
    dirs,
    /** Text of a regular file below `root` (default: home), or null. Records the file and its directories for watching. */
    read(file, root) {
      try {
        const lexical = path.resolve(file)
        dirs.add(path.dirname(lexical))
        if (budget <= 0) return null
        const real = fs.realpathSync(lexical)
        dirs.add(path.dirname(real))
        if (!(root ? inside(real, root) : roots.some((entry) => inside(real, entry)))) return null
        const stat = fs.statSync(real)
        if (!stat.isFile()) return null
        budget -= 1
        files.add(lexical)
        const fd = fs.openSync(real, 'r')
        try {
          const buffer = Buffer.alloc(Math.min(stat.size, MAX_FILE_BYTES))
          const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0)
          const text = buffer.toString('utf8', 0, bytes)
          return text.includes('\u0000') ? null : text
        } finally { fs.closeSync(fd) }
      } catch { return null }
    },
    realpath(file) { try { return fs.realpathSync(file) } catch { return null } },
    isInside: inside,
    listDir(dir) { try { return fs.readdirSync(dir).slice(0, 500) } catch { return [] } },
    watchDir(dir) { dirs.add(path.resolve(dir)) },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Hyprlang (hyprland.conf, matugen colors.conf, Omarchy hyprland.conf)

function expandHome(value, home, env) {
  return value
    .replace(/^~(?=\/|$)/u, home)
    .replace(/\$\{?HOME\}?/gu, home)
    .replace(/\$\{?XDG_CONFIG_HOME\}?/gu, env.XDG_CONFIG_HOME || path.join(home, '.config'))
}

/** Resolves `$name` references in a hyprlang value (bounded). */
function resolveVars(value, vars) {
  let out = value
  for (let round = 0; round < 4 && out.includes('$'); round += 1) {
    out = out.replace(/\$([a-z_][\w-]*)/giu, (whole, name) => (name in vars ? vars[name] : whole))
  }
  return out
}

const MAX_LINE_CHARS = 2000

/** Parses hyprlang text into variables, border colours, rounding and source lines. Never throws. */
function parseHyprlang(text, into = { vars: {}, activeBorder: null, inactiveBorder: null, rounding: null, sources: [] }) {
  const lines = String(text).slice(0, MAX_FILE_BYTES).split(/\r?\n/u)
  const section = []
  for (const raw of lines.slice(0, 5000)) {
    if (raw.length > MAX_LINE_CHARS) continue
    const line = raw.replace(/(^|\s)#(?![0-9a-f]{3,8}\b).*$/iu, '$1').trim()
    if (!line) continue
    let match = /^([\w:.-]+)\s*\{$/u.exec(line)
    if (match) { section.push(match[1]); continue }
    if (line === '}') { section.pop(); continue }
    // A linear split on the first '=' (a regex with lazy groups is quadratic on long runs of whitespace).
    const equals = line.indexOf('=')
    if (equals <= 0) continue
    const key = line.slice(0, equals).trim()
    const value = line.slice(equals + 1).trim()
    if (!key) continue
    if (key.startsWith('$')) {
      const name = key.slice(1)
      if (/^[\w-]{1,48}$/u.test(name)) into.vars[name] = resolveVars(value, into.vars).slice(0, 200)
    } else if (key === 'source') {
      if (into.sources.length < 64) into.sources.push(value.slice(0, 400))
    } else {
      const full = [...section, key].join(':')
      if (/(^|[:.])col\.active_border$/u.test(full) || full.endsWith('col.active_border')) {
        into.activeBorder = firstColorIn(resolveVars(value, into.vars)) || into.activeBorder
      } else if (full.endsWith('col.inactive_border')) {
        into.inactiveBorder = firstColorIn(resolveVars(value, into.vars)) || into.inactiveBorder
      } else if (/(^|:)decoration:rounding$/u.test(full) || (section.at(-1) === 'decoration' && key === 'rounding')) {
        const rounding = Number(value)
        if (Number.isFinite(rounding) && rounding >= 0 && rounding <= 64) into.rounding = rounding
      }
    }
  }
  return into
}

/** Parses a hyprlang file and the files it `source`s (inside home, bounded depth, no cycles). */
function parseHyprlangTree(reader, env, file, state = { vars: {}, activeBorder: null, inactiveBorder: null, rounding: null, sources: [] }, depth = 0, seen = new Set()) {
  const real = reader.realpath(file)
  if (!real || seen.has(real) || depth > MAX_DEPTH) return state
  seen.add(real)
  const text = reader.read(file)
  if (text === null) return state
  const local = { vars: state.vars, activeBorder: state.activeBorder, inactiveBorder: state.inactiveBorder, rounding: state.rounding, sources: [] }
  parseHyprlang(text, local)
  Object.assign(state, { activeBorder: local.activeBorder, inactiveBorder: local.inactiveBorder, rounding: local.rounding })
  for (const raw of local.sources) {
    const expanded = expandHome(resolveVars(raw, state.vars), reader.realHome, env)
    const target = path.isAbsolute(expanded) ? expanded : path.join(path.dirname(file), expanded)
    for (const candidate of expandGlob(reader, target)) parseHyprlangTree(reader, env, candidate, state, depth + 1, seen)
  }
  return state
}

/** Only `*` in the last path segment, at most 16 matches. */
function expandGlob(reader, target) {
  const base = path.basename(target)
  if (!base.includes('*')) return [target]
  const dir = path.dirname(target)
  if (dir.includes('*')) return []
  reader.watchDir(dir)
  const pattern = new RegExp(`^${base.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '[^/]*')}$`, 'u')
  return reader.listDir(dir).filter((name) => pattern.test(name)).sort().slice(0, 16).map((name) => path.join(dir, name))
}

// Variable names common palettes use. First match wins.
const NAME_GROUPS = {
  background: ['background', 'bg', 'base', 'surface', 'surface_dim', 'crust', 'bg0', 'bg_dim'],
  surface: ['surface_container', 'surface_container_low', 'mantle', 'surface0', 'bg1', 'surface_variant', 'bg_alt'],
  foreground: ['on_background', 'on_surface', 'foreground', 'fg', 'text', 'fg0'],
  muted: ['on_surface_variant', 'subtext0', 'subtext1', 'comment', 'overlay2', 'fg_dim'],
  accent: ['primary', 'accent', 'mauve', 'lavender', 'blue', 'color4', 'secondary'],
  border: ['outline_variant', 'outline', 'surface1', 'border', 'overlay0'],
  danger: ['error', 'red', 'color1'],
  success: ['green', 'color2'],
  warning: ['yellow', 'peach', 'color3'],
}
function paletteFromNamed(named) {
  const lower = {}
  for (const [name, value] of Object.entries(named)) lower[name.toLowerCase().replace(/-/gu, '_')] = value
  const palette = {}
  for (const [slot, names] of Object.entries(NAME_GROUPS)) {
    for (const name of names) {
      const color = lower[name] ? firstColorIn(lower[name]) : null
      if (color) { palette[slot] = color; break }
    }
  }
  return palette
}
function namedColorsOf(vars) {
  const named = {}
  for (const [name, value] of Object.entries(vars)) if (firstColorIn(value)) named[name] = value
  return named
}

// ---------------------------------------------------------------------------------------------------------------
// TOML-ish (Omarchy colors.toml, alacritty.toml) and CSS (waybar.css)

/** `key = "#rrggbb"` lines grouped by `[section]`. Not a TOML parser: only colour assignments are kept. */
function parseColorToml(text) {
  const result = {}
  let section = ''
  for (const raw of String(text).slice(0, MAX_FILE_BYTES).split(/\r?\n/u).slice(0, 2000)) {
    const line = raw.replace(/\s#.*$/u, '').trim()
    const header = /^\[([\w.-]{1,64})\]$/u.exec(line)
    if (header) { section = header[1]; continue }
    const match = /^([\w.-]{1,48})\s*=\s*["']?([^"'\s]{3,16})["']?$/u.exec(line)
    if (match && parseColor(match[2])) result[section ? `${section}.${match[1]}` : match[1]] = match[2]
  }
  return result
}
function parseWaybarCss(text) {
  const result = {}
  const pattern = /@define-color\s+([\w-]{1,48})\s+([^;]{1,40});/gu
  let match
  let count = 0
  while ((match = pattern.exec(String(text).slice(0, MAX_FILE_BYTES))) && count < 400) {
    count += 1
    if (parseColor(match[2])) result[match[1]] = match[2].trim()
  }
  return result
}

function prettyThemeName(raw) {
  const clean = String(raw).replace(/[^\p{L}\p{N}\s_.-]/gu, '').trim().slice(0, 48)
  return clean.split(/[-_\s]+/u).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ')
}

// ---------------------------------------------------------------------------------------------------------------
// Sources

function detectOmarchy(reader, home) {
  const root = path.join(home, '.config', 'omarchy', 'current')
  reader.allow(path.join(home, '.config', 'omarchy'))
  reader.watchDir(path.join(home, '.config', 'omarchy'))
  reader.watchDir(root)
  const themeDir = path.join(root, 'theme')
  reader.watchDir(themeDir)
  const toml = parseColorToml(reader.read(path.join(themeDir, 'colors.toml')) ?? '')
  const alacritty = parseColorToml(reader.read(path.join(themeDir, 'alacritty.toml')) ?? '')
  const waybar = parseWaybarCss(reader.read(path.join(themeDir, 'waybar.css')) ?? '')
  const hypr = parseHyprlang(reader.read(path.join(themeDir, 'hyprland.conf')) ?? '')
  const pick = (...values) => { for (const value of values) { const color = value ? firstColorIn(value) : null; if (color) return color } return null }
  const palette = {
    background: pick(toml.background, alacritty['colors.primary.background'], waybar.background),
    foreground: pick(toml.foreground, alacritty['colors.primary.foreground'], waybar.foreground),
    accent: pick(toml.accent, hypr.vars.activeBorderColor, hypr.vars.activeBorder, waybar.accent, toml.color4, alacritty['colors.normal.blue']),
    danger: pick(toml.color1, alacritty['colors.normal.red']),
    success: pick(toml.color2, alacritty['colors.normal.green']),
    warning: pick(toml.color3, alacritty['colors.normal.yellow']),
    border: pick(hypr.vars.inactiveBorderColor, toml.color8, alacritty['colors.bright.black']),
    secondary: pick(toml.color5, alacritty['colors.normal.magenta']),
  }
  if (!palette.background || !palette.foreground) return null
  const lightMarker = reader.read(path.join(themeDir, 'light.mode')) !== null
  const rawName = (reader.read(path.join(root, 'theme.name')) ?? '').trim().split(/\r?\n/u)[0]
  const name = rawName ? prettyThemeName(rawName) : prettyThemeName(path.basename(reader.realpath(themeDir) ?? themeDir))
  const label = name && name.toLowerCase() !== 'theme' ? `Omarchy – ${name}` : 'Omarchy'
  return { kind: 'omarchy', label, palette: stripNull(palette), lightHint: lightMarker ? true : null }
}

const MATUGEN_FILES = [
  ['.config', 'hypr', 'colors.conf'],
  ['.config', 'hypr', 'matugen.conf'],
  ['.config', 'hypr', 'matugen-colors.conf'],
  ['.config', 'hypr', 'hyprland', 'colors.conf'],
  ['.config', 'hypr', 'themes', 'colors.conf'],
  ['.config', 'hypr', 'conf', 'colors.conf'],
  ['.config', 'hypr', 'colors', 'matugen.conf'],
  ['.cache', 'matugen', 'colors.conf'],
  ['.local', 'state', 'quickshell', 'user', 'generated', 'hypr', 'colors.conf'],
]
function detectMatugen(reader, home, env) {
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config')
  const candidates = [...MATUGEN_FILES.map((parts) => path.join(home, ...parts))]
  if (configHome !== path.join(home, '.config')) candidates.unshift(path.join(configHome, 'hypr', 'colors.conf'))
  for (const file of candidates) {
    reader.watchDir(path.dirname(file))
    const text = reader.read(file)
    if (text === null) continue
    const parsed = parseHyprlang(text)
    const named = namedColorsOf(parsed.vars)
    const palette = paletteFromNamed(named)
    // A colors.conf from matugen defines Material You roles; a plain Hyprland file with only $mod etc. does not count.
    const material = ['primary', 'surface', 'on_surface', 'background', 'on_background', 'surface_container'].filter((key) => key in named).length
    if (material < 3 || !palette.background) continue
    return { kind: 'matugen', label: 'matugen', palette: stripNull(palette), lightHint: null }
  }
  return null
}

function detectPywal(reader, home, env) {
  const cacheHome = env.XDG_CACHE_HOME || path.join(home, '.cache')
  for (const [kind, label, dir] of [['pywal', 'pywal', 'wal'], ['wallust', 'wallust', 'wallust']]) {
    const file = path.join(cacheHome, dir, 'colors.json')
    reader.watchDir(path.dirname(file))
    const text = reader.read(file)
    if (text === null) continue
    let json
    try { json = JSON.parse(text) } catch { continue }
    if (!json || typeof json !== 'object') continue
    const special = json.special && typeof json.special === 'object' ? json.special : json
    const colors = json.colors && typeof json.colors === 'object' ? json.colors : json
    const get = (object, key) => (typeof object[key] === 'string' ? parseColor(object[key]) : null)
    const palette = stripNull({
      background: get(special, 'background') ?? get(colors, 'color0'),
      foreground: get(special, 'foreground') ?? get(colors, 'color7'),
      accent: get(colors, 'color4') ?? get(colors, 'color2'),
      danger: get(colors, 'color1'),
      success: get(colors, 'color2'),
      warning: get(colors, 'color3'),
      secondary: get(colors, 'color5'),
      border: get(colors, 'color8'),
    })
    if (palette.background && palette.foreground) return { kind, label, palette, lightHint: null }
  }
  return null
}

function detectHyprland(reader, home, env) {
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config')
  const dirs = [...new Set([path.join(configHome, 'hypr'), path.join(home, '.config', 'hypr')])]
  for (const dir of dirs) {
    reader.watchDir(dir)
    reader.allow(dir)
    // Hyprland 0.55+ loads hyprland.lua instead of hyprland.conf when the Lua file exists.
    const lua = path.join(dir, 'hyprland.lua')
    const luaText = reader.read(lua)
    if (luaText !== null) {
      const result = extractLua(reader, dir, lua, luaText)
      const palette = hyprPalette(result.named, result.activeBorder, result.inactiveBorder, result.rounding)
      if (palette) return { kind: 'hyprland-lua', label: 'Hyprland (Lua)', palette, lightHint: null }
    }
    const conf = path.join(dir, 'hyprland.conf')
    if (reader.read(conf) !== null) {
      const state = parseHyprlangTree(reader, env, conf)
      const palette = hyprPalette(namedColorsOf(state.vars), state.activeBorder, state.inactiveBorder, state.rounding)
      if (palette) return { kind: 'hyprland-conf', label: 'Hyprland', palette, lightHint: null }
    }
  }
  return null
}
function hyprPalette(named, activeBorder, inactiveBorder, rounding) {
  const palette = paletteFromNamed(named)
  if (activeBorder) palette.accent = activeBorder
  if (inactiveBorder) palette.border = inactiveBorder
  if (typeof rounding === 'number') palette.rounding = rounding
  // A Hyprland config alone has no background: it needs at least one colour to say something about the theme.
  return palette.accent || palette.background || palette.foreground ? stripNull(palette) : null
}

function stripNull(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== null && value !== undefined))
}

function runGsettings(execFileFn, args) {
  return new Promise((resolve) => {
    try {
      execFileFn('gsettings', args, { timeout: 1500, windowsHide: true, maxBuffer: 4096, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => {
        resolve(error ? '' : String(stdout).trim().replace(/^'|'$/gu, '').toLowerCase().slice(0, 120))
      })
    } catch { resolve('') }
  })
}
async function detectGtk(options) {
  const execFileFn = options.execFile || execFile
  const scheme = await runGsettings(execFileFn, ['get', 'org.gnome.desktop.interface', 'color-scheme'])
  if (scheme === 'prefer-dark') return { dark: true, how: 'gsettings' }
  if (scheme === 'prefer-light') return { dark: false, how: 'gsettings' }
  const theme = await runGsettings(execFileFn, ['get', 'org.gnome.desktop.interface', 'gtk-theme'])
  if (theme) return { dark: /dark|noir|black|night/u.test(theme), how: 'gsettings' }
  const native = options.nativeTheme
  return { dark: native ? Boolean(native.shouldUseDarkColors) : true, how: 'system' }
}

// ---------------------------------------------------------------------------------------------------------------
// Lua (static extraction only): a tiny tokenizer plus an expression evaluator for literals, tables, names, field
// access, `..`, `or`, require()/dofile()/loadfile() of modules inside the Hyprland config folder. Calls to anything
// else evaluate to "unknown" and are skipped. The code is never run.

function tokenizeLua(source) {
  const text = String(source).slice(0, MAX_FILE_BYTES)
  const tokens = []
  let i = 0
  const length = text.length
  while (i < length && tokens.length < MAX_LUA_TOKENS) {
    const ch = text[i]
    if (/\s/u.test(ch)) { i += 1; continue }
    if (ch === '-' && text[i + 1] === '-') {
      const long = /^--\[(=*)\[/u.exec(text.slice(i, i + 40))
      if (long) {
        const end = text.indexOf(`]${long[1]}]`, i)
        i = end < 0 ? length : end + long[1].length + 2
      } else {
        const end = text.indexOf('\n', i)
        i = end < 0 ? length : end + 1
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      let value = ''
      i += 1
      while (i < length && text[i] !== ch && text[i] !== '\n') {
        if (text[i] === '\\' && i + 1 < length) {
          const next = text[i + 1]
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next
          i += 2
        } else { value += text[i]; i += 1 }
      }
      i += 1
      tokens.push({ t: 's', v: value.slice(0, 400) })
      continue
    }
    const long = ch === '[' ? /^\[(=*)\[/u.exec(text.slice(i, i + 20)) : null
    if (long) {
      const end = text.indexOf(`]${long[1]}]`, i + long[0].length)
      const body = text.slice(i + long[0].length, end < 0 ? length : end)
      tokens.push({ t: 's', v: body.slice(0, 400) })
      i = end < 0 ? length : end + long[1].length + 2
      continue
    }
    const number = /^(?:0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?)/u.exec(text.slice(i, i + 40))
    if (number && /\d/u.test(ch)) { tokens.push({ t: 'n', v: Number(number[0]), raw: number[0] }); i += number[0].length; continue }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(text.slice(i, i + 80))
    if (name) { tokens.push({ t: 'w', v: name[0] }); i += name[0].length; continue }
    const three = text.slice(i, i + 3)
    const two = text.slice(i, i + 2)
    const punct = three === '...' ? three : ['..', '==', '~=', '<=', '>=', '::'].includes(two) ? two : ch
    tokens.push({ t: 'p', v: punct })
    i += punct.length
  }
  return tokens
}

const UNKNOWN = Symbol('unknown')
class LuaTable {
  constructor() { this.map = new Map(); this.list = [] }
}

function extractLua(reader, hyprDir, entryFile, entryText) {
  const config = new LuaTable()
  const named = {}
  const modules = new Map()
  const loading = new Set()
  let steps = 0
  let filesLoaded = 0
  const realHyprDir = reader.realpath(hyprDir) ?? path.resolve(hyprDir)
  const home = reader.realHome

  const record = (name, value) => {
    if (typeof value === 'string' && firstColorIn(value) && parseColor(value)) named[name] = value
  }
  const isColorLeaf = (value) => typeof value === 'string' && parseColor(value) !== null

  // Registers every colour-valued leaf of a table under its own key name (colors.primary -> "primary").
  const harvest = (table, depth = 0) => {
    if (!(table instanceof LuaTable) || depth > 6) return
    for (const [key, value] of table.map) {
      if (isColorLeaf(value)) record(String(key), value)
      else if (value instanceof LuaTable) harvest(value, depth + 1)
    }
  }

  const loadModule = (spec, fromFile, kind) => {
    if (typeof spec !== 'string' || spec.length > 300 || spec.includes('\u0000')) return UNKNOWN
    const candidates = []
    if (kind === 'require') {
      const rel = spec.replace(/\./gu, '/')
      const plain = spec.includes('/') ? spec : rel
      for (const base of [hyprDir, path.dirname(fromFile)]) {
        candidates.push(path.join(base, `${plain}.lua`), path.join(base, plain, 'init.lua'))
      }
    } else {
      const expanded = spec.startsWith('~/') ? path.join(home, spec.slice(2)) : spec
      candidates.push(path.isAbsolute(expanded) ? expanded : path.join(path.dirname(fromFile), expanded))
    }
    for (const candidate of candidates) {
      const real = reader.realpath(candidate)
      // Modules must live inside the Hyprland config folder: nothing outside is read.
      if (!real || !reader.isInside(real, realHyprDir)) continue
      if (modules.has(real)) return modules.get(real)
      if (loading.has(real) || filesLoaded >= MAX_FILES) return UNKNOWN
      const text = reader.read(candidate, realHyprDir)
      if (text === null) continue
      filesLoaded += 1
      loading.add(real)
      const result = runChunk(text, candidate)
      loading.delete(real)
      modules.set(real, result)
      return result
    }
    return UNKNOWN
  }

  function runChunk(text, file) {
    const tokens = tokenizeLua(text)
    const scope = new Map()
    let pos = 0
    let returned = UNKNOWN

    const peek = (offset = 0) => tokens[pos + offset]
    const isP = (value, offset = 0) => peek(offset)?.t === 'p' && peek(offset).v === value
    const isW = (value, offset = 0) => peek(offset)?.t === 'w' && peek(offset).v === value

    // Skips one balanced bracket group starting at the opening token at `pos`.
    const skipGroup = () => {
      const open = peek()?.v
      const close = open === '(' ? ')' : open === '{' ? '}' : ']'
      let depth = 0
      while (pos < tokens.length) {
        const token = tokens[pos]
        if (token.t === 'p') {
          if (token.v === open) depth += 1
          else if (token.v === close) { depth -= 1; if (depth === 0) { pos += 1; return } }
        }
        pos += 1
      }
    }

    const parseTable = (depth) => {
      const table = new LuaTable()
      pos += 1 // {
      while (pos < tokens.length && !isP('}')) {
        if (++steps > MAX_LUA_STEPS) return table
        const before = pos
        if (isP('[')) {
          pos += 1
          const key = parseExpr(depth + 1)
          if (isP(']')) pos += 1
          if (isP('=')) { pos += 1; table.map.set(typeof key === 'string' || typeof key === 'number' ? key : Symbol('k'), parseExpr(depth + 1)) }
        } else if (peek()?.t === 'w' && isP('=', 1) && !isP('==', 1)) {
          const key = peek().v
          pos += 2
          table.map.set(key, parseExpr(depth + 1))
        } else {
          const value = parseExpr(depth + 1)
          table.list.push(value)
          table.map.set(table.list.length, value)
        }
        if (isP(',') || isP(';')) pos += 1
        if (pos === before) pos += 1
      }
      pos += 1 // }
      return table
    }

    const field = (base, key) => {
      if (base instanceof LuaTable) return base.map.has(key) ? base.map.get(key) : UNKNOWN
      return UNKNOWN
    }

    const parsePrimary = (depth) => {
      const token = peek()
      if (!token || depth > 24 || ++steps > MAX_LUA_STEPS) { pos += 1; return UNKNOWN }
      let value = UNKNOWN
      if (token.t === 's') { pos += 1; value = token.v }
      else if (token.t === 'n') { pos += 1; value = token.v }
      else if (token.t === 'p' && token.v === '{') value = parseTable(depth)
      else if (token.t === 'p' && token.v === '(') { pos += 1; value = parseExpr(depth + 1); if (isP(')')) pos += 1 }
      else if (token.t === 'w') {
        pos += 1
        const name = token.v
        if (name === 'true' || name === 'false' || name === 'nil') value = name === 'true' ? true : UNKNOWN
        else if ((name === 'require' || name === 'dofile' || name === 'loadfile') && (isP('(') || peek()?.t === 's')) {
          let spec = UNKNOWN
          if (isP('(')) { pos += 1; spec = parseExpr(depth + 1); while (pos < tokens.length && !isP(')')) pos += 1; pos += 1 }
          else { spec = peek().v; pos += 1 }
          const module = loadModule(spec, file, name === 'require' ? 'require' : 'file')
          value = name === 'loadfile' ? { chunk: module } : module
        } else if (name === 'pcall' && isP('(')) {
          // pcall(dofile, "x") / pcall(require, "x"): the second return value is the module.
          const save = pos
          pos += 1
          const fn = peek()
          if (fn?.t === 'w' && ['dofile', 'require'].includes(fn.v) && isP(',', 1)) {
            pos += 2
            const spec = parseExpr(depth + 1)
            while (pos < tokens.length && !isP(')')) pos += 1
            pos += 1
            value = loadModule(spec, file, fn.v === 'require' ? 'require' : 'file')
          } else { pos = save; skipGroup() }
        } else if (name === 'os' && isP('.') && isW('getenv', 1) && isP('(', 2)) {
          pos += 3
          const variable = parseExpr(depth + 1)
          while (pos < tokens.length && !isP(')')) pos += 1
          pos += 1
          value = variable === 'HOME' ? home : UNKNOWN
        } else value = scope.has(name) ? scope.get(name) : UNKNOWN
      } else { pos += 1; return UNKNOWN }
      // Postfix: .name  ["key"]  [n]  call(...)
      for (;;) {
        if (isP('.') && peek(1)?.t === 'w') { value = field(value, peek(1).v); pos += 2 }
        else if (isP('[') && !isP('[', 1)) {
          pos += 1
          const key = parseExpr(depth + 1)
          if (isP(']')) pos += 1
          value = typeof key === 'string' || typeof key === 'number' ? field(value, key) : UNKNOWN
        } else if (isP('(')) {
          const chunk = value && typeof value === 'object' && 'chunk' in value && !(value instanceof LuaTable) ? value.chunk : UNKNOWN
          skipGroup()
          value = chunk
        } else if (isP(':') && peek(1)?.t === 'w') { pos += 2; if (isP('(')) skipGroup(); value = UNKNOWN }
        else break
      }
      return value
    }

    const parseExpr = (depth = 0) => {
      let left = parsePrimary(depth)
      for (;;) {
        if (isP('..')) {
          pos += 1
          const right = parsePrimary(depth)
          left = (typeof left === 'string' || typeof left === 'number') && (typeof right === 'string' || typeof right === 'number') ? `${left}${right}`.slice(0, 400) : UNKNOWN
        } else if (isW('or')) {
          pos += 1
          const right = parsePrimary(depth)
          left = left === UNKNOWN || left === false ? right : left
        } else if (isW('and')) {
          pos += 1
          const right = parsePrimary(depth)
          left = left === UNKNOWN ? UNKNOWN : right
        } else if (peek()?.t === 'p' && ['+', '-', '*', '/', '%', '^', '==', '~=', '<', '>', '<=', '>='].includes(peek().v)) {
          pos += 1
          parsePrimary(depth)
          left = UNKNOWN
        } else break
      }
      return left
    }

    const assignPath = (names, value) => {
      let target = scope.get(names[0])
      if (names.length === 1) { scope.set(names[0], value); return }
      if (!(target instanceof LuaTable)) { target = new LuaTable(); scope.set(names[0], target) }
      for (const key of names.slice(1, -1)) {
        let next = target.map.get(key)
        if (!(next instanceof LuaTable)) { next = new LuaTable(); target.map.set(key, next) }
        target = next
      }
      target.map.set(names.at(-1), value)
    }

    // Flat statement scan: assignments, local declarations, return and hl.config(...) calls anywhere in the file.
    while (pos < tokens.length && steps < MAX_LUA_STEPS) {
      steps += 1
      const token = peek()
      if (token.t === 'w' && token.v === 'local' && peek(1)?.t === 'w' && isP('=', 2)) {
        const name = peek(1).v
        pos += 3
        const value = parseExpr()
        scope.set(name, value)
        if (value instanceof LuaTable) harvest(value)
        else record(name, value)
      } else if (token.t === 'w' && token.v === 'local' && isW('function', 1)) {
        pos += 2
      } else if (token.t === 'w' && token.v === 'return' && returned === UNKNOWN) {
        pos += 1
        returned = parseExpr()
        harvest(returned)
      } else if (token.t === 'w' && token.v === 'hl' && isP('.', 1) && isW('config', 2) && isP('(', 3)) {
        pos += 4
        const value = parseExpr()
        if (value instanceof LuaTable) mergeInto(config, value)
        while (pos < tokens.length && !isP(')') && !isP('}')) pos += 1
      } else if (token.t === 'w' && ['require', 'dofile', 'loadfile', 'pcall'].includes(token.v) && (isP('(', 1) || peek(1)?.t === 's')) {
        parseExpr()
      } else if (token.t === 'w' && !['local', 'function', 'if', 'then', 'else', 'elseif', 'end', 'for', 'while', 'do', 'repeat', 'until', 'in', 'not', 'and', 'or', 'return'].includes(token.v)) {
        // name(.field | ["key"])* = expr
        const save = pos
        const names = [token.v]
        pos += 1
        let ok = true
        while (ok) {
          if (isP('.') && peek(1)?.t === 'w') { names.push(peek(1).v); pos += 2 }
          else if (isP('[') && peek(1)?.t === 's' && isP(']', 2)) { names.push(peek(1).v); pos += 3 }
          else break
        }
        if (isP('=') && !isP('==')) {
          pos += 1
          const value = parseExpr()
          assignPath(names, value)
          if (value instanceof LuaTable) harvest(value)
          else record(names.at(-1), value)
        } else { pos = save + 1 }
      } else pos += 1
    }
    return returned
  }

  runChunk(entryText, entryFile)

  const flat = new Map()
  const flatten = (table, prefix, depth) => {
    if (depth > 8) return
    for (const [key, value] of table.map) {
      if (typeof key === 'symbol') continue
      const full = prefix ? `${prefix}.${key}` : String(key)
      if (value instanceof LuaTable) flatten(value, full, depth + 1)
      else flat.set(full, value)
    }
  }
  flatten(config, '', 0)
  const colorOf = (suffix) => {
    for (const [key, value] of flat) {
      if (key === suffix || key.endsWith(`.${suffix}`)) {
        const color = firstColorIn(value)
        if (color) return color
      }
    }
    // Gradients: { colors = { "a", "b" }, angle = 45 } flatten to col.active_border.colors.1 and so on.
    for (const [key, value] of flat) {
      if (key.includes(`${suffix}.colors.`) || key.includes(`${suffix}.1`)) {
        const color = firstColorIn(value)
        if (color) return color
      }
    }
    return null
  }
  const rounding = flat.get('decoration.rounding')
  return {
    named,
    activeBorder: colorOf('col.active_border'),
    inactiveBorder: colorOf('col.inactive_border'),
    rounding: typeof rounding === 'number' && rounding >= 0 && rounding <= 64 ? rounding : null,
  }
}
function mergeInto(target, source) {
  for (const [key, value] of source.map) {
    if (value instanceof LuaTable && target.map.get(key) instanceof LuaTable) mergeInto(target.map.get(key), value)
    else target.map.set(key, value)
  }
  for (const value of source.list) target.list.push(value)
}

// ---------------------------------------------------------------------------------------------------------------
// Mapping: palette -> FaNotes tokens

const FALLBACK = {
  dark: { background: '#191919', foreground: '#ededec', accent: '#2a6f97' },
  light: { background: '#ffffff', foreground: '#37352f', accent: '#2a6f97' },
}
const css = (color, alpha) => (alpha === undefined ? toHex(color) : `rgba(${clamp255(color.r)}, ${clamp255(color.g)}, ${clamp255(color.b)}, ${alpha})`)

/**
 * `palette`: { background, foreground, accent, surface?, muted?, border?, danger?, success?, warning?, secondary?, rounding? }
 * (colours are {r,g,b}). `darkHint` decides when the palette has no background. Returns CSS variables and `dark`.
 */
function deriveTokens(palette, darkHint = true, lightHint = null) {
  const hasBackground = Boolean(palette.background)
  const dark = hasBackground ? luminance(palette.background) < 0.179 : (lightHint === true ? false : darkHint)
  const base = FALLBACK[dark ? 'dark' : 'light']
  let bg = palette.background ?? parseColor(base.background)
  // Text needs the opposite pole of the background; a source foreground of the wrong polarity is replaced.
  let fg = palette.foreground ?? parseColor(base.foreground)
  const pole = dark ? WHITE : BLACK
  const surfacesOf = (background) => {
    const elevated = mix(background, pole, dark ? 0.035 : 0.03)
    // The source surface only helps when it is clearly distinct from the background (a panel identical to it would
    // vanish) yet not so far off that it fights the text; otherwise the derived mix is used.
    const panelColor = palette.surface && contrast(palette.surface, background) >= 1.08 && contrast(palette.surface, background) < 3 ? palette.surface : mix(background, pole, dark ? 0.05 : 0.04)
    return [background, elevated, panelColor, mix(background, pole, dark ? 0.11 : 0.09), mix(background, pole, dark ? 0.16 : 0.13), mix(background, pole, dark ? 0.21 : 0.18)]
  }
  // A mid-tone background cannot hold AA text on its hover/active shades: nudge it away from the text pole.
  // Deliberately only to 5.5:1, not to the 7:1 text target below: more would repaint palettes that are readable
  // already, and at the worst mid-tone the text is the pole colour itself (about 5.5:1, still above AA).
  for (let step = 0; step < 60 && surfacesOf(bg).some((surface) => contrast(pole, surface) < 5.5); step += 1) {
    bg = mix(bg, dark ? BLACK : WHITE, 0.04)
  }
  if (contrast(fg, bg) < 3) fg = pole
  const surfaces = surfacesOf(bg)
  const [, bgElevated, panel, panelStrong, panelHover, panelActive] = surfaces
  const text = ensureContrast(fg, surfaces, 7, dark)
  const textSoft = ensureContrast(mix(text, bg, 0.18), surfaces, 5.5, dark)
  const mutedSource = palette.muted ?? mix(text, bg, 0.34)
  const textMuted = ensureContrast(mutedSource, surfaces, 4.8, dark)
  const accent = palette.accent ?? parseColor(base.accent)
  const accentReadable = ensureContrast(accent, surfaces, 5, dark)
  const secondary = palette.secondary ?? mix(text, bg, 0.5)
  const secondaryReadable = ensureContrast(secondary, surfaces, 4.8, dark)
  const onAccent = contrast(WHITE, accent) >= contrast(BLACK, accent) ? '#ffffff' : '#000000'
  const danger = ensureContrast(palette.danger ?? parseColor(dark ? '#ff8d90' : '#b42334'), surfaces, 4.8, dark)
  const success = ensureContrast(palette.success ?? parseColor(dark ? '#5dcc78' : '#17693c'), surfaces, 4.8, dark)
  const warning = ensureContrast(palette.warning ?? parseColor(dark ? '#e7b34a' : '#7a4e0c'), surfaces, 4.8, dark)
  const onDanger = contrast(WHITE, danger) >= contrast(BLACK, danger) ? '#ffffff' : '#000000'
  const vars = {
    '--accent': toHex(accent),
    '--accent-rgb': `${clamp255(accent.r)}, ${clamp255(accent.g)}, ${clamp255(accent.b)}`,
    '--accent-secondary': toHex(secondary),
    '--accent-readable': toHex(accentReadable),
    '--accent-secondary-readable': toHex(secondaryReadable),
    '--on-accent': onAccent,
    '--on-danger': onDanger,
    '--bg': toHex(bg),
    '--bg-elevated': toHex(bgElevated),
    '--panel': toHex(panel),
    '--panel-strong': toHex(panelStrong),
    '--panel-hover': toHex(panelHover),
    '--panel-active': toHex(panelActive),
    '--border': css(text, dark ? 0.1 : 0.12),
    '--border-strong': css(text, dark ? 0.18 : 0.2),
    '--text': toHex(text),
    '--text-soft': toHex(textSoft),
    '--text-muted': toHex(textMuted),
    '--danger': toHex(danger),
    '--success': toHex(success),
    '--warning': toHex(warning),
    '--shadow': dark ? '0 16px 48px rgba(0, 0, 0, .34)' : '0 12px 40px rgba(20, 24, 32, .12)',
    'color-scheme': dark ? 'dark' : 'light',
  }
  if (typeof palette.rounding === 'number') {
    const rounding = Math.max(0, Math.min(16, Math.round(palette.rounding)))
    vars['--radius'] = `${rounding}px`
    vars['--radius-lg'] = `${Math.min(24, Math.round(rounding * 1.5))}px`
  }
  return {
    vars,
    dark,
    windowBackground: toHex(bg),
    preview: { background: toHex(bg), surface: toHex(panelStrong), accent: toHex(accent), text: toHex(text) },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Detection and watching

async function detect(options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? require('node:os').homedir()
  const platform = options.platform ?? process.platform
  const empty = { available: false, source: null, dark: true, vars: null, windowBackground: null, preview: null, signature: '' }
  if (platform !== 'linux') return empty
  const reader = createReader(home)
  const detectors = [
    () => detectOmarchy(reader, home),
    () => detectMatugen(reader, home, env),
    () => detectPywal(reader, home, env),
    () => detectHyprland(reader, home, env),
  ]
  let found = null
  for (const run of detectors) {
    try { found = run() } catch { found = null }
    if (found) break
  }
  const desktop = `${env.XDG_CURRENT_DESKTOP ?? ''}:${env.XDG_SESSION_DESKTOP ?? ''}`.toLowerCase()
  const inHyprland = Boolean(env.HYPRLAND_INSTANCE_SIGNATURE) || desktop.includes('hyprland')
  const gtk = await detectGtk(options)
  const watchDirs = [...reader.dirs]
  if (!found && !inHyprland) return { ...empty, watchDirs }
  const darkHint = gtk.dark
  const palette = found?.palette ?? {}
  const derived = deriveTokens(palette, darkHint, found?.lightHint ?? null)
  const source = found
    ? { kind: found.kind, label: found.label }
    : { kind: 'gtk', label: gtk.dark ? 'GTK (dunkel)' : 'GTK (hell)' }
  const state = {
    available: true,
    source,
    dark: derived.dark,
    vars: derived.vars,
    windowBackground: derived.windowBackground,
    preview: derived.preview,
  }
  state.signature = JSON.stringify([source, derived.vars])
  return { ...state, watchDirs }
}

/**
 * Watches the directories involved (so symlink swaps and atomic replacements are seen), debounced. Re-arms all
 * watchers after every refresh because a replaced directory (Omarchy swaps `current/theme`) is a new inode.
 */
function createWatcher(options, onChange) {
  const debounceMs = options.debounceMs ?? 150
  let watchers = []
  let timer = null
  let closed = false
  let last = null
  let running = false
  let again = false
  let inflight = null

  const closeWatchers = () => { for (const watcher of watchers) { try { watcher.close() } catch { /* gone */ } } watchers = [] }
  const arm = (dirs) => {
    closeWatchers()
    for (const dir of dirs ?? []) {
      try {
        const watcher = fs.watch(dir, { persistent: false }, schedule)
        watcher.on('error', () => { try { watcher.close() } catch { /* gone */ } if (!closed) setTimeout(schedule, 1000).unref?.() })
        watchers.push(watcher)
      } catch { /* the directory does not exist (yet) */ }
    }
  }
  const refresh = async () => {
    if (closed) return last
    // A call during the first detection waits for it: returning `last` (still null) would report "unavailable".
    if (running) { again = true; return inflight ?? last }
    running = true
    let finish
    inflight = new Promise((resolve) => { finish = resolve })
    try {
      const state = await detect(options)
      if (closed) return last
      arm(state.watchDirs)
      const { watchDirs, ...publicState } = state
      if (!last || last.signature !== publicState.signature || last.available !== publicState.available) {
        last = publicState
        onChange?.(publicState)
      } else last = publicState
    } finally {
      running = false
      inflight = null
      if (again && !closed) { again = false; schedule() }
      finish(last)
    }
    return last
  }
  function schedule() {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => { void refresh() }, debounceMs)
    timer.unref?.()
  }
  return {
    refresh,
    current: () => last,
    close() { closed = true; clearTimeout(timer); closeWatchers() },
  }
}

module.exports = {
  parseColor,
  contrast,
  luminance,
  parseHyprlang,
  parseHyprlangTree,
  parseColorToml,
  parseWaybarCss,
  tokenizeLua,
  extractLua,
  deriveTokens,
  detect,
  createWatcher,
  createReader,
}
