'use strict'

const { judgeSidePages, uniteSidePages, unreadableSidePagesError } = require('./sidePagesMerge.mjs')

const KIND = 'fanotes-pdf-side-pages'

/** The payload of a side page companion; null when the text is none. */
const readSidePages = (source) => {
  if (typeof source !== 'string' || !source) return null
  const { parseFamd } = require('./famd.cjs')
  const { payload } = parseFamd(source)
  return payload?.ink?.kind === KIND && Array.isArray(payload.ink.ink) ? payload : null
}

/** Rejects when the file is there and cannot be read: whatever is in it, nothing is written over it. */
const assertReplaceable = (existing) => {
  const { parseFamd } = require('./famd.cjs')
  const state = judgeSidePages(existing, parseFamd)
  if (state === 'damaged' || state === 'newer') throw unreadableSidePagesError(state)
}

/**
 * The next text of the pages beside a PDF. `existing`: the file now, null for none. `source`: the pages as a board has them.
 * `known`: the text that board started from, null for none. Returns `text`, and `changed` false when the file already holds all of
 * it. A file that cannot be read is never replaced.
 */
const composeSidePages = ({ existing, source, known }) => {
  assertReplaceable(existing)
  if (existing === null || existing === undefined || existing === known) return { text: source, changed: existing !== source, arrived: false }
  const [ours, stored] = [readSidePages(source), readSidePages(existing)]
  if (!ours || !stored) throw new Error('Die leeren PDF-Seiten konnten nicht gelesen werden.')
  const { entries, changed, arrived } = uniteSidePages(readSidePages(known)?.ink.ink ?? null, stored.ink.ink, ours.ink.ink)
  if (!changed) return { text: existing, changed: false, arrived }
  const { serializeFamd } = require('./famd.cjs')
  return { text: arrived ? serializeFamd('', { ...ours, ink: { ...ours.ink, ink: entries } }, 'v1') : source, changed: true, arrived }
}

module.exports = { assertReplaceable, composeSidePages, readSidePages }
