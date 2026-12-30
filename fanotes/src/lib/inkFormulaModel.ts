/**
 * The optional formula model (pix2text-mfr): draws one row of ink as the picture it reads, and writes the LaTeX it answers
 * with as the same one-row text `inkFormulaRead` writes: `12/(v+3)`, `√(p²-9)`, `x²`. No DOM: the same in the app and in Node.
 */
import type { InkPath } from './inkPageLayout'

/** One token of the model: a piece of LaTeX, how sure it is (0–1) and what it would have written instead. */
export type FormulaToken = { text: string; confidence: number; other?: { text: string; confidence: number } }
/** `made`: written by the conversion to one row, not a sign on the page (the brackets of `12/(v+3)`). */
export type FormulaChar = { char: string; confidence: number; alternatives: Array<{ char: string; confidence: number }>; made?: true }

export const FORMULA_SIDE = 384
const ROW_HEIGHT = 120
const MAX_ROW_WIDTH = 3000
const MARGIN = 16
const PEN = 4

/** Ink coverage (0–1) of the row, drawn ROW_HEIGHT high with one pen width. */
const drawRow = (paths: readonly InkPath[]) => {
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity]
  for (const path of paths) for (const { x, y } of path) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  if (left > right) return null
  const scale = Math.min(ROW_HEIGHT / Math.max(1, bottom - top), MAX_ROW_WIDTH / Math.max(1, right - left))
  const width = Math.floor((right - left) * scale) + 2 * MARGIN
  const height = Math.floor((bottom - top) * scale) + 2 * MARGIN
  const ink = new Float32Array(width * height)
  const segment = (ax: number, ay: number, bx: number, by: number, radius: number) => {
    const [dx, dy] = [bx - ax, by - ay]
    const length = dx * dx + dy * dy
    const reach = radius + 1
    for (let y = Math.max(0, Math.floor(Math.min(ay, by) - reach)); y <= Math.min(height - 1, Math.ceil(Math.max(ay, by) + reach)); y += 1) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - reach)); x <= Math.min(width - 1, Math.ceil(Math.max(ax, bx) + reach)); x += 1) {
        const along = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0
        const cover = radius + 0.5 - Math.hypot(x - ax - along * dx, y - ay - along * dy)
        if (cover > ink[y * width + x]) ink[y * width + x] = Math.min(1, cover)
      }
    }
  }
  for (const path of paths) {
    const points = path.map(({ x, y }) => [(x - left) * scale + MARGIN, (y - top) * scale + MARGIN])
    if (points.length === 1) segment(points[0][0], points[0][1], points[0][0], points[0][1], PEN * 0.75)
    for (let at = 1; at < points.length; at += 1) segment(points[at - 1][0], points[at - 1][1], points[at][0], points[at][1], PEN / 2)
  }
  return { ink, width, height }
}

const cubic = (at: number) => {
  const x = Math.abs(at)
  if (x < 1) return (1.5 * x - 2.5) * x * x + 1
  return x < 2 ? ((-0.5 * x + 2.5) * x - 4) * x + 2 : 0
}

/** For every target pixel the source pixels it is made of. Wider than two pixels when the picture shrinks, so thin strokes stay. */
const weights = (from: number, to: number) => {
  const step = from / to
  const stretch = Math.max(1, step)
  return Array.from({ length: to }, (_, at) => {
    const center = (at + 0.5) * step
    const first = Math.max(0, Math.floor(center - 2 * stretch + 0.5))
    const last = Math.min(from, Math.floor(center + 2 * stretch + 0.5))
    const share = Array.from({ length: last - first }, (_unused, index) => cubic((first + index + 0.5 - center) / stretch))
    const sum = share.reduce((total, value) => total + value, 0)
    return { first, share: share.map((value) => value / sum) }
  })
}

/** The row as the model wants it: squeezed into a square, 1 for paper and -1 for ink. Null without ink. */
export const formulaPicture = (paths: readonly InkPath[]): Float32Array | null => {
  const row = drawRow(paths)
  if (!row) return null
  const across = weights(row.width, FORMULA_SIDE)
  const narrow = new Float32Array(FORMULA_SIDE * row.height)
  for (let y = 0; y < row.height; y += 1) {
    across.forEach(({ first, share }, x) => {
      let sum = 0
      for (let index = 0; index < share.length; index += 1) sum += share[index] * row.ink[y * row.width + first + index]
      narrow[y * FORMULA_SIDE + x] = Math.max(0, Math.min(1, sum))
    })
  }
  const out = new Float32Array(FORMULA_SIDE * FORMULA_SIDE)
  weights(row.height, FORMULA_SIDE).forEach(({ first, share }, y) => {
    for (let x = 0; x < FORMULA_SIDE; x += 1) {
      let sum = 0
      for (let index = 0; index < share.length; index += 1) sum += share[index] * narrow[(first + index) * FORMULA_SIDE + x]
      out[y * FORMULA_SIDE + x] = 1 - 2 * Math.max(0, Math.min(1, sum))
    }
  })
  return out
}

