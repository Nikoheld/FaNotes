// Handwriting with lines, bars and drawings on, under and through it: what must stay text, and what is crossed out.
//
// Separate from the benchmark pages on purpose: bars are drawn here the way a hand does, at a random height and slope, in
// one or two strokes, before or after the words. Letters from the writers of recognition-bench-ink.json (UJI Pen Characters
// v2) and the traced joined lines of ScaDS.AI (both CC BY 4.0). No user's notes.
import { Page } from './recognition-bench-pages.mjs'

const SIZE = 15
const bounds = (strokes) => {
  const points = strokes.flatMap((stroke) => stroke.points)
  return { left: Math.min(...points.map((p) => p.x)), right: Math.max(...points.map((p) => p.x)), top: Math.min(...points.map((p) => p.y)), bottom: Math.max(...points.map((p) => p.y)) }
}

class MarkedPage extends Page {
  constructor(seed) { super(seed); this.struck = new Set() }

  /** Words on one line. Returns the box and the strokes of each. */
  words(glyphs, text, { x = 90, y, size = SIZE, gap = 1 }) {
    const line = this.lines.length
    let cursor = x
    const out = text.split(' ').map((word) => {
      const from = this.strokes.length
      cursor = this.write(glyphs, word, { x: cursor, y, size }) + size * (1 + this.random() * 0.4) * gap
      this.lines.length = line
      const strokes = this.strokes.slice(from)
      for (const stroke of strokes) stroke.line = line
      return { word, strokes, ...bounds(strokes) }
    })
    this.lines.push(text)
    return out
  }

  /** A hand-drawn bar: a little bent and shaky. Not writing. */
  bar(left, right, y, rise = 0, shake = 0.8) {
    const points = []
    const bend = (this.random() - 0.5) * 3
    const steps = Math.max(6, Math.round((right - left) / 12))
    for (let step = 0; step <= steps; step += 1) {
      const part = step / steps
      points.push({ x: left + (right - left) * part, y: y - rise * part + bend * Math.sin(part * Math.PI) + (this.random() - 0.5) * shake })
    }
    this.ink(points, -1)
    return this.strokes.at(-1)
  }

  /** Crosses `word` out at `height` x-heights above its baseline `y`. */
  strike(word, y, height, size = SIZE) {
    const twice = this.random() < 0.3
    for (const offset of twice ? [-0.12, 0.14] : [0]) {
      this.struck.add(this.bar(word.left - size * 0.3 * this.random(), word.right + size * 0.4 * this.random(), y - size * (height + offset), (this.random() - 0.4) * size * 0.3))
    }
    for (const stroke of word.strokes) this.struck.add(stroke)
  }

  /**
   * One word with a single bar for neighbouring t and f, as many write `tt`, `ttl` or `fff`: the writer's own cross strokes
   * give way to one over all of them, drawn at the end of the word. `spacing` is the room between the letters.
   */
  sharedCross(glyphs, word, { x, y, size = SIZE, spacing }) {
    const line = this.lines.length
    const letters = []
    let cursor = x
    for (const char of word) {
      const from = this.strokes.length
      this.write(glyphs, char, { x: cursor, y, size })
      this.lines.length = line
      const strokes = this.strokes.slice(from)
      for (const stroke of strokes) stroke.line = line
      const box = bounds(strokes)
      letters.push({ char, strokes, box })
      cursor = box.right + size * spacing * (0.8 + this.random() * 0.4)
    }
    this.lines.push(word)
    for (const { index, 0: run } of word.matchAll(/[tf]{2,}l?/gu)) {
      const joined = letters.slice(index, index + run.length)
      const crosses = joined.flatMap(({ char, strokes }) => (char === 'l' ? [] : strokes.filter((stroke) => {
        const box = bounds([stroke])
        return box.right - box.left > (box.bottom - box.top) * 1.5
      })))
      const level = crosses.length
        ? crosses.map((stroke) => bounds([stroke])).reduce((sum, box) => sum + (box.top + box.bottom) / 2, 0) / crosses.length
        : y - size * 1.1
      this.strokes = this.strokes.filter((stroke) => !crosses.includes(stroke))
      this.bar(joined[0].box.left - size * 0.2, joined.at(-1).box.right + size * 0.2, level, (this.random() - 0.4) * size * 0.2).line = line
    }
  }

