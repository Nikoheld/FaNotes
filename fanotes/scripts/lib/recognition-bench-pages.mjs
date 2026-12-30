// The pages of the recognition benchmark: whole pages of handwriting whose text and whose lines are known stroke by stroke.
//
// Letters come from real pens: UJI Pen Characters v2 (12 writers) and the traced German lines of ScaDS.AI (both CC BY 4.0).
// The pages are composed from them, so every stroke knows its line. Two sets that share no writer, no sentence and no
// traced line: `tune` may be looked at while the engine is changed, `held` is only measured.
// Synthetic and openly licensed data only; never a user's notes.

export const BENCH_WRITERS = {
  tune: ['trn_UJI_W01', 'trn_UJI_W04', 'trn_UJI_W08', 'trn_UPV_W17', 'trn_UPV_W31', 'trn_UPV_W46'],
  held: ['tst_UJI_W12', 'tst_UJI_W13', 'tst_UJI_W15', 'tst_UPV_W18', 'tst_UPV_W33', 'tst_UPV_W48'],
}

export const PAGE = { width: 1240, height: 1754 }

const mulberry = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let value = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296
}

// ---- Glyphs the data set lacks, in x-heights (1 = x-height, y up from the baseline) ---------------
const EXTRA = {
  'ß': [[[0.05, -0.3], [0.1, 0.9], [0.25, 1.7], [0.6, 1.85], [0.8, 1.5], [0.6, 1.1], [0.4, 0.95], [0.85, 0.7], [0.9, 0.25], [0.6, 0], [0.35, 0.08]]],
  '=': [[[0, 0.75], [0.9, 0.77]], [[0.02, 0.35], [0.92, 0.36]]],
  '+': [[[0, 0.6], [0.9, 0.62]], [[0.45, 1.05], [0.46, 0.12]]],
  '/': [[[0, -0.1], [0.6, 1.9]]],
  '×': [[[0.05, 0.2], [0.75, 0.95]], [[0.75, 0.2], [0.05, 0.95]]],
}

const umlaut = (glyphs, base, dotted, pick) => {
  const body = pick(glyphs[base])
  const donor = pick(glyphs[dotted])
  if (!body || !donor) return null
  // The two dots of the writer's own ü, centred over the vowel.
  const tops = donor.s.map((stroke) => ({ stroke, low: Math.max(...stroke.filter((_, index) => index % 2 === 1)) }))
  let dots = tops.filter((entry) => entry.low < -1000).map((entry) => entry.stroke)
  // A writer whose ü carries its dots low or in one stroke with the letter gets two short ticks.
  if (!dots.length) dots = [[0, -1500, 40, -1380], [380, -1510, 420, -1390]]
  const bodyTop = Math.min(...body.s.flatMap((stroke) => stroke.filter((_, index) => index % 2 === 1)))
  const xs = dots.flatMap((stroke) => stroke.filter((_, index) => index % 2 === 0))
  const low = Math.max(...dots.flatMap((stroke) => stroke.filter((_, index) => index % 2 === 1)))
  const shiftX = body.w / 2 - (Math.min(...xs) + Math.max(...xs)) / 2
  const shiftY = Math.min(0, bodyTop - 180 - low)
  return { w: body.w, s: [...body.s, ...dots.map((stroke) => stroke.map((value, index) => Math.round(value + (index % 2 === 0 ? shiftX : shiftY))))] }
}

export const glyphFor = (glyphs, char, random) => {
  const pick = (variants) => variants?.[Math.floor(random() * variants.length)]
  if (glyphs[char]) return pick(glyphs[char])
  if (EXTRA[char]) {
    const strokes = EXTRA[char].map((path) => path.flatMap(([x, y]) => [Math.round((x + (random() - 0.5) * 0.06) * 1000), Math.round(-(y + (random() - 0.5) * 0.06) * 1000)]))
    return { w: Math.max(...strokes.flatMap((stroke) => stroke.filter((_, index) => index % 2 === 0))), s: strokes }
  }
  const pair = { 'ä': ['a', 'ü'], 'ö': ['o', 'ü'], 'Ä': ['A', 'Ü'], 'Ö': ['O', 'Ü'] }[char]
  return pair ? umlaut(glyphs, pair[0], pair[1], pick) : null
}

/** A page under construction. Strokes carry the number of their true line, or -1 for ink that is no writing. */
export class Page {
  constructor(seed) {
    this.random = mulberry(seed)
    this.strokes = []
    this.lines = []
  }

  ink(points, line) {
    if (points.length) this.strokes.push({ points, line })
  }

