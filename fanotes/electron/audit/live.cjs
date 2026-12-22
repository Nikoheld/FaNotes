'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { auditFolder } = require('./pseudonyms.cjs')

// The live connection as access-host.cjs and main.cjs see it. Until an access begins, nothing of it is loaded, opened or
// kept; there is no timer and no socket.

function createLive(options) {
  let host = null
  let answers = null
  const hostOf = () => (host ??= require('./live-host.cjs').createLiveHost({ userData: options.userData, answer: (...call) => answers.answer(...call) }))
  return {
    open(wish) {
      answers ??= require('./live-answers.cjs').createLiveAnswers(options)
      return hostOf().open(wish)
    },
    /** At a start with the access off: what a crash left goes. Nothing is loaded when there is nothing. */
    tidy() { if (['live.json', 'live'].some((name) => fs.existsSync(path.join(auditFolder(options.userData()), name)))) hostOf().tidy() },
    close() {
      host?.close()
      answers?.close()
    },
    fromWindow(id, text) { answers?.fromWindow(id, text) },
  }
}

module.exports = { createLive }
