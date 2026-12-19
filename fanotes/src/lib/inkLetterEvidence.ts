/** Confidence and spelling of the letters a reading of the ink line recognizer is made of. */

type Letter = { char: string; confidence: number }

/** The lowest confidence of a written character (0 to 1); spaces do not count. */
export const lowestConfidence = (characters: readonly Letter[]) => (
  characters.reduce((low, character) => character.char === ' ' ? low : Math.min(low, character.confidence), 1)
)

const LETTER = /[A-Za-zÄÖÜäöüß]/u

/** The word around a character, and the same word with that character replaced. */
export const wordWith = (characters: readonly { char: string }[], index: number, char: string) => {
  let start = index
  let end = index + 1
  while (start > 0 && LETTER.test(characters[start - 1].char)) start -= 1
  while (end < characters.length && LETTER.test(characters[end].char)) end += 1
  const read = (swap: boolean) => characters.slice(start, end).map((character, at) => swap && start + at === index ? char : character.char).join('')
  return { before: read(false), after: read(true) }
}

/** The words of a reading, in the order of `inkWords`, with the lowest confidence of their letters. */
export const wordsWithConfidence = (characters: readonly Letter[]) => {
  const words: Array<{ word: string; lowest: number }> = []
  let open = false
  for (const character of characters) {
    if (!LETTER.test(character.char)) { open = false; continue }
    if (!open) words.push({ word: '', lowest: 1 })
    open = true
    const word = words[words.length - 1]
    word.word += character.char
    word.lowest = Math.min(word.lowest, character.confidence)
  }
  return words
}