const COMMANDS: Record<string, string> = {
  pm: '±', cdot: '·', times: '×', div: ':', mid: '|', vert: '|', lvert: '|', rvert: '|', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', infty: '∞', to: '→', rightarrow: '→', Rightarrow: '⇒', Leftrightarrow: '⇔', circ: '°', prime: "'",
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', eta: 'η', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ',
  sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', ell: 'l',
  sin: 'sin', cos: 'cos', tan: 'tan', log: 'log', ln: 'ln', lim: 'lim',
}
/** Say how something looks, not what it is. */
const SILENT = new Set(['left', 'right', 'displaystyle', 'textstyle', 'mathrm', 'mathbf', 'mathit', 'text', 'quad', 'qquad', 'big', 'Big', 'bigl', 'bigr', ',', ';', ':', '!', ' '])
const PLAIN = /^[\p{L}\p{Nd}+\-*/=<>()[\].,:;!'%|]$/u
const RAISED: Record<string, string> = { 2: '²', 3: '³' }

type Lexeme = { text: string; confidence: number; other?: { text: string; confidence: number } }

/** Commands and single characters. The least sure token of a command counts for all of it. */
const lexemes = (tokens: readonly FormulaToken[]): Lexeme[] => {
  const units = tokens.flatMap((token) => {
    const chars = Array.from(token.text)
    const alone = chars.filter((char) => char.trim()).length === 1
    return chars.map((text) => ({ text, confidence: token.confidence, other: alone && token.other && Array.from(token.other.text.trim()).length === 1 ? { text: token.other.text.trim(), confidence: token.other.confidence } : undefined }))
  })
  const out: Lexeme[] = []
  for (let at = 0; at < units.length; at += 1) {
    if (units[at].text !== '\\') {
      if (units[at].text.trim()) out.push(units[at])
      continue
    }
    let end = at + 1
    // The tokenizer puts a blank between a backslash and the name of its command.
    while (end < units.length && units[end].text === ' ' && /[A-Za-z]/u.test(units[end + 1]?.text ?? '')) end += 1
    const start = end
    while (end < units.length && /[A-Za-z]/u.test(units[end].text)) end += 1
    if (end === start) end += 1
    const parts = units.slice(at, end)
    out.push({ text: `\\${parts.slice(start - at).map((part) => part.text).join('')}`, confidence: Math.min(...parts.map((part) => part.confidence)) })
    at = end - 1
  }
  return out
}

/** A cross with nothing to multiply at one side is the letter x, and no dot stands between a sign and its exponent. */
const settled = (chars: readonly FormulaChar[]): FormulaChar[] => chars.flatMap((entry, at) => {
  const [before, after] = [chars[at - 1]?.char ?? '', chars[at + 1]?.char ?? '']
  if (entry.char === '.' && before && /[²³^]/u.test(after)) return []
  if (entry.char === '×' && (!/[\p{L}\p{Nd})²³]/u.test(before) || !/[\p{L}\p{Nd}(√]/u.test(after))) return [{ ...entry, char: 'x' }]
  return [entry]
})

/** Blanks around the signs that join two sides, none behind a sign that belongs to one number: `x = -2 + 3`. */
const spaced = (chars: readonly FormulaChar[]): FormulaChar[] => chars.flatMap((entry, at) => {
  const before = chars[at - 1]?.char
  if (!before || !(/[=|≤≥≠≈→⇒⇔]/u.test(entry.char) || (/[-+±]/u.test(entry.char) && !/[-+±(/·×:=|≤≥≠≈→⇒⇔^√]/u.test(before)))) return [entry]
  const blank: FormulaChar = { char: ' ', confidence: 1, alternatives: [] }
  return at === chars.length - 1 ? [blank, entry] : [blank, entry, blank]
})

/** `(4)`, `b)`: the number of a task in front of its formula. */
const ROW_NUMBER = /^\(?(?:\d{1,2}|[a-z])\)(?! ?[²³^·×/|)=+])/u

/** Characters of our own reading: `text` as it is, or `read` by the model from the ink in this place. */
export type RowPart = { from: number; to: number; read: boolean }

/**
 * The model leaves out the number in front of a row and takes the bar before an operation (`| ·2`) for a 1. Both are known
 * from the ink, so the row is cut there and the model reads what is between. Two bars are an absolute value, and
 * one behind an operator is a letter read wrongly: no cut.
 */
export const rowParts = (own: readonly string[]): RowPart[] => {
  const number = ROW_NUMBER.exec(own.join(''))?.[0].length ?? 0
  const bars = own.flatMap((char, at) => (char === '|' ? [at] : []))
  const before = own.slice(number, bars[0]).filter((char) => char !== ' ').at(-1)
  const bar = bars.length === 1 && before && !/[-+±=·×/(√^]/u.test(before) ? bars[0] : own.length
  return [
    { from: 0, to: number, read: false },
    { from: number, to: bar, read: true },
    { from: bar, to: bar + 1, read: false },
    { from: bar + 1, to: own.length, read: true },
  ].filter(({ from, to }) => from < Math.min(to, own.length))
}

/** Joins the parts of a row again. Behind the bar stands an operation: a dot there is a multiplication. */
export const joinedParts = (parts: ReadonlyArray<readonly FormulaChar[]>): FormulaChar[] => parts.flatMap((part, at) => {
  const chars = at && parts[at - 1].at(-1)?.char === '|' && part[0]?.char === '.' ? [{ ...part[0], char: '·' }, ...part.slice(1)] : part
  return at ? [{ char: ' ', confidence: 1, alternatives: [] }, ...chars] : [...chars]
})

/** A number, or a letter with its index and exponent. Two factors under a bar need brackets: `1/(2x)`. */
const ONE_FACTOR = /^(?:\p{Nd}+(?:[.,]\p{Nd}+)?|\p{L}\p{Nd}*)[²³]?$/u
/** One pair of brackets around all of it. */
const inBrackets = (chars: readonly FormulaChar[]) => {
  if (chars[0]?.char !== '(' || chars.at(-1)?.char !== ')') return false
  let open = 0
  return chars.every(({ char }, at) => { open += char === '(' ? 1 : char === ')' ? -1 : 0; return open > 0 || at === chars.length - 1 })
}

/** The answer of the model as text in one row, or null when it is no complete formula or uses a sign that has no text. */
export const formulaChars = (tokens: readonly FormulaToken[]): FormulaChar[] | null => {
  const input = lexemes(tokens)
  let at = 0
  let broken = false
  const sign = (char: string, confidence: number, other?: Lexeme['other']): FormulaChar => ({
    char, confidence, alternatives: other && PLAIN.test(other.text) ? [{ char: other.text, confidence: other.confidence }] : [],
  })
  const textOf = (chars: readonly FormulaChar[]) => chars.map((entry) => entry.char).join('')
  /** One argument: a group in braces or the next sign. */
  const argument = (): FormulaChar[] => {
    if (input[at]?.text !== '{') return one()
    at += 1
    const inside = row(true)
    if (!inside.length) broken = true
    return inside
  }
  const bracketed = (chars: FormulaChar[]): FormulaChar[] => {
    if (ONE_FACTOR.test(textOf(chars)) || inBrackets(chars)) return chars
    const sure = Math.min(...chars.map((entry) => entry.confidence))
    return [{ ...sign('(', sure), made: true }, ...chars, { ...sign(')', sure), made: true }]
  }
  const one = (): FormulaChar[] => {
    const next = input[at]
    at += 1
    if (!next || next.text === '}') { broken = true; return [] }
    const { text, confidence } = next
    if (text === '{') { at -= 1; return argument() }
    if (/^\\[dt]?frac$/u.test(text)) {
      const over = argument()
      return [...bracketed(over), sign('/', confidence), ...bracketed(argument())]
    }
    if (text === '\\sqrt') {
      if (input[at]?.text === '[') { broken = true; return [] }
      return [sign('√', confidence), ...bracketed(argument())]
    }
    if (text === '^') {
      const up = argument()
      const [only] = up
      if (up.length === 1 && RAISED[only.char]) return [{ ...sign(RAISED[only.char], Math.min(confidence, only.confidence)), alternatives: only.alternatives.flatMap((entry) => (RAISED[entry.char] ? [{ ...entry, char: RAISED[entry.char] }] : [])) }]
      if (up.length === 1 && /[°']/u.test(only.char)) return up
      return [{ ...sign('^', confidence), made: true }, ...bracketed(up)]
    }
    if (text === '_') return argument()
    if (text === '~') return []
    if (text.startsWith('\\')) {
      const name = text.slice(1)
      if (SILENT.has(name)) return []
      if (name === '{' || name === '}' || name === '%') return [sign(name === '{' ? '(' : name === '}' ? ')' : '%', confidence)]
      if (!Object.hasOwn(COMMANDS, name)) { broken = true; return [] }
      return Array.from(COMMANDS[name]).map((char) => sign(char, confidence))
    }
    if (!PLAIN.test(text)) { broken = true; return [] }
    return [sign(text, confidence, next.other)]
  }
  const row = (group: boolean): FormulaChar[] => {
    const out: FormulaChar[] = []
    while (at < input.length && !broken) {
      if (input[at].text === '}') {
        if (group) at += 1
        else broken = true
        return out
      }
      out.push(...one())
    }
    if (group) broken = true
    return out
  }
  const chars = row(false)
  if (broken || !chars.length) return null
  let open = 0
  for (const { char } of chars) {
    if (char === '(') open += 1
    if (char === ')' && (open -= 1) < 0) return null
  }
  return open ? null : spaced(settled(chars))
}

/** Rows the model was not made for, told by today's reading: a date, a percentage, a unit, a table, two tasks in one row. */
const NOT_FOR_MODEL = [
  /\d{1,2}\. ?\d{1,2}\. ?(?:\d{2,4})?/u,
  /%/u,
  /\d ?(?:mm|cm|dm|km|mg|kg|ml|cl|dl|min|std|m\/s|km\/h|°C?|€|\$|CHF|Fr\.?)(?![\p{L}\d])[²³]?/iu,
  /\|.*\|/u,
  /[^\s(] +\([a-h1-9]\) ?[\p{L}\d(-]/u,
]
/** `a) x = 2 b) y = 3`: a second number without an opening bracket. */
const secondNumber = (own: string) => [...own.matchAll(/[^\s(] +[a-h1-9]\) ?[\p{L}\d(-]/gu)].some(({ index }) => {
  const before = own.slice(0, index + 1)
  return before.split('(').length <= before.split(')').length
})
export const notForModel = (own: string) => NOT_FOR_MODEL.some((rule) => rule.test(own)) || secondNumber(own)

/** Letters that look the same large and small. */
const SAME_SHAPE = /^[CKOPSUVWXYZ]$/u
type OwnChar = { char: string; /** Lower than the digits of the row; undefined: not known. */ small?: boolean }

/**
 * The answer with what the ink says about a letter: large or small, and x or a cross. The signs of the two readings are
 * laid beside each other for that.
 */
export const likeInk = (answer: readonly FormulaChar[], own: readonly OwnChar[]): FormulaChar[] => {
  const same = (first: string, second: string) => first.toLowerCase() === second.toLowerCase() || (/^[xX×]$/u.test(first) && /^[xX×]$/u.test(second))
  const cost = Array.from({ length: answer.length + 1 }, (_, at) => Array.from({ length: own.length + 1 }, (_unused, other) => (at ? (other ? 0 : at) : other)))
  for (let at = 1; at <= answer.length; at += 1) for (let other = 1; other <= own.length; other += 1) {
    cost[at][other] = Math.min(cost[at - 1][other] + 1, cost[at][other - 1] + 1, cost[at - 1][other - 1] + (same(answer[at - 1].char, own[other - 1].char) ? 0 : 1))
  }
  const out = [...answer]
  for (let [at, other] = [answer.length, own.length]; at && other;) {
    const [read, mine] = [answer[at - 1], own[other - 1]]
    const alike = same(read.char, mine.char)
    if (cost[at][other] === cost[at - 1][other - 1] + (alike ? 0 : 1)) {
      if (alike && /\p{L}/u.test(mine.char)) out[at - 1] = { ...read, char: mine.char }
      else if (SAME_SHAPE.test(read.char) && mine.small) out[at - 1] = { ...read, char: read.char.toLowerCase() }
      at -= 1
      other -= 1
    } else if (cost[at][other] === cost[at - 1][other] + 1) at -= 1
    else other -= 1
  }
  return out
}