  /**
   * Writes one line of text. `size` is the x-height in page pixels, `slope` the rise per pixel, `slant` the lean.
   * `~word~` is crossed out: its ink stays, the truth does not contain it. `^2` raises the next character.
   */
  write(glyphs, text, { x, y, size = 15, slope = 0, slant = 0, gap = 1 }) {
    const line = this.lines.length
    const truth = text.replace(/~[^~]*~ ?/gu, '').replace(/\^(.)/gu, (_, char) => ({ 2: '²', 3: '³' }[char] ?? char)).trim()
    let cursor = x
    let crossed = null
    let firstCrossed = 0
    const place = (gx, gy) => ({ x: gx + slant * (y - gy), y: gy - slope * (gx - x) })
    const chars = [...text]
    for (let index = 0; index < chars.length; index += 1) {
      let char = chars[index]
      if (char === ' ') { cursor += size * (1.05 + this.random() * 0.35) * gap; continue }
      if (char === '~') {
        if (crossed === null) { crossed = cursor; firstCrossed = this.strokes.length; continue }
        for (let stroke = 0; stroke < 2; stroke += 1) {
          const height = y - size * (0.35 + stroke * 0.3)
          const points = []
          for (let step = 0; step <= 12; step += 1) points.push(place(crossed - size * 0.2 + ((cursor - crossed) * step) / 12, height + (this.random() - 0.5) * size * 0.22))
          this.ink(points, line)
        }
        for (const stroke of this.strokes.slice(firstCrossed)) stroke.struck = true
        crossed = null
        continue
      }
      let scale = size / 1000
      let raise = 0
      if (char === '^') { index += 1; char = chars[index]; scale *= 0.62; raise = size * 1.05 }
      const glyph = glyphFor(glyphs, char, this.random)
      if (!glyph) throw new Error(`no glyph for ${JSON.stringify(char)} in ${JSON.stringify(text)}`)
      const wobble = (this.random() - 0.5) * size * 0.1
      for (const stroke of glyph.s) {
        const points = []
        for (let at = 0; at < stroke.length; at += 2) points.push(place(cursor + stroke[at] * scale, y - raise + wobble + stroke[at + 1] * scale))
        this.ink(points, line)
      }
      cursor += glyph.w * scale + size * (0.2 + this.random() * 0.12)
    }
    this.lines.push(truth)
    return cursor
  }

  /** A real traced line (ScaDS), scaled so that its ink is `height` pixels tall. */
  traced(entry, { x, y, height }) {
    const line = this.lines.length
    const ys = entry.strokes.flat().map((point) => point[1] * entry.sourceHeight)
    const top = Math.min(...ys)
    const right = Math.max(...entry.strokes.flat().map((point) => point[0])) * entry.sourceWidth
    const scale = Math.min(height / (Math.max(...ys) - top), (PAGE.width - x - 30) / right)
    for (const stroke of entry.strokes) this.ink(stroke.map(([px, py]) => ({ x: x + px * entry.sourceWidth * scale, y: y + (py * entry.sourceHeight - top) * scale })), line)
    this.lines.push(entry.truth)
  }

  /** A hand-drawn figure: an axis cross with a curve, a labelled box and an arrow. Not writing. */
  drawing(x, y, width, height) {
    const wobble = (value) => value + (this.random() - 0.5) * 3
    const path = (points) => {
      const out = []
      for (let index = 1; index < points.length; index += 1) {
        for (let step = 0; step < 16; step += 1) out.push({ x: wobble(points[index - 1][0] + ((points[index][0] - points[index - 1][0]) * step) / 16), y: wobble(points[index - 1][1] + ((points[index][1] - points[index - 1][1]) * step) / 16) })
      }
      out.push({ x: points.at(-1)[0], y: points.at(-1)[1] })
      this.ink(out, -1)
    }
    path([[x, y], [x, y + height]])
    path([[x - 12, y + height - 14], [x + width, y + height - 14]])
    path([[x - 8, y + 14], [x, y], [x + 8, y + 14]])
    const curve = []
    for (let step = 0; step <= 24; step += 1) curve.push([x + 10 + ((width - 40) * step) / 24, y + height - 20 - (height - 60) * Math.sin((step / 24) * Math.PI)])
    path(curve)
    path([[x + width * 0.55, y + 8], [x + width * 0.95, y + 8], [x + width * 0.95, y + height * 0.3], [x + width * 0.55, y + height * 0.3], [x + width * 0.55, y + 8]])
  }

  done(id, kind, language) {
    const strokes = this.strokes.map((stroke, index) => ({
      id: `bench-${index}`,
      color: '#111111',
      width: 2.4,
      tool: 'pen',
      points: stroke.points.map((point, at) => ({ x: point.x / PAGE.width, y: point.y / PAGE.height, t: index * 400 + at * 8, pressure: 0.5 })),
    }))
    return { id, kind, language, width: PAGE.width, height: PAGE.height, strokes, strokeLines: this.strokes.map((stroke) => stroke.line), struck: this.strokes.map((stroke) => stroke.struck === true), lines: this.lines, truth: this.lines.filter(Boolean).join('\n') }
  }
}

