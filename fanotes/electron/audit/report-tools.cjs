'use strict'

// Tools for "before and after" and for a report. They only read, like every other: what is to be kept they hand over as
// `file`, and the door writes it (kept.cjs). A snapshot holds pseudonyms, sizes and keyed checksums, no text; names only
// when they were asked for.
//
// A snapshot is a file on the disk like any other: whoever changed it must not get a word of theirs into an answer. So
// everything read back is a number, a pseudonym or one of the app's own words, or it is left out. And its last line is a keyed
// checksum of all the others: of one that was cut or changed nothing is said, or a lost line would be a lost note.

const { AuditError, NOTE_ID, NOTICE, TEXT_ID, checkArgs, sealOf } = require('./core.cjs')
const { performanceOf } = require('./figures.cjs')
const { PLACEHOLDER_PREVIEW_SOURCE } = require('../fanote-store.cjs')
const { ENTRY } = require('../fanote-layout.cjs')
const { ID, LIMITS, fileName, keptOf } = require('./kept.cjs')
const { isOwn, isSeries, version } = require('./own-words.cjs')
const { isObject, listDir, passing, readText, rootOf, wordOf } = require('./readonly.cjs')
const { hasSecret } = require('./redact.cjs')
const { describeSettings } = require('./settings-classes.cjs')

const DAY = 86_400_000
/** How long before each of the two moments its speed is taken from. */
const SPEED_MS = 7 * DAY
const NOTE_KINDS = ['markdown', 'famd', 'pdf', 'story', 'unknown']
const FORMS = ['archive', 'loose']
/** What `compare` says of a note, in the order it lists them. The two last ones are only counted. */
const CHANGES = ['damaged', 'gone', 'not-seen', 'changed', 'converted', 'moved', 'new', 'not-read', 'same-content', 'same']
const SNAPSHOT = { type: 'string', max: 40, pattern: ID, hint: 'the "file" of a snapshot_save' }
const AGAIN = 'The same call again goes further.'

