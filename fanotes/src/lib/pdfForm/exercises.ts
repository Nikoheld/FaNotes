import type { PageGeometry } from './geometry'
import type { RawFormField } from './types'

export type ExerciseSpan = { x: number; end: number; y: number; size: number; font?: string; text: string }

const heading = /(?<!\p{L})(?:aufgaben|übungen|exercises|exercices|esercizi|problems|questions)\b/iu
const command = /(?<!\p{L})(?:stellen\s+sie|stelle|berechnen?|ergänzen?|lösen?|bestimmen?|beantworten?|übersetzen?|gleiche|solve|calculate|complete|balance|simplify|translate|answer|find|calcule[rz]?|résou(?:s|dre|vez)|compl[èe]te[rz]?|équilibre[rz]?|tradui(?:s|re|sez)|calcola(?:te)?|risolvi|risolvete|completa(?:te)?|bilancia(?:te)?|traduci)\b/iu
const exclude = /(?:multiple[ -]choice|choose|select|which of|tick\b|kreuz|wähle|welche .*richtig|choisi|coche|sélectionne|scegli|seleziona|inhaltsverzeichnis|contents|sommaire|indice|literatur|bibliogra|references|lösungen|solutions|answer key)/iu
const marker = /^(\()?([a-z]|\d{1,3}|[ivx]{2,5})([.)])\s*(.+)$/iu
const romans = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii']

// Word may emit the label, punctuation, subscripts and symbol-font arrows as separate text items.
const rowsOf = (spans: ExerciseSpan[]) => {
  const rows: ExerciseSpan[] = []
  spans.sort((a, b) => a.y - b.y)
  for (let i = 0; i < spans.length;) {
    const first = spans[i++]
    const row = [first]
    while (i < spans.length && spans[i].y - first.y <= Math.max(first.size, spans[i].size) * 0.42) row.push(spans[i++])
    row.sort((a, b) => a.x - b.x)
    let line: ExerciseSpan | undefined
    for (const span of row) {
      if (!line || span.x - line.end > line.size * 4) {
        line = { ...span }
        rows.push(line)
      } else {
        line.text += (span.x - line.end > line.size * 0.18 ? ' ' : '') + span.text
        line.end = Math.max(line.end, span.end)
      }
    }
  }
  return rows
}

const labelOf = (line: ExerciseSpan) => {
  const match = marker.exec(line.text)
  if (!match || (match[1] && match[3] !== ')')) return null
  const token = match[2].toLowerCase()
  const numeric = /^\d/u.test(token)
  return {
    ...line, body: match[4], style: (match[1] ?? '') + match[3] + numeric,
    ordinal: numeric ? Number(token) : token.length === 1 ? token.charCodeAt(0) : -1,
    roman: romans.indexOf(token),
  }
}
type Item = NonNullable<ReturnType<typeof labelOf>>

const clear = (geo: PageGeometry, x: number, top: number, end: number, bottom: number) =>
  bottom < geo.height && !geo.ink.any(x, top, end, bottom)
  && !geo.h.some((s) => s.y >= top && s.y <= bottom && s.x1 > x && s.x0 < end)
  && !geo.v.some((s) => s.x >= x && s.x <= end && s.y1 > top && s.y0 < bottom)

/** Only text-layer pages can distinguish an exercise from a choice or a list of references. */
export const exerciseFields = (geo: PageGeometry, spans: ExerciseSpan[]): RawFormField[] => {
  if (spans.length < 3 || spans.length > 4000) return []
  const rows = rowsOf(spans)
  if (!rows.some(({ text }) => heading.test(text) || command.test(text))) return []
  const items = rows.map(labelOf).filter((item): item is Item => item !== null)
  if (items.length < 3 || items.length > 200) return []
  const fields: RawFormField[] = []
  const used = new Set<Item>()
  for (const first of items) {
    if (used.has(first)) continue
    const { x, size } = first
    if (size < 7 || size > 18) continue
    const run = [first]
    let roman = false
    for (const next of items) {
      const prev = run[run.length - 1]
      if (next.y <= prev.y || Math.abs(next.x - x) > size * 0.4) continue
      if (next.y - prev.y > size * 10 || next.y - prev.y < size * 1.3 || next.style !== first.style
        || next.font !== first.font || Math.abs(next.size - size) > 0.5) break
      if (run.length === 1) roman = first.roman >= 0 && next.roman === first.roman + 1
      if (roman ? next.roman !== prev.roman + 1 : next.ordinal < 0 || next.ordinal !== prev.ordinal + 1) break
      run.push(next)
    }
    if (run.length < 3) continue
    for (const item of run) used.add(item)
    const last = run[run.length - 1]
    const context = rows.filter((row) => row.y < first.y && row.y >= first.y - size * 9 && row.x < x + size * 3).slice(-4)
    const prompt = context.map((row) => row.text).join(' ')
    if (exclude.test(prompt) || (!command.test(prompt) && !heading.test(prompt))) continue
    const equations = run.filter(({ body }) => /[=→⇒⇌↔➝]|->|\?\s*$/u.test(body)).length
    if (run.some(({ body }) => /[.…]{3,}|_{3,}|\b(?:19|20)\d{2}\b.*(?:ISBN|doi:)/iu.test(body))) continue
    if (equations < run.length * 0.66) {
      if (!command.test(prompt) || run.some(({ body }) => /[.!;:]$|\b(?:19|20)\d{2}\b/u.test(body))) continue
      // A question followed by short alternatives is a choice, even without boxes or a "choose" verb.
      if (/\?$/u.test(prompt)) continue
    }

    // A parallel column limits the answer width even on rows where that column has no text.
    const beside = rows.filter((row) => row.y >= first.y && row.y <= last.y && row.x > x + size * 4)
    const margin = Math.min(x, ...context.map((row) => row.x), geo.width * 0.12)
    const right = Math.min(geo.width - Math.max(margin, geo.width * 0.05), ...beside.map((row) => row.x - 2.5 * size))
    const candidates: RawFormField[] = []
    for (const [index, item] of run.entries()) {
      const next = run[index + 1]
      const gap = next ? next.y - item.y : item.y - run[index - 1].y
      const left = item.end + size * 0.75
      // A wrapped line or a paragraph between labels breaks the run.
      if (next && rows.some((row) => row.y > item.y && row.y < next.y && row.x < right && row.end > x)) break
      if (right - left < Math.max(size * 6, (right - x) / 3)) continue
      const below = gap >= size * 3.6
        && clear(geo, x + size * 2, item.y + size * 0.5, right, item.y + size * 2.35)
      const start = below ? x + size * 2 : left
      const baseline = item.y + (below ? size * 2 : 0)
      const y = baseline - size
      if (!clear(geo, start, y, right, baseline + size * 0.3)) continue
      candidates.push({ kind: 'line', source: 'text', confidence: 0.8, x: start, y, w: right - start, h: size * 1.3, baseline, exerciseSize: size })
    }
    if (candidates.length >= 3) fields.push(...candidates)
  }
  return fields
}