// ---- Texts. No sentence appears in both sets. ------------------------------------------------------
const TEXT = {
  tune: {
    german: ['Die Pflanzen brauchen Licht', 'und Wasser zum Wachsen.', 'Im Frühling blühen die Bäume,', 'später fallen die Blätter ab.', 'Größere Äste bleiben stehen.'],
    english: ['The weather was cold and dark', 'when we left the station.', 'Nobody knew the way home,', 'so we asked an old man.'],
    mixed: ['Das Meeting beginnt um 9:30', 'Please bring your laptop', 'Danach essen wir gemeinsam', 'and talk about the project'],
    formula: ['Wir lösen die Gleichung', '3x + 5 = 20', 'x = 15 / 3', 'a^2 + b^2 = c^2', 'Das Ergebnis ist richtig.'],
    crossed: ['Der Fluss ist ~breit~ lang', 'und fliesst nach ~Süden~ Norden', 'Im Winter ~war~ ist er gefroren'],
    slanted: ['Heute war ein langer Tag', 'in der Schule und im Wald', 'Morgen schreiben wir Deutsch'],
    heading: ['Geschichte', 'Das Mittelalter dauerte etwa tausend Jahre', 'Viele Menschen lebten auf dem Land', 'Städte wurden erst später wichtig'],
    left: ['Vorteile', 'billig', 'schnell gebaut', 'leicht zu tragen'],
    right: ['Nachteile', 'geht oft kaputt', 'nicht sehr schön', 'macht viel Lärm'],
    beside: ['Die Kurve steigt zuerst', 'und sinkt am Ende wieder', 'Der höchste Punkt liegt', 'genau in der Mitte'],
    dense: ['Typische Fehler beim Lesen', 'liegen häufig am Zeilenabstand', 'Jeder Bogen hängt nach unten', 'und berührt die nächste Zeile', 'Trotzdem soll alles stimmen'],
    table: [['Hund', 'dog'], ['Katze', 'cat'], ['Vogel', 'bird'], ['Baum', 'tree']],
    list: ['1. Milch und Brot kaufen', '2. Oma anrufen', '3. Velo reparieren', '4. Um 18:15 Training'],
  },
  held: {
    german: ['Der Vulkan war lange ruhig,', 'doch plötzlich bebte die Erde.', 'Die Bewohner mußten fliehen', 'und ließen ihre Häuser zurück.', 'Überall lag graue Asche.'],
    english: ['My brother plays the guitar', 'almost every evening after work.', 'Sometimes our neighbours listen', 'and open their windows.'],
    mixed: ['Unser Team trifft sich morgen', 'The results look very good', 'Wir prüfen noch die Zahlen', 'before we send the report'],
    formula: ['Berechne nun die Fläche', '7y - 4 = 31', 'y = 35 / 7', 'r^2 + 9 = 25', 'Damit ist alles bewiesen.'],
    crossed: ['Die Königin ~lebte~ wohnte im Schloss', 'mit ~vier~ drei Kindern und Hunden', 'Das Volk war ~nicht~ zufrieden'],
    slanted: ['Am Abend sitzen wir am Feuer', 'und hören den Grillen zu', 'Niemand denkt an die Arbeit'],
    heading: ['Chemie', 'Wasser besteht aus zwei verschiedenen Stoffen', 'Beim Kochen verdampft die Flüssigkeit', 'Eis schwimmt immer an der Oberfläche'],
    left: ['Sommer', 'lange Tage', 'baden gehen', 'reife Früchte'],
    right: ['Winter', 'frühe Nacht', 'Schlitten fahren', 'warme Suppe'],
    beside: ['Das Gebäude hat vier Türme', 'und einen grossen Hof', 'Links wohnte der Wächter', 'rechts lagen die Ställe'],
    dense: ['Zwischen engen Zeilen gibt es', 'kaum Platz für lange Bögen', 'Giraffen fressen junge Zweige', 'ganz oben an hohen Bäumen', 'Löwen liegen lieber darunter'],
    table: [['Fenster', 'window'], ['Stuhl', 'chair'], ['Tisch', 'table'], ['Boden', 'floor']],
    list: ['1. Zimmer aufräumen', '2. Brief an Jakob schreiben', '3. Pflanzen giessen', '4. Zug um 16:42 nehmen'],
  },
}

