// School pages of the recognition benchmark: German text and maths on one page, in two columns, with boxes, figures,
// fractions, exponents and roots, in several colours and with letters run together. Made up; the pen strokes are those of
// UJI Pen Characters v2 (see recognition-bench-pages.mjs). `tune` and `held` share no writer, sentence or formula.
import { BENCH_WRITERS, glyphFor, Page, PAGE } from './recognition-bench-pages.mjs'

const BLACK = '#111111'
const BLUE = '#3b4cc8'
const RED = '#dc3c64'

/** `{ over, under }` is a fraction, `{ root }` a square root; everything else is text, `^` raises the next character. */
const plain = (parts) => parts.map((part) => {
  if (typeof part === 'string') return part.replace(/\^(.)/gu, (_, char) => ({ 2: '²', 3: '³' }[char] ?? `^${char}`))
  const inner = (value) => { const text = plain(value).trim(); return /^[\p{L}\p{Nd}²³]+$/u.test(text) ? text : `(${text})` }
  if (part.root) return `√${inner(part.root)}`
  return `${inner(part.over)}/${inner(part.under)}`
}).join('')

const SIGNS = {
  '±': [[[0, 0.75], [0.8, 0.76]], [[0.4, 1.15], [0.41, 0.35]], [[0.02, 0.05], [0.82, 0.06]]],
  '·': [[[0.05, 0.55], [0.1, 0.5]]],
  '|': [[[0, 1.8], [0.04, -0.4]]],
}

class SchoolPage extends Page {
  constructor(seed, glyphs, hasty) {
    super(seed)
    this.glyphs = glyphs
    this.hasty = hasty
    this.color = BLACK
    this.gap = 1 // how wide the gaps between words are
    this.slant = 0 // how far the bars of fractions rise, per length
  }

  ink(points, line) {
    super.ink(points, line)
    if (points.length) this.strokes.at(-1).color = this.color
  }

  sign(char, x, y, size, line) {
    let right = 0
    for (const path of SIGNS[char]) {
      this.ink(path.flatMap(([px, py], at) => {
        const from = path[Math.max(0, at - 1)]
        return [0.34, 0.67, 1].slice(at ? 0 : 2).map((share) => ({ x: x + (from[0] + (px - from[0]) * share + (this.random() - 0.5) * 0.05) * size, y: y - (from[1] + (py - from[1]) * share + (this.random() - 0.5) * 0.05) * size }))
      }), line)
      right = Math.max(right, ...path.map(([px]) => px))
    }
    return x + right * size
  }

  /** Writes text from `x` on the baseline `y`; returns where it ends. */
  text(text, x, y, size, line) {
    let cursor = x
    let open = null // the last stroke of the letter before, when the pen stayed down
    const chars = [...text]
    for (let index = 0; index < chars.length; index += 1) {
      let char = chars[index]
      if (char === ' ') { cursor += size * (0.95 + this.random() * 0.5) * this.gap; open = null; continue }
      let scale = size / 1000
      let raise = 0
      if (char === '^') { index += 1; char = chars[index]; scale *= 0.6 + this.random() * 0.15; raise = size * (0.95 + this.random() * 0.25) }
      if (SIGNS[char]) { cursor = this.sign(char, cursor, y, size, line) + size * 0.25; open = null; continue }
      const glyph = glyphFor(this.glyphs, char, this.random)
      if (!glyph) throw new Error(`no glyph for ${JSON.stringify(char)} in ${JSON.stringify(text)}`)
      const wobble = (this.random() - 0.5) * size * (this.hasty ? 0.22 : 0.1)
      const lean = this.hasty ? (this.random() - 0.5) * 0.12 : 0
      const strokes = glyph.s.map((stroke) => {
        const points = []
        for (let at = 0; at < stroke.length; at += 2) points.push({ x: cursor + (stroke[at] - lean * stroke[at + 1]) * scale, y: y - raise + wobble + stroke[at + 1] * scale })
        return points
      })
      const letter = /[a-zäöü]/u.test(char) && !raise
      const [first, ...rest] = strokes
      // Run together: the pen goes on into the next letter when that starts close by.
      if (open && letter && Math.hypot(first[0].x - open.at(-1).x, first[0].y - open.at(-1).y) < size * 1.1 && this.random() < this.hasty) open.push(...first)
      else this.ink(first, line)
      for (const stroke of rest) this.ink(stroke, line)
      open = letter && strokes.length === 1 ? this.strokes.at(-1).points : null
      cursor += glyph.w * scale + size * ((this.hasty ? 0.1 : 0.2) + this.random() * 0.14)
    }
    return cursor
  }

