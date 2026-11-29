// Measures spell checker and autocorrect quality on the corpus in corpus.mjs. Used by
// check-spelling-quality.mjs (thresholds) and runnable on its own for a before/after table:
//
//   node scripts/spelling-quality/measure.mjs            prints the metrics as JSON
//
// Typos are injected with a seeded generator, so the numbers are reproducible. Autocorrect is
// replayed through the editor's own decision (planAutocorrectAt) on the text typed so far.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { CAPITALISATION, FRAMES, HOLDOUT_NOTES, NEVER_CHANGE, NOTES } from './corpus.mjs'

const appRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

const SEED = 20261129
const mulberry = (seed) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0
  let t = seed
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// Keyboard neighbours (QWERTZ, as used in Switzerland; French notes are typed on the same keyboard).
const ROWS = ['qwertzuiop', 'asdfghjkl', 'yxcvbnm']
const neighbours = (letter) => {
  const row = ROWS.findIndex((rowText) => rowText.includes(letter))
  if (row < 0) return []
  const column = ROWS[row].indexOf(letter)
  const found = []
  for (const delta of [-1, 1]) if (ROWS[row][column + delta]) found.push(ROWS[row][column + delta])
  for (const other of [row - 1, row + 1]) {
    if (!ROWS[other]) continue
    for (const delta of [0, 1]) if (ROWS[other][column + delta - (other < row ? 0 : 1) + (other < row ? 0 : 1)]) found.push(ROWS[other][column + delta - (other < row ? 1 : 0) + (other < row ? 1 : 0)])
  }
  return [...new Set(found.filter(Boolean))]
}
const DIGRAPH = { ä: 'ae', ö: 'oe', ü: 'ue' }
const PLAIN = { ä: 'a', ö: 'o', ü: 'u' }
const DEACCENT = { é: 'e', è: 'e', ê: 'e', à: 'a', â: 'a', ç: 'c', î: 'i', ô: 'o', ù: 'u', û: 'u' }

/** Kinds of slip and how each is applied to a word; returns null when the kind does not fit the word. */
const SLIPS = {
  transpose: (word, random) => {
    const options = []
    for (let index = 1; index < word.length - 1; index += 1) if (word[index] !== word[index + 1] && /\p{L}/u.test(word[index]) && /\p{L}/u.test(word[index + 1])) options.push(index)
    if (!options.length) return null
    const at = options[Math.floor(random() * options.length)]
    return word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2)
  },
  missing: (word, random) => {
    const at = 1 + Math.floor(random() * (word.length - 2))
    return word.slice(0, at) + word.slice(at + 1)
  },
  double: (word, random) => {
    const at = 1 + Math.floor(random() * (word.length - 2))
    return word.slice(0, at + 1) + word[at] + word.slice(at + 1)
  },
  neighbour: (word, random) => {
    const at = 1 + Math.floor(random() * (word.length - 2))
    const near = neighbours(word[at].toLowerCase())
    if (!near.length) return null
    return word.slice(0, at) + near[Math.floor(random() * near.length)] + word.slice(at + 1)
  },
  digraph: (word) => {
    const index = [...word].findIndex((letter) => DIGRAPH[letter.toLowerCase()])
    if (index < 0) return null
    return word.slice(0, index) + DIGRAPH[word[index].toLowerCase()] + word.slice(index + 1)
  },
  umlaut: (word) => {
    const index = [...word].findIndex((letter) => PLAIN[letter.toLowerCase()])
    if (index < 0) return null
    return word.slice(0, index) + PLAIN[word[index].toLowerCase()] + word.slice(index + 1)
  },
  accent: (word) => {
    const index = [...word].findIndex((letter) => DEACCENT[letter.toLowerCase()])
    if (index < 0) return null
    return word.slice(0, index) + DEACCENT[word[index].toLowerCase()] + word.slice(index + 1)
  },
  lowercase: (word) => (word[0] !== word[0].toLowerCase() && word.slice(1) === word.slice(1).toLowerCase() ? word[0].toLowerCase() + word.slice(1) : null),
}
const KINDS_BY_LANGUAGE = {
  de: ['transpose', 'missing', 'double', 'neighbour', 'digraph', 'umlaut', 'lowercase', 'transpose', 'missing', 'neighbour'],
  en: ['transpose', 'missing', 'double', 'neighbour', 'transpose', 'missing', 'neighbour', 'double'],
  fr: ['transpose', 'missing', 'double', 'neighbour', 'accent', 'accent', 'missing', 'neighbour'],
}

