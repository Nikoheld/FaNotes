import { StringDecoder } from 'node:string_decoder'
import { UserError } from './errors.mjs'

export const requireTerminal = (input = process.stdin, output = process.stdout) => {
  if (!input.isTTY || !output.isTTY) throw new UserError('This command only works in a terminal, where a person types the answers.')
}

/**
 * Asks one line on the terminal. `secret`: nothing that is typed is shown, not even its length. `more`: another question
 * follows at once, so the terminal's own echo stays off in between; what is typed early would show up otherwise.
 */
export const ask = (question, { secret = false, more = false, input = process.stdin, output = process.stdout } = {}) => new Promise((resolve, reject) => {
  const decoder = new StringDecoder('utf8')
  let text = ''
  let escape = false
  const end = (settle, value) => {
    input.off('data', onData)
    if (!more || settle === reject) {
      input.setRawMode(false)
      input.pause()
    }
    output.write('\n')
    settle(value)
  }
  const onData = (chunk) => {
    for (const character of decoder.write(chunk)) {
      const code = character.codePointAt(0)
      // Arrow keys and the marks around pasted text are sequences from ESC to a letter or ~.
      if (escape) { if (/[A-Za-z~]/u.test(character)) escape = false; continue }
      if (code === 27) { escape = true; continue }
      if (code === 3 || (code === 4 && !text)) { end(reject, new UserError('Cancelled.')); return }
      if (code === 13 || code === 10) { end(resolve, text); return }
      if (code === 127 || code === 8) {
        if (!text) continue
        text = [...text].slice(0, -1).join('')
        if (!secret) output.write('\b \b')
        continue
      }
      if (code < 32) continue
      text += character
      if (!secret) output.write(character)
    }
  }
  // Echo off first, then the question.
  input.setRawMode(true)
  input.on('data', onData)
  input.resume()
  output.write(question)
})
