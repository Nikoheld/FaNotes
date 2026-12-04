'use strict'

const fs = require('node:fs')
const path = require('node:path')

// The main process reads its catalogs next to electron/i18n.cjs (the Windows packager drops resources/i18n).
for (const language of ['en', 'fr', 'it']) {
  const source = path.resolve(__dirname, `../resources/i18n/${language}.json`)
  const destination = path.resolve(__dirname, `../electron/i18n-${language}.json`)
  if (!fs.existsSync(source)) {
    throw new Error(`Der Übersetzungskatalog ${language}.json fehlt.`)
  }
  fs.copyFileSync(source, destination)
}
console.log('Main-Process-Kataloge (en, fr, it) liegen neben electron/i18n.cjs.')