/** `shared`: the options and helpers of tools.cjs. `toolOf`: the other tools, for the report. */
module.exports = ({ NAMES, NOTE, TEXT, recognised, LIMIT, CURSOR, SINCE, count, iso, page, isPlain, kindWord, unseen }, toolOf) => {
  const shownOf = (value) => (value && typeof value === 'object' ? JSON.stringify(value) : value)

  /** What a snapshot holds, of this moment: `{ head, notes: [[pseudonym, bytes, changed, mark, kind, form, error?]], settings }`. */
  const momentOf = async (ctx) => {
    const { config, names } = ctx
    // Without the key of the journal the pseudonyms of the next call would be others.
    if (!names.lasting) throw new AuditError('refused', 'This needs the key of the journal, and there is none.', 'The owner can switch the journal on: FaNotes, Settings, Send data.')
    const picture = await ctx.picture({ fresh: true })
    if (picture.truncated === 'time') throw new AuditError('timeout', 'The list of files is not complete yet.', AGAIN)
    const { contents } = picture
    const mark = (value) => names.pseudonyms.text(value)
    const read = (note) => {
      if (note.form === 'archive') { const { contentHash, error } = contents.head(note.file); return error ? { error } : { hash: contentHash } }
      const parts = (note.parts ?? [note.file, note.companion]).filter(Boolean).map((file) => contents.hashOf(file))
      const failed = parts.find((item) => item.error)
      return failed ?? { hash: parts.map((item) => item.hash).join() }
    }
    const notes = []
    for (const note of picture.notes.values()) {
      const { hash, error } = read(note)
      if (error === 'no-time') throw new AuditError('timeout', 'Not every note is read yet.', AGAIN)
      const kind = kindWord(picture, note)
      notes.push([names.path(note.path), note.size, Math.round(note.mtimeMs), hash ? mark(hash) : null, NOTE_KINDS.includes(kind) ? kind : 'unknown', note.form, ...(error ? [error] : [])])
    }
    // Of a secret only whether there is one; of what somebody typed only whether it is another text.
    const described = config.error ? {} : describeSettings(config.settings, { redactor: ctx.redactor }).settings
    const settings = Object.entries(described).map(([setting, { class: type, set, value }]) => (type === 'plain' && isPlain(value) ? { setting, value: shownOf(value) ?? null } : { setting, set, ...(['plain', 'name'].includes(type) ? { mark: mark(JSON.stringify(config.settings[setting])) } : {}) }))
    const files = [...picture.files.values()]
    const head = { format: 'fanotes-audit', what: 'snapshot', v: 1, names: ctx.args.names === true, at: ctx.now, app: ctx.starts().at(-1)?.version ?? null, journal: mark('journal'), vault: mark(config.root), files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0), notSeen: picture.unseen, ...(config.error || config.damaged ? { noSettings: true } : {}) }
    return { picture, head, notes, settings }
  }

  const listOf = (ctx) => listDir(ctx.profile.at('.audit/kept')).flatMap((item) => { const found = item.isFile() ? keptOf(item.name) : null; return found?.kind === 'snapshot' ? [found] : [] }).sort((left, right) => right.at - left.at || (left.id < right.id ? 1 : -1))
  const isNumber = (value) => Number.isFinite(value) && Math.abs(value) < 8.64e15
  const snapshotOf = (ctx, id) => {
    let text
    try { text = readText(ctx.profile.at(`.audit/kept/${fileName(id)}`), LIMITS.fileBytes) } catch (error) {
      if (wordOf(error) === 'gone') throw new AuditError('not-found', 'There is no such snapshot (any more).', 'compare without from takes the newest one')
      throw new AuditError('failed', `The snapshot cannot be read (${wordOf(error)}).`)
    }
    const damaged = () => new AuditError('failed', 'The snapshot is damaged.', 'compare with from takes another one; snapshot_save makes a new one')
    const parsed = (line) => { try { return JSON.parse(line) } catch { return null } }
    const head = parsed(text.slice(0, text.indexOf('\n')))
    if (head?.format !== 'fanotes-audit' || head.what !== 'snapshot' || head.v !== 1 || !isNumber(head.at) || !isNumber(head.files) || !isNumber(head.bytes)) throw damaged()
    if (head.journal !== ctx.names.pseudonyms.text('journal')) throw new AuditError('refused', 'The journal was deleted since: the pseudonyms of this snapshot are others.', 'Take a new one: snapshot_save')
    const sealed = text.lastIndexOf('\n', text.length - 2) + 1
    if (text.slice(sealed) !== sealOf(text.slice(0, sealed), ctx.names)) throw damaged()
    const lines = text.split('\n').filter(Boolean).map(parsed)
    const notes = lines.filter((item) => Array.isArray(item) && NOTE_ID.test(item[0]) && isNumber(item[1]) && isNumber(item[2]) && (item[3] === null || TEXT_ID.test(item[3])) && NOTE_KINDS.includes(item[4]) && FORMS.includes(item[5]) && (item[6] === undefined || typeof item[6] === 'string'))
    const settings = lines.filter((item) => isObject(item) && isOwn(item.setting) && isPlain(item.value ?? null) && (item.mark === undefined || TEXT_ID.test(item.mark)))
    return { head: { ...head, app: version(head.app), notSeen: head.notSeen === true, noSettings: head.noSettings === true }, notes, settings, behind: lines.findLast((item) => isObject(item?.names))?.names ?? {} }
  }

  /** What became of every note. `then` and `now`: pseudonym -> row. */
  const changesOf = (ctx, then, now, notSeen) => {
    const rows = []
    const seen = new Set()
    const say = (change, id, before, after, more = {}) => rows.push({ note: id, change, kind: (after ?? before)[4], ...more, ...(before ? { before: { bytes: before[1], modified: iso(before[2]) } } : {}), ...(after ? { after: { bytes: after[1], modified: iso(after[2]) } } : {}) })
    // Larger than the tools read says nothing about what is in it.
    const broken = (row) => row[6] !== undefined && row[6] !== 'too-large' && !passing(row[6])
    const gone = []
    for (const [id, before] of then) {
      const after = now.get(id)
      if (!after) { gone.push([id, before]); continue }
      seen.add(id)
      if (broken(after)) say(broken(before) ? 'same' : 'damaged', id, before, after)
      else if (!broken(before) && (before[3] === null || after[3] === null)) say('not-read', id, before, after)
      else say(before[3] !== after[3] ? 'changed' : before[1] === after[1] && before[2] === after[2] ? 'same' : 'same-content', id, before, after)
    }
    // A conversion or an import wrote down which name a note has now.
    const left = gone.filter(([id, before]) => {
      const to = ctx.names.id(id)
      if (to === id || seen.has(to) || then.has(to) || !now.has(to)) return true
      seen.add(to)
      const after = now.get(to)
      say(broken(after) && !broken(before) ? 'damaged' : before[5] !== after[5] ? 'converted' : 'moved', to, before, after, { was: id })
      return false
    })
    // Else the same content under another name. Of equal notes nobody can say which became which, but none of them is gone
    // as long as there are as many: one after the other.
    const contentOf = (row) => `${row[3]}|${row[4]}|${row[5]}`
    const fresh = new Map()
    for (const [id, row] of now) if (!seen.has(id) && row[3]) fresh.set(contentOf(row), [...(fresh.get(contentOf(row)) ?? []), [id, row]])
    for (const [id, before] of left) {
      const to = before[3] ? fresh.get(contentOf(before))?.shift() : null
      if (to) { seen.add(to[0]); say('moved', to[0], before, to[1], { was: id }) } else say(notSeen ? 'not-seen' : 'gone', id, before, null)
    }
    for (const [id, after] of now) if (!seen.has(id)) say('new', id, null, after)
    return rows.sort((left, right) => CHANGES.indexOf(left.change) - CHANGES.indexOf(right.change) || (left.note < right.note ? -1 : 1))
  }
  const settingsBetween = (then, now) => {
    const [before, after] = [then, now].map((list) => new Map(list.map((item) => [item.setting, item])))
    const shown = (item) => (item === undefined ? { there: false } : item.value !== undefined ? { value: item.value } : { set: item.set === true })
    const same = (left, right) => left && right && left.value === right.value && left.set === right.set && left.mark === right.mark
    return [...new Set([...before.keys(), ...after.keys()])].filter((setting) => !same(before.get(setting), after.get(setting))).map((setting) => ({ setting, before: shown(before.get(setting)), after: shown(after.get(setting)) }))
  }
  const speedBetween = (figures, then, now) => ['start', 'open', 'save', 'input'].flatMap((kind) => {
    const short = ({ count: number, medianMs, p95Ms }) => ({ count: number, medianMs, p95Ms })
    const before = new Map(performanceOf(figures, kind, then - SPEED_MS, then).map((row) => [row.name, row]))
    return performanceOf(figures, kind, Math.max(then, now - SPEED_MS), now).filter((row) => before.has(row.name) && isSeries(row.name)).map((row) => ({ name: row.name, before: short(before.get(row.name)), after: short(row) }))
  }).sort((left, right) => right.after.p95Ms / (right.before.p95Ms || 1) - left.after.p95Ms / (left.before.p95Ms || 1)).slice(0, 20)

  const summaryOf = ({ head, notes }) => ({ at: iso(head.at), app: head.app, notes: notes.length, files: head.files, bytes: head.bytes })
  /** The parts of a report: a tool and its options. */
  const partsOf = (since) => [
    ['overview'], ['environment'], ['updates', { since }], ['settings'], ['audit', { since }], ['errors', { since, limit: 500 }], ...['start', 'open', 'save', 'input', 'freeze', 'memory'].map((kind) => ['performance', { kind, since, limit: 200 }]),
    ['vault_overview'], ['vault_audit', { limit: 100 }], ['sync_status'], ['sync_files', { limit: 500 }], ['conflicts', { limit: 500 }], ['conversions', { limit: 500 }], ['backups', { limit: 500 }], ['check_import', { limit: 500 }],
  ]

  return [
    {
      name: 'snapshot_save', slow: true, changes: true, about: `Keeps how the vault and the settings are now, to compare with later: of every note a pseudonym, size, time and checksum, no text. Leaves one file on this device, in .audit/kept of the profile; the owner sees it in Settings. At most ${LIMITS.each}, the oldest go.`,
      params: { names: { ...NAMES, about: 'Also write the names of the notes into the file, so that compare can name notes that are gone.' } },
      async run(ctx) {
        const { picture, head, notes, settings } = await momentOf(ctx)
        return { file: { kind: 'snapshot', rows: [head, ...settings, ...notes] }, data: { app: head.app, notes: notes.length, files: head.files, bytes: head.bytes, kinds: count(notes, (row) => row[4]), forms: count(notes, (row) => row[5]), notRead: notes.filter((row) => row[3] === null).length, settings: settings.length, ...unseen(picture), next: { tool: 'compare' } } }
      },
    },
    {
      name: 'compare', slow: true, about: 'What changed since a snapshot, or between two: notes that are new, gone, changed, moved, converted or damaged, settings, version, and speed in the week before each.',
      params: { from: { ...SNAPSHOT, about: 'The older snapshot. Default: the newest there is.' }, to: { ...SNAPSHOT, about: 'The newer one. Default: how it is now.' }, limit: LIMIT(100), cursor: CURSOR, names: NAMES },
      async run(ctx) {
        const { args, names } = ctx
        const kept = listOf(ctx)
        const id = args.from ?? kept.find((item) => item.id !== args.to)?.id
        if (!id) throw new AuditError('not-found', 'There is no snapshot yet.', 'snapshot_save makes one')
        const then = snapshotOf(ctx, id)
        const now = args.to === undefined ? await momentOf(ctx) : snapshotOf(ctx, args.to)
        if (then.head.vault !== now.head.vault) throw new AuditError('refused', 'The snapshot is of another vault.')
        if (args.to !== undefined && (await ctx.known())?.scanned.truncated === 'time') throw new AuditError('timeout', 'The list of files is not complete yet.', AGAIN)
        // The folder a drive is hung into is there without it, and empty.
        if (then.notes.length && !now.notes.length) throw new AuditError('not-found', `The vault has no notes now, and there were ${then.notes.length}. Its folder is empty, or the drive it is on is not connected.`, 'Ask the owner to look at the folder of the vault. Nothing says that the notes are deleted.')
        const rows = changesOf(ctx, new Map(then.notes.map((row) => [row[0], row])), new Map(now.notes.map((row) => [row[0], row])), now.head.notSeen)
        // Names of notes that are gone, from the file: only the one a pseudonym was made of is believed.
        if (args.names === true) for (const { behind } of [then, now]) for (const row of rows) for (const one of [row.note, row.was]) if (typeof behind?.[one] === 'string' && names.pseudonyms.note(behind[one]) === one) names.old(behind[one])
        const states = count(rows, (row) => row.change)
        const blind = then.head.noSettings === true || now.head.noSettings === true
        const notChecked = [
          ...(then.head.notSeen || now.head.notSeen ? [{ check: 'vault', why: 'part-not-seen' }] : []), ...(blind ? [{ check: 'settings', why: 'not-readable' }] : []),
          // An archive says itself what is in it: one that was cut says the same as before. A conversion changes the checksum.
          ...(states['same-content'] || states.converted || rows.some((row) => row.change === 'moved' && row.before.bytes !== row.after.bytes) ? [{ check: 'content', why: 'only-stated', next: { tool: 'check_integrity' } }] : []),
        ]
        return page(rows.filter((row) => !['same', 'same-content'].includes(row.change)), args, 'changes', {
          from: { file: id, ...summaryOf(then) }, to: { ...(args.to ? { file: args.to } : {}), ...summaryOf(now) }, states,
          ...(notChecked.length ? { notChecked } : {}), ...(states.gone && states.new ? { hint: 'A note that was renamed and then edited is one gone and one new here.' } : {}),
          settings: blind ? [] : settingsBetween(then.settings, now.settings), speed: speedBetween(ctx.journal().figures, then.head.at, now.head.at), snapshots: kept.map((item) => item.id),
        })
      },
    },
    {
      name: 'report_export', slow: true, changes: true, about: `One file with the answers of the most important tools, a line of JSON for each. Without names unless asked for, never the text of notes. Leaves it on this device, in .audit/kept of the profile; the owner sees it in Settings. At most ${LIMITS.each}, the oldest go.`,
      params: { since: SINCE('30d'), names: { ...NAMES, about: 'Also write the names of notes and what the owner typed into the settings into the file.' } },
      async run(ctx) {
        const { args } = ctx
        const wanted = args.names === true
        const [from] = ctx.range(args)
        const rows = [{ format: 'fanotes-audit', what: 'report', v: 1, names: wanted, text: false, at: iso(ctx.now), since: iso(from), app: ctx.starts().at(-1)?.version ?? null, notice: NOTICE }]
        const parts = []
        for (const [name, options = {}] of partsOf(args.since)) {
          const tool = toolOf(name)
          let row
          if (ctx.late()) row = { error: 'timeout' }
          else {
            try {
              const { data, complete = true, next = null } = await tool.run({ ...ctx, args: checkArgs(tool, { ...options, ...(wanted && tool.params.names ? { names: true } : {}) }) })
              row = { complete: complete && next === null, data }
            } catch (error) { row = { error: error instanceof AuditError ? error.code : 'failed' } }
          }
          rows.push({ tool: name, ...(Object.keys(options).length ? { options } : {}), ...row })
          parts.push({ tool: name, ...(options.kind ? { kind: options.kind } : {}), ...(row.error ? { error: row.error } : { complete: row.complete }) })
        }
        return { complete: !parts.some((part) => part.error === 'timeout'), file: { kind: 'report', rows }, data: { names: wanted, since: iso(from), parts } }
      },
    },
    {
      name: 'render_note', changes: true, about: 'The pages of a note as the app drew them, without opening it: its stored preview, a PDF left as a file in .audit/kept in the profile folder of FaNotes until the access ends. Not when the note was changed since they were drawn.',
      params: { note: NOTE(true), text: TEXT },
      async run(ctx) {
        const { args, names, redactor } = ctx
        if (!args.text) throw new AuditError('refused', 'The pages show the text of the note.', 'Ask for them with text.')
        const picture = await ctx.picture()
        const note = ctx.noteOf(picture, args.note)
        const { contents } = picture
        const none = (why, hint = 'note_content gives the text; window_snapshot shows a note that is open') => { throw new AuditError('not-found', why, hint) }
        const failed = (error) => { throw error === 'encrypted' ? new AuditError('refused', 'This note is protected by a password.') : new AuditError('failed', `The note cannot be read (${error}).`) }
        if (note.form !== 'archive') none('A note in this format has no stored pages.')
        const head = contents.head(note.file)
        if (head.error) failed(head.error)
        const stored = head.entries[ENTRY.preview]
        if (!stored || head.previewSource === PLACEHOLDER_PREVIEW_SOURCE) none('The app has not drawn the pages of this note yet.')
        // They can still show what was taken out of the note since.
        if (head.previewSource !== head.contentHash) none('The note was changed after the app drew its pages.', 'The owner opens the note and lets the app save it: then its pages are drawn anew. note_content gives the text.')
        if (!(stored.size <= LIMITS.fileBytes)) throw new AuditError('too-large')
        // Out of a PDF nothing can be taken: a note with something in it that the other tools hide is not given at all.
        const { text, boxes, side = [], unsure, error } = await contents.words(note)
        if (error || unsure) failed(error ?? 'damaged')
        for (const part of [text, ...boxes, ...side, recognised(picture, note)]) if (hasSecret(redactor.text, part)) throw new AuditError('refused', 'Something in this note looks like a password, a key or a share link.', 'note_content gives the text without it')
        const found = await contents.preview(note.file, head.kind)
        if (found.error) failed(found.error)
        if (found.bytes.length > LIMITS.fileBytes) throw new AuditError('too-large')
        return { data: { note: names.path(note.path), kind: 'pdf', bytes: found.bytes.length }, file: { kind: 'preview', bytes: found.bytes } }
      },
    },
  ]
}
