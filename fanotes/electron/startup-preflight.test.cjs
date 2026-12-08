'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { readHyprlandForceZeroScaling } = require('./startup-preflight.cjs')

function withConfig(files, run) {
  const directory = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-hypr-test-'))
  try {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true })
      fs.writeFileSync(path.join(directory, name), text)
    }
    return run(directory)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

test('Hyprland accepts every boolean spelling for force_zero_scaling', () => {
  for (const [value, expected] of [['true', true], ['yes', true], ['on', true], ['1', true], ['false', false], ['no', false], ['off', false], ['0', false]]) {
    withConfig({ 'hyprland.conf': `xwayland {\n  force_zero_scaling = ${value}\n}\n` }, (directory) => {
      const found = readHyprlandForceZeroScaling({ FANOTES_HYPRLAND_CONFIG: path.join(directory, 'hyprland.conf'), HOME: '' })
      assert.equal(found, expected, `force_zero_scaling = ${value}`)
    })
  }
})

test('the last assignment wins', () => {
  withConfig({ 'hyprland.conf': 'force_zero_scaling = no\nforce_zero_scaling = yes\n' }, (directory) => {
    assert.equal(readHyprlandForceZeroScaling({ FANOTES_HYPRLAND_CONFIG: path.join(directory, 'hyprland.conf'), HOME: '' }), true)
  })
})

test('the default config follows XDG_CONFIG_HOME like Hyprland does', () => {
  withConfig({ 'xdg/hypr/hyprland.conf': 'force_zero_scaling = true\n', 'home/.config/hypr/hyprland.conf': 'force_zero_scaling = false\n' }, (directory) => {
    const environment = { HOME: path.join(directory, 'home'), XDG_CONFIG_HOME: path.join(directory, 'xdg') }
    assert.equal(readHyprlandForceZeroScaling(environment), true)
    assert.equal(readHyprlandForceZeroScaling({ HOME: path.join(directory, 'home') }), false, 'without XDG_CONFIG_HOME the home config is used')
  })
})