  parts(parts, x, y, size, line) {
    let cursor = x
    for (const part of parts) {
      if (typeof part === 'string') { cursor = this.text(part, cursor, y, size, line); continue }
      const from = this.strokes.length
      if (part.root) {
        const start = cursor + size * 0.75
        const end = this.parts(part.root, start, y, size, line)
        const top = Math.min(...this.strokes.slice(from).flatMap((stroke) => stroke.points.map((point) => point.y))) - size * 0.35
        this.path([[cursor, y - size * 0.55], [cursor + size * 0.18, y - size * 0.65], [cursor + size * 0.36, y + size * 0.12], [cursor + size * 0.62, top], [end, top - size * 0.08]], line, size)
        cursor = end + size * 0.35
        continue
      }
      // Numerator and denominator are written from the left, then moved over and under the middle of the bar.
      const bar = y - size * 0.5
      const write = (list) => {
        const at = this.strokes.length
        const right = this.parts(list, cursor, 0, size * 0.9, line)
        const strokes = this.strokes.slice(at)
        const ys = strokes.flatMap((stroke) => stroke.points.map((point) => point.y))
        return { strokes, width: right - cursor, top: Math.min(...ys), bottom: Math.max(...ys) }
      }
      const over = write(part.over)
      const under = write(part.under)
      const width = Math.max(over.width, under.width) + size * 0.7
      const shift = (block, dy) => block.strokes.forEach((stroke) => stroke.points.forEach((point) => { point.x += (width - block.width) / 2; point.y += dy }))
      shift(over, bar - size * 0.45 - over.bottom)
      shift(under, bar + size * 0.45 - under.top)
      this.path([[cursor, bar], [cursor + width, bar - width * this.slant + (this.random() - 0.5) * size * 0.12]], line, size)
      cursor += width + size * 0.4
    }
    return cursor
  }

  /** One line of text and formulas. */
  row(parts, x, y, size, color = BLACK) {
    this.color = color
    const list = Array.isArray(parts) ? parts : [parts]
    const line = this.lines.length
    this.lines.push(plain(list).trim())
    const end = this.parts(list, x, y, size, line)
    this.color = BLACK
    return end
  }

  path(corners, line, size) {
    const points = []
    corners.forEach(([x, y], at) => {
      const from = corners[Math.max(0, at - 1)]
      const steps = at ? 8 : 1
      for (let step = 1; step <= steps; step += 1) points.push({ x: from[0] + ((x - from[0]) * step) / steps + (this.random() - 0.5) * size * 0.06, y: from[1] + ((y - from[1]) * step) / steps + (this.random() - 0.5) * size * 0.06 })
    })
    this.ink(points, line)
  }

  /** A box around ink: drawn in one go, or as four lines. */
  box(left, top, right, bottom, size, pieces = false) {
    const corners = [[left, top], [right, top], [right, bottom], [left, bottom], [left, top]]
    if (pieces) for (let at = 1; at < 5; at += 1) this.path([corners[at - 1], corners[at]], -1, size)
    else this.path(corners, -1, size)
  }

  /** A right-angled triangle with a name at each side. The names belong to the figure. */
  triangle(x, y, width, height, size, names, pieces = false) {
    const corners = [[x, y], [x, y + height], [x + width, y + height], [x, y]]
    if (pieces) for (let at = 1; at < 4; at += 1) this.path([corners[at - 1], corners[at]], -1, size)
    else this.path(corners, -1, size)
    this.path([[x, y + height - size * 2], [x + size * 2, y + height - size * 2], [x + size * 2, y + height]], -1, size)
    this.text(names[0], x - size * (0.9 + names[0].length), y + height * 0.55, size, -1)
    this.text(names[1], x + width * 0.5 + size * 0.9, y + height * 0.5 - size * 0.4, size, -1)
    this.text(names[2], x + width * 0.45, y + height + size * 1.9, size, -1)
  }

  done(id, kind) {
    const page = super.done(id, kind, 'de')
    page.strokes.forEach((stroke, index) => { stroke.color = this.strokes[index].color ?? BLACK })
    return { ...page, width: PAGE.width, height: PAGE.height }
  }
}

const F = (over, under) => ({ over: [over].flat(), under: [under].flat() })
const R = (...root) => ({ root })

