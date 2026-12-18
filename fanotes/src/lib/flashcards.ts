/** Spaced repetition for the Lernfragen an AI preview already produces. */

import { locateEmbeddedJsonComment, stringifyForComment } from './embeddedJsonComment'
import { studyCardSources } from './study/cardsModels'

export type FlashCard = {
  id: string
  front: string
  back: string
  ease: number
  intervalDays: number
  due: string
  reps: number
  lapses: number
  /**
   * Lifetime counters for the retention figure (`reps` resets on Again, so it cannot give one). Optional: cards written
   * by older versions or Android lack them and fall back to `reps` / `lapses`.
   */
  correct?: number
  answered?: number
  /** Picture on the front (identification sheets). Derived from the note's study block, never stored with the schedule. */
  frontImage?: string
}

export type FlashGrade = 'again' | 'hard' | 'good' | 'easy'

const MARKER_START = '<!-- fanotes-cards-v1'
const MARKER_END = '-->'

const dayKey = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** The calendar day `days` ahead. A 24-hour step lands on the same day, or skips one, when the clocks change. */
const dayAfter = (now: Date, days: number) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days))

const unescapeHtml = (value: string) => value.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>')

const clean = (value: string) => unescapeHtml(value.replace(/\s+/gu, ' ').trim()).slice(0, 600)

const questionBlocks = (markdown: string) => {
  const section = markdown.split(/^##\s+Lernfragen\s*$/imu)[1] ?? ''
  const body = section.split(/^##\s+/mu)[0] ?? ''
  const cards: Array<{ front: string; back: string }> = []
  const details = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/giu
  for (const match of body.matchAll(details)) {
    const front = clean(match[1] ?? '')
    const back = clean(match[2] ?? '')
    if (front && back) cards.push({ front, back })
  }
  if (cards.length) return cards
  const numbered = /^(?:\d+\.\s+)(.+)$/gmu
  for (const match of body.matchAll(numbered)) {
    const front = clean(match[1] ?? '')
    if (front) cards.push({ front, back: '' })
  }
  return cards
}

export const parseStoredCards = (markdown: string): FlashCard[] => {
  const block = locateEmbeddedJsonComment(markdown, MARKER_START)
  if (!block) return []
  try {
    const parsed = JSON.parse(markdown.slice(block.jsonStart, block.jsonEnd)) as { cards?: unknown }
    if (!Array.isArray(parsed.cards)) return []
    return parsed.cards.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const card = entry as Partial<FlashCard>
      const front = typeof card.front === 'string' ? clean(card.front) : ''
      if (!front) return []
      return [{
        id: typeof card.id === 'string' ? card.id.slice(0, 80) : `card-${front.slice(0, 12)}`,
        front,
        back: typeof card.back === 'string' ? clean(card.back) : '',
        ease: typeof card.ease === 'number' && card.ease > 1 ? card.ease : 2.5,
        intervalDays: typeof card.intervalDays === 'number' && card.intervalDays > 0 ? card.intervalDays : 0,
        due: typeof card.due === 'string' ? card.due : dayKey(new Date()),
        reps: typeof card.reps === 'number' ? card.reps : 0,
        lapses: typeof card.lapses === 'number' ? card.lapses : 0,
        ...(typeof card.answered === 'number' && card.answered >= 0 && typeof card.correct === 'number' && card.correct >= 0 && card.correct <= card.answered
          ? { correct: card.correct, answered: card.answered }
          : {}),
      }]
    }).slice(0, 400)
  } catch {
    return []
  }
}

/** Stable id from the question, so a new card above an old one does not reuse `card-1`. */
const cardIdFor = (front: string, used: Set<string>) => {
  let hash = 2166136261
  for (const char of front) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619)
  }
  const base = `card-${(hash >>> 0).toString(36)}`
  let id = base
  let suffix = 2
  while (used.has(id)) {
    id = `${base}-${suffix}`
    suffix += 1
  }
  used.add(id)
  return id.slice(0, 80)
}

/** Cheap text check (no parsing): whether a note can hold question, term or plate cards. */
export const hasStudyCards = (markdown: string): boolean => (
  markdown.includes('Lernfragen') || markdown.includes('fanotes-cards') || markdown.includes('fanotes-term') || markdown.includes('fanotes-plate')
)

/** Questions in the note, merged with a schedule already stored beside them. */
export const cardsFromMarkdown = (markdown: string, now = new Date()): FlashCard[] => {
  const stored = parseStoredCards(markdown)
  // Duplicate fronts are matched by occurrence order, so each keeps its own id and schedule.
  const byFront = new Map<string, FlashCard[]>()
  for (const card of stored) byFront.set(card.front, [...(byFront.get(card.front) ?? []), card])
  const seenFront = new Map<string, number>()
  const used = new Set(stored.map((card) => card.id))
  const due = dayKey(now)
  const questions = questionBlocks(markdown).map((question): FlashCard => {
    const occurrence = seenFront.get(question.front) ?? 0
    seenFront.set(question.front, occurrence + 1)
    const existing = byFront.get(question.front)?.[occurrence]
    if (existing) return { ...existing, back: question.back || existing.back }
    return {
      id: cardIdFor(question.front, used),
      front: question.front,
      back: question.back,
      ease: 2.5,
      intervalDays: 0,
      due,
      reps: 0,
      lapses: 0,
    }
  })
  // Definition cards and identification sheets feed the same schedule; their ids come from the block.
  const byId = new Map(stored.map((card) => [card.id, card]))
  const study = studyCardSources(markdown).map((source): FlashCard => {
    const existing = byId.get(source.id)
    return {
      ease: 2.5, intervalDays: 0, due, reps: 0, lapses: 0,
      ...existing,
      id: source.id,
      front: source.front,
      back: source.back,
      ...(source.frontImage ? { frontImage: source.frontImage } : {}),
    }
  })
  return [...questions, ...study]
}

