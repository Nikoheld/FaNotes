'use strict'

// Finds the names of connected drawing tablets and pens. Names only; the renderer matches them against its catalogue
// (src/lib/tabletCatalog.ts). Nothing here opens a device, so no permission is needed.
const fs = require('node:fs')
const { execFile } = require('node:child_process')

const TABLET_NAME = /wacom|xp-?pen|huion|gaomon|veikk|ugee|ugtablet|pentablet|tablet|digitizer|stylus|\bpen\b|surface|elan|ntrig|n-trig|wacom|cintiq|intuos|kamvas|inspiroy|artist|deco/i
const NOT_A_TABLET = /touchpad|trackpad|keyboard|mouse|consumer control|system control|power button|video bus|speaker|headphone|webcam|camera/i

/** Pure: names from the text of /proc/bus/input/devices. */
function parseProcInputDevices(text) {
  const names = []
  for (const line of String(text || '').split('\n')) {
    const match = /^N: Name="(.*)"$/.exec(line.trim())
    if (!match) continue
    const name = match[1].trim()
    if (name && TABLET_NAME.test(name) && !NOT_A_TABLET.test(name.replace(/\b(pen|pad)\b/gi, ''))) names.push(name)
  }
  return [...new Set(names)]
}

/** Pure: names from the lines Get-PnpDevice prints (one friendly name per line). */
function parseWindowsNames(text) {
  const names = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const name = line.trim()
    if (name && name.length < 120 && TABLET_NAME.test(name) && !NOT_A_TABLET.test(name)) names.push(name)
  }
  return [...new Set(names)]
}

function detectLinux() {
  try {
    return parseProcInputDevices(fs.readFileSync('/proc/bus/input/devices', 'utf8'))
  } catch {
    return []
  }
}

function detectWindows() {
  return new Promise((resolve) => {
    const script = "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Class -in @('HIDClass','Mouse','Tablet','Pen','Digitizer','Bluetooth','USB') } | ForEach-Object { $_.FriendlyName }"
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { timeout: 8000, windowsHide: true, maxBuffer: 1 << 20 }, (error, stdout) => {
        resolve(error ? [] : parseWindowsNames(stdout))
      })
    } catch {
      resolve([])
    }
  })
}

let cache = null

/** Device names of connected tablets and pens, cached for a minute. */
async function detectTabletNames(platform = process.platform) {
  if (cache && Date.now() - cache.at < 60_000) return cache.names
  const names = platform === 'win32' ? await detectWindows() : platform === 'linux' ? detectLinux() : []
  cache = { at: Date.now(), names }
  return names
}

module.exports = { detectTabletNames, parseProcInputDevices, parseWindowsNames }
