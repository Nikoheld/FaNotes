'use strict'

// The live connection as access-host.cjs and main.cjs see it. Until an access begins, nothing of it is loaded, opened or
// kept; there is no timer and no socket.

function createLive(options) {
  let host = null
  let answers = null
  return {
    open(wish) {
      answers ??= require('./live-answers.cjs').createLiveAnswers(options)
      host ??= require('./live-host.cjs').createLiveHost({ userData: options.userData, answer: (...call) => answers.answer(...call) })
      return host.open(wish)
    },
    close() {
      host?.close()
      answers?.close()
    },
    fromWindow(id, text) { answers?.fromWindow(id, text) },
  }
}

module.exports = { createLive }
