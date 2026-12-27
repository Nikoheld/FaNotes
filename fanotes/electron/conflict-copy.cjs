'use strict'

const path = require('node:path')

const conflictStamp = (at) => {
  const pad = (value) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}`
}

const cleanDeviceName = (name) => String(name || 'Gerät').replace(/[\\/:*?"<>|\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 40) || 'Gerät'

/** `A/X.fanote` -> `A/X (Konflikt <device> <date>).fanote`, the same pattern the sync engine uses. */
const conflictCopyPath = (archivePath, deviceName, at = new Date()) => {
  const directory = path.dirname(archivePath)
  const stem = path.basename(archivePath, path.extname(archivePath))
  return path.join(directory, `${stem} (Konflikt ${cleanDeviceName(deviceName)} ${conflictStamp(at)})${path.extname(archivePath)}`)
}

module.exports = { conflictCopyPath }