export const dueCards = (cards: readonly FlashCard[], now = new Date()) => {
  const today = dayKey(now)
  return cards.filter((card) => card.due <= today)
}

/** Due cards still to see. Ones marked Again wait until the others in this session are done. */
export const reviewQueue = (due: readonly FlashCard[], later: readonly string[]): FlashCard[] => {
  const deferred = new Set(later)
  const fresh = due.filter((card) => !deferred.has(card.id))
  if (fresh.length) return fresh
  const byId = new Map(due.map((card) => [card.id, card]))
  const seen = new Set<string>()
  const waiting: FlashCard[] = []
  for (const id of later) {
    if (seen.has(id)) continue
    seen.add(id)
    const card = byId.get(id)
    if (card) waiting.push(card)
  }
  return waiting
}

/**
 * Correct vs total answers of a card. Uses the lifetime counters when they are consistent with `lapses` (a client
 * that does not know them, like Android, leaves them stale), otherwise the legacy `reps` / `lapses` figures.
 */
export const retentionCounts = (card: Pick<FlashCard, 'reps' | 'lapses' | 'correct' | 'answered'>): { correct: number; answered: number } => {
  const { correct, answered } = card
  if (typeof correct === 'number' && typeof answered === 'number' && correct >= 0 && correct <= answered && answered - correct >= card.lapses) {
    return { correct, answered }
  }
  const reps = Math.max(0, card.reps || 0)
  return { correct: reps, answered: reps + Math.max(0, card.lapses || 0) }
}

export const reviewCard = (card: FlashCard, grade: FlashGrade, now = new Date()): FlashCard => {
  const next = { ...card, reps: card.reps + 1 }
  // Counters start from the legacy figures so a first review of an old card keeps its history.
  const history = retentionCounts(card)
  next.answered = history.answered + 1
  next.correct = history.correct + (grade === 'again' ? 0 : 1)
  if (grade === 'again') {
    next.lapses += 1
    next.reps = 0
    next.intervalDays = 0
    next.ease = Math.max(1.3, card.ease - 0.2)
    next.due = dayKey(now)
    return next
  }
  const factor = grade === 'hard' ? 1.2 : grade === 'easy' ? card.ease * 1.3 : card.ease
  next.ease = grade === 'hard' ? Math.max(1.3, card.ease - 0.15) : grade === 'easy' ? card.ease + 0.15 : card.ease
  next.intervalDays = card.intervalDays <= 0 ? (grade === 'hard' ? 1 : grade === 'easy' ? 4 : 2) : Math.max(1, Math.round(card.intervalDays * factor))
  next.due = dayAfter(now, next.intervalDays)
  return next
}

export const embedCards = (markdown: string, cards: readonly FlashCard[]) => {
  const existing = locateEmbeddedJsonComment(markdown, MARKER_START)
  const without = existing
    ? `${markdown.slice(0, existing.start)}${markdown.slice(existing.end)}`
    : markdown
  // Images stay in their study block; the schedule only keeps ids and timings.
  const slim = cards.map(({ frontImage: _image, ...card }) => card)
  const block = `\n${MARKER_START}\n${stringifyForComment({ cards: slim })}\n${MARKER_END}\n`
  return `${without.replace(/\s*$/u, '')}${block}`
}

export const applyReview = (markdown: string, cardId: string, grade: FlashGrade, now = new Date()) => {
  const cards = cardsFromMarkdown(markdown, now).map((card) => card.id === cardId ? reviewCard(card, grade, now) : card)
  return embedCards(markdown, cards)
}

const escapeHtml = (value: string) => value.replace(/</gu, '&lt;').replace(/>/gu, '&gt;')