/** All pages of one set. `ink` is recognition-bench-ink.json, `traced` the ScaDS cases of ink-recognition-cases.json. */
export const benchPages = (set, ink, traced) => {
  const texts = TEXT[set]
  const names = BENCH_WRITERS[set]
  const seed = set === 'tune' ? 1000 : 5000
  const writer = (index) => ink.writers[names[index % names.length]]
  const pages = []
  const add = (id, kind, language, build) => {
    const page = new Page(seed + (kind === 'table' ? 900 : pages.filter((entry) => entry.kind !== 'table').length) * 37)
    build(page)
    pages.push(page.done(`${set}-${id}`, kind, language))
  }
  const block = (page, glyphs, lines, { x = 90, y = 160, size = 15, leading = 4.2, ...style }) => lines.forEach((text, index) => page.write(glyphs, text, { x: x + (page.random() - 0.5) * size, y: y + index * size * leading, size, ...style }))

  // Every writer once with plain German, so the styles weigh the same.
  for (let index = 0; index < names.length; index += 1) add(`german-${index}`, 'german', 'de', (page) => block(page, writer(index), texts.german, { slant: [0, 0.15, -0.1, 0.25, 0, 0.1][index] }))
  add('english', 'english', 'en', (page) => block(page, writer(1), texts.english, {}))
  add('english-slant', 'english', 'en', (page) => block(page, writer(4), texts.english, { slant: 0.2, size: 18 }))
  add('mixed', 'mixed', 'de', (page) => block(page, writer(2), texts.mixed, {}))
  add('list', 'mixed', 'de', (page) => block(page, writer(5), texts.list, {}))
  add('formula-a', 'formula', 'de', (page) => block(page, writer(3), texts.formula, { leading: 5 }))
  add('formula-b', 'formula', 'de', (page) => block(page, writer(0), texts.formula, { size: 20, leading: 4.6 }))
  add('crossed-a', 'crossed-out', 'de', (page) => block(page, writer(1), texts.crossed, {}))
  add('crossed-b', 'crossed-out', 'de', (page) => block(page, writer(5), texts.crossed, { size: 18 }))
  add('rising', 'slanted-lines', 'de', (page) => block(page, writer(0), texts.slanted, { slope: 0.09, y: 260 }))
  add('falling', 'slanted-lines', 'de', (page) => block(page, writer(4), texts.slanted, { slope: -0.12, size: 17 }))
  add('small', 'small', 'de', (page) => block(page, writer(2), texts.german, { size: 7, leading: 3.8 }))
  add('large', 'large', 'de', (page) => block(page, writer(3), texts.slanted, { size: 30, x: 60, gap: 0.9 }))
  add('heading', 'mixed-size', 'de', (page) => {
    page.write(writer(1), texts.heading[0], { x: 90, y: 180, size: 40 })
    block(page, writer(1), texts.heading.slice(1), { y: 270, size: 12 })
  })
  add('heading-note', 'mixed-size', 'de', (page) => {
    page.write(writer(5), texts.heading[0], { x: 120, y: 170, size: 34 })
    block(page, writer(5), texts.heading.slice(1), { y: 250, size: 9, leading: 4 })
  })
  for (const [id, index, size] of [['columns-a', 3, 14], ['columns-b', 2, 17]]) {
    // Reading order: the left column, then the right one.
    add(id, 'two-columns', 'de', (page) => {
      block(page, writer(index), texts.left, { x: 90, size })
      block(page, writer(index), texts.right, { x: 700, y: 166, size })
    })
  }
  add('beside-a', 'beside-drawing', 'de', (page) => {
    block(page, writer(0), texts.beside, { x: 80, size: 14 })
    page.drawing(760, 90, 330, 260)
  })
  add('beside-b', 'beside-drawing', 'de', (page) => {
    page.drawing(110, 110, 300, 250)
    block(page, writer(4), texts.beside, { x: 520, size: 14 })
  })
  add('dense-a', 'dense', 'de', (page) => block(page, writer(1), texts.dense, { leading: 2.7 }))
  add('dense-b', 'dense', 'de', (page) => block(page, writer(3), texts.dense, { leading: 2.5, slant: 0.15 }))

  // A word list looks like two columns but is written, and read, row by row.
  add('table', 'table', 'de', (page) => texts.table.forEach(([left, right], index) => {
    page.write(writer(4), left, { x: 90, y: 160 + index * 64, size: 15 })
    page.write(writer(4), right, { x: 520, y: 163 + index * 64, size: 15 })
  }))

  // Real German handwriting, traced from scans: single lines as they are used in a note, and pages of them.
  const german = traced.filter((entry) => entry.name.startsWith('scads-test-'))
  const mine = german.filter((_, index) => (index % 2 === 0) === (set === 'tune'))
  for (let start = 0; start < mine.length; start += 4) {
    add(`traced-${start / 4}`, 'traced', 'de', (page) => mine.slice(start, start + 4).forEach((entry, index) => page.traced(entry, { x: 70, y: 120 + index * 110, height: 52 })))
  }
  return pages
}
