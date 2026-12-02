'use strict'

const fs = require('node:fs')
const path = require('node:path')

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8')
const themeNames = ['dark', 'light', 'midnight', 'forest', 'aurora', 'sepia', 'snow', 'oled']
const foregrounds = ['text', 'text-soft', 'text-muted', 'danger', 'success', 'warning', 'accent-readable', 'accent-secondary-readable']
const backgrounds = ['bg', 'bg-elevated', 'panel', 'panel-strong']

function variablesFrom(block) {
  return Object.fromEntries([...block.matchAll(/--([\w-]+)\s*:\s*(#[\da-f]{3,8})\s*;/gi)].map((match) => [match[1], match[2]]))
}

function blockFor(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // The selector may head a list (".app-shell.theme-light, body.app-theme-light {"); a plain match used to miss
  // those blocks and silently test the dark defaults for every theme.
  return css.match(new RegExp(`(?:^|\\n)${escaped}\\s*(?:,[^{}]*)?\\{([^}]+)\\}`))?.[1] ?? ''
}

function rgb(value) {
  const raw = value.replace('#', '')
  const hex = raw.length === 3 ? raw.split('').map((part) => `${part}${part}`).join('') : raw.slice(0, 6)
  return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
}

function luminance(value) {
  const channels = rgb(value).map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ))
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

function contrast(first, second) {
  const lighter = Math.max(luminance(first), luminance(second))
  const darker = Math.min(luminance(first), luminance(second))
  return (lighter + 0.05) / (darker + 0.05)
}

const defaults = variablesFrom(blockFor(':root'))
let failures = 0

for (const theme of themeNames) {
  const variables = theme === 'dark'
    ? defaults
    : { ...defaults, ...variablesFrom(blockFor(`.app-shell.theme-${theme}`)) }
  const ratios = []
  for (const foreground of foregrounds) {
    for (const background of backgrounds) {
      const ratio = contrast(variables[foreground], variables[background])
      ratios.push(ratio)
      if (ratio < 4.5) {
        failures += 1
        console.error(`${theme}: --${foreground} auf --${background} erreicht nur ${ratio.toFixed(2)}:1`)
      }
    }
  }
  console.log(`${theme.padEnd(8)} Mindestkontrast ${Math.min(...ratios).toFixed(2)}:1`)
}

// "Desktop (Hyprland)": tokens derived from real-world palettes must reach AA on every surface too.
{
  const hyprland = require('../electron/hyprland-theme.cjs')
  const palettes = {
    'hyprland/tokyo-night': { background: '#1a1b26', foreground: '#a9b1d6', accent: '#7aa2f7' },
    'hyprland/rose-pine-dawn': { background: '#faf4ed', foreground: '#575279', accent: '#b4637a' },
    'hyprland/gruvbox-light-muted': { background: '#fbf1c7', foreground: '#928374', accent: '#d79921' },
    'hyprland/mid-grey': { background: '#808080', foreground: '#909090', accent: '#a0a0a0' },
  }
  const surfaceNames = ['--bg', '--bg-elevated', '--panel', '--panel-strong', '--panel-hover', '--panel-active']
  for (const [name, palette] of Object.entries(palettes)) {
    const parsed = Object.fromEntries(Object.entries(palette).map(([key, value]) => [key, hyprland.parseColor(value)]))
    const { vars } = hyprland.deriveTokens(parsed)
    const ratios = []
    for (const foreground of ['--text', '--text-soft', '--text-muted', '--danger', '--success', '--warning', '--accent-readable']) {
      for (const surface of surfaceNames) {
        const ratio = hyprland.contrast(hyprland.parseColor(vars[foreground]), hyprland.parseColor(vars[surface]))
        ratios.push(ratio)
        if (ratio < 4.5) { failures += 1; console.error(`${name}: ${foreground} auf ${surface} erreicht nur ${ratio.toFixed(2)}:1`) }
      }
    }
    console.log(`${name.padEnd(28)} Mindestkontrast ${Math.min(...ratios).toFixed(2)}:1`)
  }
}

if (failures) {
  console.error(`${failures} Theme-Kontrastprüfung(en) fehlgeschlagen.`)
  process.exitCode = 1
} else {
  console.log('Alle Theme-Textfarben erreichen mindestens WCAG AA (4.5:1).')
}