// No sentence and no formula is in both sets.
const TEXT = {
  tune: [
    {
      task: ['b) Ein Boot fährt 12 km den Fluss hinauf und wieder', 'hinab. Hinab dauert es eine halbe Stunde weniger.'],
      left: ['(1) Fluss skizzieren', '(2) Tempo am Ufer', '(3) Zeiten vergleichen:', '(4) mit 2 malnehmen:'],
      right: { first: ['(1) ', 'Zeit = Weg durch Tempo'], box: ['hinauf: v - 3', 'hinab: v + 3'], beside: 'Strom', formula: [F('12', 'v-3'), ' - ', F('12', 'v+3'), ' = ', F('1', '2')], last: [F('12', 'v-3'), ' - ', F('12', 'v+3'), ' = ', F('1', '2'), '  | · 2'] },
      given: ['g = Breite vom Dreieck', 'g + 4 = Höhe davon', 'Dazu kommt ein Quadrat'],
      names: ['g+4', 's', 'g'],
      steps: [['2A = g^2 + 4g + c^2'], ['2A = (g+2)^2 - 4 + c^2'], ['(g+2)^2 = 2A + 4 - c^2'], ['g^2 + 4g + c^2 - 2A = 0'], ['g = ', F(['-4 ± ', R('16-4(c^2-2A)')], '2')]],
      story: ['Ein Zug fährt mit 80 km pro Stunde.', ['Die Zeit ist t = ', F('s', 'v'), ' = ', F('240', '80'), ' = 3'], 'Also dauert die Fahrt drei Stunden.'],
      note: ['Merke: Der Nenner darf', 'niemals gleich null sein.'],
      after: ['Darum prüfen wir zuerst', 'alle Werte von y.'],
      solve: [['3x - 7 = 11'], ['3x = 18'], ['x = ', F('18', '3'), ' = 6'], ['y = ', R('49'), ' = 7'], ['x^2 - 4x + 3 = 0']],
    },
  ],
  held: [
    {
      task: ['c) Zwei Sorten Tee werden gemischt. Ein Kilo davon soll', 'am Ende 15 Franken kosten. Von B nehmen wir 5 Kilo.'],
      left: ['(1) Preise abschreiben', '(2) Menge benennen', '(3) Mischung berechnen:', '(4) Nenner wegbringen:'],
      right: { first: ['(1) ', 'Preis = Kosten pro Kilo'], box: ['Sorte A: 18 m', 'Sorte B: 12 mal 5'], beside: 'Probe', formula: [F('18m', 'm+5'), ' + ', F('60', 'm+5'), ' = ', F('15', '1')], last: [F('18m', 'm+5'), ' + ', F('60', 'm+5'), ' = ', F('15', '1'), '  | · (m+5)'] },
      given: ['p = fester Wert', 'n - 4 = Schritt zur Seite', 'Wo ist die Kurve null'],
      names: ['y', 'k', 'n-4'],
      steps: [['y = n^2 - 8n + p^2'], ['y = (n-4)^2 - 16 + p^2'], ['(n-4)^2 = y + 16 - p^2'], ['n^2 - 8n + p^2 - y = 0'], ['n = ', F(['8 ± ', R('64-4(p^2-y)')], '2')]],
      story: ['Ein Becken fasst 700 Liter Wasser.', ['Die Dauer ist t = ', F('V', 'q'), ' = ', F('700', '35'), ' = 20'], 'Nach zwanzig Minuten ist es voll.'],
      note: ['Achtung: Eine Wurzel ist', 'nur für positive Zahlen da.'],
      after: ['Deshalb fällt die zweite', 'Lösung hier einfach weg.'],
      solve: [['5n + 8 = 43'], ['5n = 35'], ['n = ', F('35', '5'), ' = 7'], ['k = ', R('81'), ' = 9'], ['n^2 - 6n + 8 = 0']],
    },
  ],
}