const WORD = /\p{L}[\p{L}\p{M}'’-]*/gu
const SKIP_CONTEXT = /`[^`]*`|https?:\/\/\S+|\S+@\S+/gu

/** Where a word may be damaged: plain words of five or more letters, outside code, links and heading markers. */
const candidates = (text) => {
  const skipped = [...text.matchAll(SKIP_CONTEXT)].map((match) => [match.index, match.index + match[0].length])
  const result = []
  for (const match of text.matchAll(WORD)) {
    const word = match[0]
    const from = match.index
    if (word.length < 5 || /[-'’]/u.test(word) || /^\p{Lu}{2,}/u.test(word) || /\p{Ll}\p{Lu}/u.test(word)) continue
    if (skipped.some(([start, end]) => from >= start && from < end)) continue
    const line = text.lastIndexOf('\n', from - 1) + 1
    result.push({ word, from, to: from + word.length, atLineStart: text.slice(line, from).replace(/^#+\s*/u, '').trim() === '', afterStop: /[.!?:]\s*$/u.test(text.slice(line, from)) })
  }
  return result
}

/** The same note with typos: about one eligible word in five, the kind of slip rotating per language. */
export const injectTypos = (note, index) => {
  const random = mulberry(SEED + index * 7919)
  const language = note.lang
  const kinds = KINDS_BY_LANGUAGE[language]
  const spots = candidates(note.text)
  const chosen = []
  let kindIndex = 0
  for (const spot of spots) {
    if (random() > 0.22) continue
    // Mixed notes: the language of the damaged word decides the slip (accents only fit French lines).
    for (let attempt = 0; attempt < kinds.length; attempt += 1) {
      const kind = kinds[(kindIndex + attempt) % kinds.length]
      if (kind === 'lowercase' && (spot.atLineStart || spot.afterStop)) continue
      const typo = SLIPS[kind](spot.word, random)
      if (!typo || typo === spot.word) continue
      kindIndex += attempt + 1
      chosen.push({ ...spot, typo, kind, fix: spot.word })
      break
    }
  }
  let text = ''
  let cursor = 0
  const typos = []
  for (const entry of chosen) {
    text += note.text.slice(cursor, entry.from)
    typos.push({ ...entry, from: text.length, to: text.length + entry.typo.length })
    text += entry.typo
    cursor = entry.to
  }
  text += note.text.slice(cursor)
  return { text, typos }
}

const percentile = (values, share) => {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] : 0
}
const fold = (word) => word.normalize('NFC').toLocaleLowerCase('de-CH').replaceAll('ß', 'ss')
const toSegments = (text) => {
  let from = 0
  return text.split('\n').map((line) => {
    const segment = { from, text: line }
    from += line.length + 1
    return segment
  })
}
const textSource = (text) => ({ iterLines: () => text.split('\n') })
const overlaps = (from, to, other) => from < other.to && to > other.from
const ratio = (part, whole) => (whole ? Math.round((part / whole) * 10000) / 100 : 0)

export const measure = async () => {
  const spellDir = path.join(appRoot, 'public', 'spell')
  const manifest = JSON.parse(await readFile(path.join(spellDir, 'manifest.json'), 'utf8'))
  const bytes = async (name) => new Uint8Array(await readFile(path.join(spellDir, name)))
  const files = { de: await bytes('de.bloom'), en: await bytes('en.bloom'), deWords: await bytes('de.words'), enWords: await bytes('en.words'), fr: await bytes('fr.bloom'), frWords: await bytes('fr.words') }
  globalThis.window = {
    fanotes: {
      loadSpellingResources: async () => ({ manifest, de: files.de, en: files.en, fr: files.fr }),
      loadSpellingWordCandidates: async (language) => ({
        language,
        descriptor: language === 'fr' ? manifest.french.candidates : manifest.languages[language].candidates,
        bytes: language === 'fr' ? files.frWords : language === 'de' ? files.deWords : files.enWords,
      }),
    },
  }
  const server = await createServer({ root: appRoot, server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true }, appType: 'custom', logLevel: 'error' })
  try {
    const spelling = await server.ssrLoadModule('/src/lib/spelling.ts')
    const corrections = await server.ssrLoadModule('/src/lib/spellingCorrections.ts')
    const { loadSpellingEngine } = await server.ssrLoadModule('/src/lib/spellingEngine.ts')
    const { EditorState } = await import(pathToFileURL(path.join(appRoot, 'node_modules', '@codemirror', 'state', 'dist', 'index.js')).href)
    const memoryBefore = process.memoryUsage().rss
    const loadStarted = performance.now()
    await corrections.primeSpellingCorrections()
    await corrections.warmSpellingLanguages(['fr'])
    const engine = await loadSpellingEngine()
    await engine.prepare?.(['de', 'en', 'fr'])
    const loadMs = performance.now() - loadStarted
    const memoryMb = Math.round((process.memoryUsage().rss - memoryBefore) / 1048576)
    const ALL = ['de', 'en', 'fr']

    const check = (text, extra = {}) => spelling.checkSpelling({ segments: toSegments(text), document: textSource(text), ...extra })
    const autocorrectAt = async (text, end) => {
      const typed = text.slice(0, end)
      const pass = await check(typed, { cursorPositions: [end] })
      let state = EditorState.create({ doc: typed, extensions: [corrections.languageProfileField] })
      state = state.update({ effects: corrections.setLanguageProfile.of(pass.profile) }).state
      const plan = await corrections.planAutocorrectAt(state, end)
      return plan?.replacement ?? null
    }

    const m = {
      words: 0, falseFlags: 0,
      typos: 0, realWord: 0, nonWord: 0, caught: 0, caseTypos: 0, caseCaught: 0,
      top1: 0, top3: 0, suggested: 0,
      fixed: 0, wrongFix: 0, missedFix: 0, falseAutocorrects: 0,
      neverWords: 0, neverFlagged: 0, neverAutocorrected: 0,
      kinds: {},
    }
    const problems = { falseFlags: [], missed: [], wrongFix: [], falseAutocorrects: [], notTop3: [], notFixed: [], caseMissed: [], holdoutFlags: [], capsMissed: [], capsWrongFlags: [], neverFlagged: [], neverAutocorrected: [] }
    const suggestMs = []
    const checkMsPerWord = []

    for (const [index, note] of NOTES.entries()) {
      // 1. The clean note: nothing may be underlined or rewritten.
      const started = performance.now()
      const clean = await check(note.text)
      const cleanWords = [...note.text.matchAll(/\p{L}[\p{L}\p{M}'’-]*/gu)].filter((match) => match[0].length >= 2)
      checkMsPerWord.push((performance.now() - started) / Math.max(1, cleanWords.length))
      m.words += cleanWords.length
      for (const error of clean.errors) {
        m.falseFlags += 1
        problems.falseFlags.push(`${note.name}: ${error.word}`)
      }
      for (const error of clean.errors) {
        const replacement = engine.isMisspelled(error.word, ALL) ? await autocorrectAt(note.text, error.to) : null
        if (replacement) {
          m.falseAutocorrects += 1
          problems.falseAutocorrects.push(`${note.name}: ${error.word} → ${replacement}`)
        }
      }

      // 2. The note with typos.
      const damaged = injectTypos(note, index)
      const result = await check(damaged.text)
      for (const typo of damaged.typos) {
        const kind = (m.kinds[typo.kind] ??= { typos: 0, caught: 0, top1: 0, top3: 0, fixed: 0 })
        m.typos += 1
        kind.typos += 1
        const nonWord = engine.isMisspelled(typo.typo, ALL)
        const flagged = result.errors.some((error) => overlaps(typo.from, typo.to, error))
        if (typo.kind === 'lowercase') {
          m.caseTypos += 1
          problems.caseMissed.push(`${note.name}: ${typo.typo}${flagged ? '' : ' (not flagged)'}`)
          if (flagged) m.caseCaught += 1
          continue
        }
        if (!nonWord) {
          m.realWord += 1
          continue
        }
        m.nonWord += 1
        if (flagged) { m.caught += 1; kind.caught += 1 } else problems.missed.push(`${note.name}: ${typo.typo} (${typo.fix})`)
        // Suggestions as the menu asks for them: the passage's language when it is certain.
        const passage = result.passages.find((candidate) => typo.from >= candidate.from && typo.from < candidate.to)
        const among = passage?.confident && passage.language ? [passage.language] : (result.languages.length ? result.languages : ['de', 'en'])
        const began = performance.now()
        const suggestions = await engine.suggest(typo.typo, among, { limit: 6 })
        suggestMs.push(performance.now() - began)
        const rank = suggestions.findIndex((suggestion) => fold(suggestion.word) === fold(typo.fix))
        if (rank >= 0) m.suggested += 1
        if (rank === 0) { m.top1 += 1; kind.top1 += 1 }
        if (rank >= 0 && rank < 3) { m.top3 += 1; kind.top3 += 1 } else problems.notTop3.push(`${note.name}: ${typo.typo} → ${typo.fix} (got ${suggestions.slice(0, 3).map((entry) => entry.word).join(', ') || 'nothing'})`)
        // Autocorrect while typing, with the earlier typos still in the text.
        const replacement = await autocorrectAt(damaged.text, typo.to)
        if (replacement && fold(replacement) === fold(typo.fix)) { m.fixed += 1; kind.fixed += 1 } else if (replacement) {
          m.wrongFix += 1
          problems.wrongFix.push(`${note.name}: ${typo.typo} → ${replacement} (expected ${typo.fix})`)
        } else {
          m.missedFix += 1
          problems.notFixed.push(`${note.name}: ${typo.typo} → ${typo.fix} [${typo.kind}]`)
        }
      }
      // Words of the damaged note that are not typos: flagged or rewritten by mistake.
      for (const error of result.errors) {
        if (damaged.typos.some((typo) => overlaps(typo.from, typo.to, error))) continue
        m.falseFlags += 1
        problems.falseFlags.push(`${note.name} (damaged): ${error.word}`)
      }
    }

    // 3. Words that must never be flagged or rewritten, in a sentence of their language.
    for (const [language, words] of Object.entries(NEVER_CHANGE)) {
      for (const word of words) {
        const sentence = FRAMES[language](word)
        const at = sentence.indexOf(word)
        const result = await check(sentence)
        m.neverWords += 1
        if (result.errors.some((error) => overlaps(at, at + word.length, error))) {
          m.neverFlagged += 1
          problems.neverFlagged.push(`${language}: ${word}`)
        }
        const replacement = engine.isMisspelled(word, ALL) ? await autocorrectAt(sentence, at + word.length) : null
        if (replacement) {
          m.neverAutocorrected += 1
          problems.neverAutocorrected.push(`${language}: ${word} → ${replacement}`)
        }
      }
    }

    // 4. Held-out notes: only false flags and false rewrites count.
    let holdoutWords = 0
    let holdoutFlags = 0
    let holdoutRewrites = 0
    for (const note of HOLDOUT_NOTES) {
      const clean = await check(note.text)
      holdoutWords += [...note.text.matchAll(/\p{L}[\p{L}\p{M}'’-]*/gu)].filter((match) => match[0].length >= 2).length
      for (const error of clean.errors) {
        holdoutFlags += 1
        problems.holdoutFlags.push(`${note.name}: ${error.word}`)
        if (engine.isMisspelled(error.word, ALL) && await autocorrectAt(note.text, error.to)) holdoutRewrites += 1
      }
    }

    // 5. German noun capitalisation: "die schule" is flagged and fixed; valid lowercase uses stay.
    let capsFlagged = 0
    let capsFixed = 0
    let capsWrongFlags = 0
    for (const [sentence, word, fix] of CAPITALISATION.wrong) {
      const at = sentence.indexOf(word)
      const result = await check(sentence)
      if (result.errors.some((error) => overlaps(at, at + word.length, error))) capsFlagged += 1
      else problems.capsMissed.push(sentence)
      if ((await autocorrectAt(sentence, at + word.length)) === fix) capsFixed += 1
    }
    for (const sentence of CAPITALISATION.right) {
      const result = await check(sentence)
      for (const error of result.errors) {
        capsWrongFlags += 1
        problems.capsWrongFlags.push(`${error.word} in "${sentence}"`)
      }
    }

    // Latency of the slowest everyday operation: suggestions for one word.
    const metrics = {
      words: m.words,
      falsePositiveRate: ratio(m.falseFlags, m.words),
      falseFlags: m.falseFlags,
      typos: m.typos, nonWordTypos: m.nonWord, realWordTypos: m.realWord,
      recall: ratio(m.caught, m.nonWord),
      top1: ratio(m.top1, m.nonWord), top3: ratio(m.top3, m.nonWord), inList: ratio(m.suggested, m.nonWord),
      autocorrectFixed: m.fixed, autocorrectFixedRate: ratio(m.fixed, m.nonWord),
      autocorrectWrong: m.wrongFix, autocorrectMissed: m.missedFix, falseAutocorrects: m.falseAutocorrects,
      caseTypos: m.caseTypos, caseRecall: ratio(m.caseCaught, m.caseTypos),
      holdoutWords, holdoutFalseFlags: holdoutFlags, holdoutFalsePositiveRate: ratio(holdoutFlags, holdoutWords), holdoutRewrites,
      capsCases: CAPITALISATION.wrong.length, capsFlagged, capsFixed, capsWrongFlags,
      neverWords: m.neverWords, neverFlagged: m.neverFlagged, neverAutocorrected: m.neverAutocorrected,
      suggestMsMean: Math.round((suggestMs.reduce((sum, value) => sum + value, 0) / Math.max(1, suggestMs.length)) * 100) / 100,
      suggestMsP95: Math.round(percentile(suggestMs, 0.95) * 100) / 100,
      checkMsPerWord: Math.round((checkMsPerWord.reduce((sum, value) => sum + value, 0) / checkMsPerWord.length) * 1000) / 1000,
      loadMs: Math.round(loadMs), memoryMb,
      kinds: m.kinds,
    }
    return { metrics, problems }
  } finally {
    await server.close()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { metrics, problems } = await measure()
  console.log(JSON.stringify(metrics, null, 2))
  if (process.env.FANOTES_SPELL_VERBOSE) for (const [kind, list] of Object.entries(problems)) if (list.length) console.log(`${kind} (${list.length}):\n  ${list.join('\n  ')}`)
}