/** Adds one question card to the note's "Lernfragen" section (created above the stored schedule when missing). */
export const appendQuestionCard = (markdown: string, front: string, back: string): string => {
  const question = clean(front)
  const answer = clean(back)
  if (!question || !answer) return markdown
  const entry = `<details><summary>${escapeHtml(question)}</summary>${escapeHtml(answer)}</details>\n`
  const heading = /^##\s+Lernfragen[ \t]*$/imu.exec(markdown)
  if (heading) {
    const bodyStart = heading.index + heading[0].length
    const next = /^##\s+/mu.exec(markdown.slice(bodyStart))
    const marker = markdown.indexOf(MARKER_START, bodyStart)
    const limits = [next ? bodyStart + next.index : -1, marker].filter((value) => value >= 0)
    const end = limits.length ? Math.min(...limits) : markdown.length
    const head = markdown.slice(0, end).replace(/\s*$/u, '')
    const tail = markdown.slice(end)
    return `${head}\n\n${entry}${tail ? `\n${tail.replace(/^\s*/u, '')}` : ''}`
  }
  const existing = locateEmbeddedJsonComment(markdown, MARKER_START)
  const cut = existing ? existing.start : markdown.length
  const head = markdown.slice(0, cut).replace(/\s*$/u, '')
  const tail = markdown.slice(cut)
  return `${head}${head ? '\n\n' : ''}## Lernfragen\n\n${entry}${tail ? `\n${tail.replace(/^\s*/u, '')}` : ''}`
}

/** "Term: definition", "Term – definition" or "Term = definition" in one selection becomes a question and an answer. */
export const splitTermDefinition = (selection: string): { front: string; back: string } | null => {
  const text = selection.replace(/\s+/gu, ' ').trim()
  const match = /^(.{1,200}?)\s*(?::|\s[–—-]\s|\s=\s)\s*(.{2,})$/u.exec(text)
  if (!match) return null
  const front = (match[1] ?? '').replace(/[*_`]+/gu, '').trim()
  const back = (match[2] ?? '').trim()
  return front && back ? { front, back } : null
}

/** A fill-in-the-blank card: the sentence around `selection` with the selection hidden; the answer shows it. */
export const clozeFromSelection = (text: string, fromRaw: number, toRaw: number): { front: string; back: string } | null => {
  const rawPicked = text.slice(fromRaw, toRaw)
  // Spaces at the selection edges stay in the sentence: narrow the range to the picked words.
  const from = fromRaw + (rawPicked.length - rawPicked.trimStart().length)
  const to = Math.max(from, toRaw - (rawPicked.length - rawPicked.trimEnd().length))
  const picked = text.slice(from, to)
  if (!picked || picked.length > 200 || /\n/u.test(picked)) return null
  const lineStart = text.lastIndexOf('\n', from - 1) + 1
  const lineEndRaw = text.indexOf('\n', to)
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw
  const line = text.slice(lineStart, lineEnd)
  const offset = from - lineStart
  // Prefer the sentence over the whole line.
  const before = line.slice(0, offset)
  const after = line.slice(offset + (to - from))
  const sentenceStart = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? ')) + 1
  const afterEnd = after.search(/[.!?](\s|$)/u)
  const prefix = before.slice(sentenceStart).replace(/^\s+/u, '').replace(/^(?:[-*+>]|\d+\.)\s+/u, '')
  const suffix = afterEnd >= 0 ? after.slice(0, afterEnd + 1) : after
  const strip = (value: string) => value.replace(/[*_`]+/gu, '')
  const gapped = `${strip(prefix)}[…]${strip(suffix)}`.replace(/\s+/gu, ' ').trim()
  const answered = `${strip(prefix)}${picked.replace(/[*_`]+/gu, '')}${strip(suffix)}`.replace(/\s+/gu, ' ').trim()
  if (gapped.length < 8) return null
  return { front: gapped, back: answered }
}

/** Tab-separated deck (front, back), importable by Anki ("Fields separated by tabs"). */
export const cardsToTsv = (cards: ReadonlyArray<Pick<FlashCard, 'front' | 'back'>>): string => (
  `${cards.map((card) => `${card.front.replace(/[\t\r\n]+/gu, ' ')}\t${card.back.replace(/[\t\r\n]+/gu, ' ')}`).join('\n')}\n`
)

/** Rows of a TSV or semicolon CSV deck; Anki "#" header lines and rows without both fields are skipped. */
export const parseCardsTsv = (text: string): Array<{ front: string; back: string }> => {
  const lines = text.replace(/^﻿/u, '').split(/\r?\n/u).filter((line) => line.trim() && !line.startsWith('#'))
  const delimiter = lines.some((line) => line.includes('\t')) ? '\t' : ';'
  const cards: Array<{ front: string; back: string }> = []
  for (const line of lines) {
    const cells = line.split(delimiter).map((cell) => cell.trim().replace(/^"(.*)"$/u, '$1'))
    const front = clean((cells[0] ?? '').replace(/<[^>]+>/gu, ' '))
    const back = clean((cells[1] ?? '').replace(/<br\s*\/?>/giu, ' ').replace(/<[^>]+>/gu, ' '))
    if (front && back) cards.push({ front, back })
  }
  return cards.slice(0, 400)
}

/** How long a card would rest after each answer, for the buttons. */
export const gradePreviewDays = (card: FlashCard, grade: FlashGrade, now = new Date()) => reviewCard(card, grade, now).intervalDays

/**
 * The review dialog works on a copy of the note. When the note changes underneath it (a sync or another program
 * rewrote the file) the copy must follow, or the next grade writes the old text back over the change. The
 * dialog's own saves come back through the prop as well and are not external.
 */
export const shouldAdoptExternalMarkdown = (incoming: string, current: string, ownSaves: readonly string[]): boolean =>
  incoming !== current && !ownSaves.includes(incoming)