  marked(id) {
    const page = this.done(id, 'marks', 'de')
    return { ...page, order: this.order, heights: this.heights, struck: this.strokes.flatMap((stroke, index) => (this.struck.has(stroke) ? [index] : [])) }
  }
}

const seedOf = (name) => [...name].reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16_777_619) >>> 0, 2_166_136_261)

/**
 * Every case for every writer, `rounds` times with other bars and other samples of the letters. `text`: all writing must be
 * read. `crossed`: `struck` holds the strokes of crossed-out words. `order`: the true lines in reading order.
 */
export const markedPages = (ink, traced, rounds = 3) => Array.from({ length: rounds }, (_, round) => markedRound(ink, traced, round)).flat()

const markedRound = (ink, traced, round) => {
  const pages = []
  const writers = Object.entries(ink.writers)
  const add = (kind, name, build) => {
    const page = new MarkedPage(seedOf(`${name}/${round}`))
    build(page)
    pages.push({ ...page.marked(`${name}/${round}`), expect: kind, name: name.split('/')[0] })
  }
  writers.forEach(([id, glyphs]) => {
    const text = (name, build) => add('text', `${name}/${id}`, build)
    for (const high of [0, 0.2, 0.33, 0.5]) {
      text(`written on drawn lines, ${high} above the baseline`, (page) => {
        for (let row = 0; row < 3; row += 1) page.bar(80, 800, 200 + row * 64 - SIZE * high)
        ;['Heute war ein langer Tag', 'in der Schule und im Wald', 'Morgen schreiben wir'].forEach((line, row) => page.words(glyphs, line, { y: 200 + row * 64 }))
      })
    }
    text('a word written into a gap', (page) => {
      page.words(glyphs, 'Der Hund ist', { y: 200 })
      page.bar(330, 470, 198)
      page.words(glyphs, 'und klein', { x: 500, y: 200 })
      page.words(glyphs, 'braun', { x: 345, y: 203 })
    })
    text('a form filled in', (page) => {
      page.words(glyphs, 'Name:', { y: 200 })
      page.bar(200, 520, 197)
      page.words(glyphs, 'Anna Keller', { x: 215, y: 202 })
    })
    for (const rise of [0.2, 0.35, 0.45]) {
      text(`an underline that rises to ${rise}`, (page) => ['Aufgabe', 'Hausaufgaben', 'Wichtig'].forEach((word, row) => {
        const y = 200 + row * 90
        const [box] = page.words(glyphs, word, { y })
        page.bar(box.left - 4, box.right + 6, y + SIZE * 0.05, SIZE * rise)
      }))
    }
    // At 0.3 and higher an underline cannot be told from a low strike any more (4 of 144 pages lose a word at 0.3).
    for (const high of [0.1, 0.2]) {
      text(`an underline drawn ${high} above the baseline`, (page) => ['Aufgabe', 'Hausaufgaben', 'Wichtig', 'Lernziele'].forEach((word, row) => {
        const y = 200 + row * 90
        const [box] = page.words(glyphs, word, { y })
        page.bar(box.left - 4, box.right + 6, y - SIZE * high, SIZE * (page.random() - 0.5) * 0.15)
      }))
    }
    text('a sum line at the feet of the last number', (page) => {
      for (const [row, number] of ['247', '1385', '962'].entries()) page.words(glyphs, number, { x: 200, y: 200 + row * 44 })
      page.bar(180, 290, 288 - SIZE * 0.2)
      page.words(glyphs, '2594', { x: 200, y: 336 })
    })
    text('an underline through the descenders', (page) => ['jung gegangen', 'typisch peinlich'].forEach((line, row) => {
      const y = 200 + row * 90
      const words = page.words(glyphs, line, { y })
      page.bar(words[0].left, words[1].right, y + SIZE * 0.3)
    }))
    text('a correction above a word before it is crossed out', (page) => {
      const before = page.words(glyphs, 'Der Fluss ist', { y: 200 })
      const [old] = page.words(glyphs, 'breit', { x: before[2].right + SIZE * 1.2, y: 200 })
      page.words(glyphs, 'lang', { x: old.left, y: 200 - SIZE * 2.3, size: 11 })
      page.strike(old, 200, 0.5)
    })
    text('crossed out, but the times of the strokes are lost', (page) => {
      const words = page.words(glyphs, 'Das Wasser ist warm', { y: 200 })
      page.strike(words[1], 200, 0.5)
    })
    for (const size of [30, 50, 70]) {
      text(`a letter of size ${size} over small writing`, (page) => {
        page.words(glyphs, 'A', { y: 190, size })
        ;['Das Mittelalter dauerte', 'etwa tausend Jahre und', 'viele Menschen lebten', 'auf dem Land'].forEach((line, row) => page.words(glyphs, line, { x: 100, y: 260 + row * 52, size: 12 }))
      })
      text(`a letter of size ${size} beside small writing`, (page) => {
        page.words(glyphs, 'A', { y: 190, size })
        ;['Das Mittelalter dauerte', 'etwa tausend Jahre und', 'viele Menschen lebten', 'auf dem Land'].forEach((line, row) => page.words(glyphs, line, { x: 330, y: 110 + row * 52, size: 12 }))
      })
    }
    text('a heading of size 60 over small writing', (page) => {
      page.words(glyphs, 'Test', { y: 190, size: 60 })
      ;['Das Mittelalter dauerte', 'etwa tausend Jahre und', 'viele Menschen lebten'].forEach((line, row) => page.words(glyphs, line, { x: 100, y: 270 + row * 52, size: 12 }))
    })
    text('labels that touch a curve', (page) => {
      page.drawing(420, 120, 330, 260)
      const curve = page.strokes[3].points
      const label = (word, point, dx, dy) => page.words(glyphs, word, { x: point.x + dx, y: point.y + dy, size: 12 })
      label('max', curve[Math.floor(curve.length / 2)], -18, -3)
      label('steil', curve[Math.floor(curve.length * 0.25)], 2, 4)
      ;['Die Kurve steigt', 'und sinkt am Ende', 'wieder auf null'].forEach((line, row) => page.words(glyphs, line, { x: 60, y: 160 + row * 62, size: 14 }))
    })
    for (const drawn of [true, false]) {
      text(`a word list ${drawn ? 'in a drawn grid' : 'without a grid'}, written column by column`, (page) => {
        if (drawn) {
          for (let row = 0; row <= 4; row += 1) page.bar(80, 620, 170 + row * 62)
          for (const x of [80, 350, 620]) page.ink(Array.from({ length: 24 }, (_, step) => ({ x: x + page.random(), y: 170 + (248 * step) / 23 })), -1)
        }
        const [left, right] = [['Hund', 'Katze', 'Vogel', 'Baum'], ['dog', 'cat', 'bird', 'tree']]
        left.forEach((word, row) => page.words(glyphs, word, { x: 100, y: 212 + row * 62 }))
        right.forEach((word, row) => page.words(glyphs, word, { x: 370, y: 214 + row * 62 }))
        page.order = [0, 4, 1, 5, 2, 6, 3, 7]
      })
    }
    // The horizontal lines pass between two rows of words that reach towards each other.
    for (const height of [34, 40, 48, 60]) {
      const grid = (page, rows, feet) => {
        rows.forEach((row, at) => row.forEach((word, column) => page.words(glyphs, word, { x: 100 + column * 190, y: 200 + (at + feet) * height })))
        for (let row = 0; row <= rows.length; row += 1) page.bar(80, 460, 200 + row * height)
        for (const x of [80, 270, 460]) page.ink(Array.from({ length: 24 }, (_, step) => ({ x: x + page.random(), y: 200 + (rows.length * height * step) / 23 })), -1)
      }
      text(`a grid of ${height} pixel rows drawn after the words`, (page) => grid(page, [['Tag', 'jung'], ['Hut', 'halb'], ['gelb', 'Bild'], ['Fluss', 'Tal']], 0.68))
      text(`a grid of ${height} pixel rows drawn after the numbers`, (page) => grid(page, [['17', '204'], ['39', '58'], ['46', '971'], ['83', '62']], 0.68))
    }
    for (const spacing of [0.2, 0.5, 0.62, 0.75, 0.9]) {
      text(`one cross stroke over tt, ttl and fff, letters ${spacing} apart`, (page) => ['little', 'bottle', 'kettle', 'Mittler', 'Wettlauf', 'Schifffahrt', 'Blatt']
        .forEach((word, row) => page.sharedCross(glyphs, word, { x: 100, y: 200 + row * 64, spacing })))
    }
    text('a word list with articles, written column by column', (page) => {
      const [left, right] = [['der Hund', 'die Katze', 'der Vogel', 'das Haus'], ['dog', 'cat', 'bird', 'house']]
      left.forEach((word, row) => page.words(glyphs, word, { x: 100, y: 212 + row * 62 }))
      right.forEach((word, row) => page.words(glyphs, word, { x: 420, y: 214 + row * 62 }))
      page.order = [0, 4, 1, 5, 2, 6, 3, 7]
    })
    text('two columns of text on lined paper', (page) => {
      const [left, right] = [['Wasser ist wichtig', 'für alle Pflanzen', 'und für die Tiere', 'auf der Erde'], ['Ohne Licht wächst', 'im Wald fast nichts', 'am Boden ist es', 'meistens dunkel']]
      left.forEach((line, row) => page.words(glyphs, line, { x: 80, y: 212 + row * 62 }))
      right.forEach((line, row) => page.words(glyphs, line, { x: 680, y: 212 + row * 62 }))
      page.order = [0, 1, 2, 3, 4, 5, 6, 7]
    })
    add('crossed', `crossed-out words/${id}`, (page) => {
      ['Der Fluss ist breit lang', 'Morgen fahren wir spazieren baden', 'Das Wasser war kalt warm'].forEach((line, row) => {
        const y = 200 + row * 80
        const words = page.words(glyphs, line, { y })
        // The middle of small letters, give or take what a hand does.
        const height = 0.5 + (page.random() + page.random() - 1) * 0.35
        page.strike(words.at(-2), y, height)
        ;(page.heights ??= []).push(height)
      })
    })
  })
  traced.filter((entry) => entry.name.startsWith('scads-test-')).forEach((entry) => {
    const joined = (name, build) => add('text', `${name}/${entry.name}`, (page) => {
      page.traced(entry, { x: 70, y: 200, height: 52 })
      build(page, bounds(page.strokes))
    })
    // Where the letters stand: half of all ink of a line lies above its middle, the baseline a little below it.
    const feet = (page) => { const ys = page.strokes.flatMap((stroke) => stroke.points.map((p) => p.y)).sort((a, b) => a - b); return ys[Math.floor(ys.length * 0.82)] }
    joined('joined writing underlined at the baseline', (page, box) => page.bar(box.left, box.right, feet(page)))
    joined('joined writing underlined word by word', (page, box) => {
      const y = feet(page)
      for (let x = box.left; x + 60 < box.right; x += 150) page.bar(x, Math.min(box.right, x + 130), y, 3)
    })
  })
  for (const page of pages) if (page.expect === 'text' && page.name.includes('times of the strokes are lost')) for (const stroke of page.strokes) for (const point of stroke.points) point.t = 0
  return pages
}