/** All school pages of one set. */
export const schoolPages = (set, ink) => {
  const names = BENCH_WRITERS[set]
  const [text] = TEXT[set]
  const pages = []
  const add = (id, kind, writer, hasty, build) => {
    const page = new SchoolPage((set === 'tune' ? 21_000 : 57_000) + pages.length * 53, ink.writers[names[writer]], hasty)
    build(page)
    pages.push(page.done(`${set}-${id}`, kind))
  }
  // A task over the whole width, below it numbered questions at the left and their answers, some in boxes, at the right.
  const exercise = (size, byColumn, pieces, gap = 1) => (page) => {
    const [left, right, top] = [80, 660, 120]
    const step = size * 6.4
    page.gap = gap
    text.task.forEach((line, at) => page.row(line, at ? left + 20 : left - 20, top + at * size * 4.6, size))
    page.gap = 1
    const y = (row) => top + size * 11 + row * step + (row > 2 ? size * 5 : 0) + (row > 1 ? size * 6 : 0)
    const questions = text.left.map((line, row) => () => page.row(line, left, y(row), size, BLUE))
    const answers = [
      () => { page.row(text.right.first.join(''), right, y(0), size, RED) },
      () => {
        page.row('(2)', right, y(1), size)
        const from = right + size * 4
        const end = Math.max(...text.right.box.map((line, at) => page.row(line, from + size, y(1) + at * size * 5, size)))
        page.box(from, y(1) - size * 2.8, end + size * 2, y(1) + size * 6.6, size, pieces)
        page.row(text.right.beside, end + size * 3.5, y(1), size)
      },
      () => {
        page.row('(3)', right, y(2) + size, size)
        const from = right + size * 4
        const end = page.row(text.right.formula, from + size, y(2) + size, size)
        page.box(from, y(2) - size * 3.6, end + size, y(2) + size * 4.6, size, pieces)
      },
      () => { page.row(['(4)  ', ...text.right.last], right, y(3), size) },
    ]
    if (byColumn) [...questions, ...answers].forEach((write) => write())
    else {
      questions.forEach((write, row) => { write(); answers[row]() })
      // The truth is the reading order: the questions first.
      page.sortLines([...text.task, ...text.left.map((line) => plain([line]))])
    }
  }
  const derivation = (size, pieces, gap = 1, slant = 0) => (page) => {
    page.gap = gap
    page.slant = slant
    text.given.forEach((line, at) => page.row(line, 80, 130 + at * size * 4.6, size))
    const top = 130 + 3 * size * 4.6 + size * 0.6
    text.steps.slice(0, -1).forEach((line, at) => page.row(line, 80, top + at * size * 4.9, size))
    page.row(text.steps.at(-1), 80, top + 4 * size * 4.9 + size * 2, size)
    page.triangle(820, 130, size * 13, size * 11, size, text.names, pieces)
  }
  const story = (size) => (page) => {
    page.row(text.story[0], 80, 140, size)
    page.row(text.story[1], 80, 140 + size * 6.6, size)
    page.row(text.story[2], 80, 140 + size * 13.2, size)
    text.solve.forEach((line, at) => page.row(line, 110, 140 + size * 20 + at * size * 6.6, size))
  }
  const boxed = (size, pieces) => (page) => {
    page.row(text.story[0], 80, 130, size)
    const end = Math.max(...text.note.map((line, at) => page.row(line, 110, 130 + size * (6 + at * 4.4), size, RED)))
    page.box(80, 130 + size * 2.6, end + size, 130 + size * 12.2, size, pieces)
    text.after.forEach((line, at) => page.row(line, 80, 130 + size * (16 + at * 4.4), size))
  }
  add('exercise-a', 'exercise', 0, 0, exercise(13, true, false))
  add('exercise-b', 'exercise', 1, 0.5, exercise(12, false, true))
  add('exercise-c', 'exercise', 3, 0.4, exercise(13, false, false))
  add('derivation-a', 'derivation', 4, 0, derivation(15, false))
  add('derivation-b', 'derivation', 5, 0.5, derivation(16, true))
  add('derivation-c', 'derivation', 2, 0.4, derivation(14, false))
  add('story-a', 'text-and-maths', 1, 0, story(15))
  add('story-b', 'text-and-maths', 0, 0.5, story(17))
  add('story-c', 'text-and-maths', 5, 0.3, story(14))
  add('boxed-a', 'boxed', 3, 0.3, boxed(14, false))
  add('boxed-b', 'boxed', 2, 0, boxed(16, true))
  add('boxed-c', 'boxed', 4, 0.5, boxed(15, false))
  // Words far apart, so that gaps in the full lines lie above the strip between the columns; bars that rise.
  add('exercise-d', 'exercise', 4, 0.3, exercise(11, true, false, 2.6))
  add('exercise-e', 'exercise', 5, 0.3, exercise(11, false, true, 2.2))
  add('derivation-d', 'derivation', 3, 0.6, derivation(14, true, 1.4, 0.05))
  return pages
}

/** Puts the lines named in `first` before the others; every line keeps its strokes. */
SchoolPage.prototype.sortLines = function sortLines(first) {
  const order = [...first.map((line) => this.lines.indexOf(line)), ...this.lines.map((_, at) => at).filter((at) => !first.includes(this.lines[at]))]
  const place = new Map(order.map((from, to) => [from, to]))
  this.lines = order.map((from) => this.lines[from])
  for (const stroke of this.strokes) if (stroke.line >= 0) stroke.line = place.get(stroke.line)
}

/** A page with one row; `parts` as above, e.g. `['x = ', { over: ['1'], under: ['2x'] }]`. `tight`: no blanks between words. */
export const rowPage = (parts, glyphs, { hasty = 0, seed = 1, gap = 1 } = {}) => {
  const page = new SchoolPage(seed, glyphs, hasty)
  page.gap = gap
  page.row(parts, 120, 300, 22)
  return page.done('row', 'row')
}
