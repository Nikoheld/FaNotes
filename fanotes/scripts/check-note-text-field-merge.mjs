// A section edit on a handwriting sheet moves every text box below it (a new y, and a new stamp) while another window,
// device or share editor may be typing into one of those boxes. The merges of note text boxes must keep both: the
// place from the move, the text from the typing, whichever edit is newer. Before, the whole box of the newer edit won,
// so a fold on one side wiped text typed on the other (or typing put a moved box back to its old place).
//
// Covers the three merges that see both edits: the window-side three-way merge (mergeNoteTextFields), the main-process
// merge of one window's ops into the stored boxes (applyNoteTextFieldOps, with the ops' bases), and two windows on
// one note through the real .famd codecs and the ops parser, the way the app runs them.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const merge = await import('../electron/noteTextFieldMerge.mjs')
const famd = createRequire(import.meta.url)('../electron/famd.cjs')

const box = (patch = {}) => ({ id: 'tf-1', page: 1, x: 0.2, y: 0.5, width: 0.3, fontSize: 16, text: 'old', aspect: 1.4, updatedAt: 100, ...patch })
const base = box()
const moved = box({ y: 0.6, aspect: 1.6, updatedAt: 300 }) // device A folded or inserted a section: only the place changed
const typed = box({ text: 'typed on B', updatedAt: 200 }) // device B typed, not synced yet
const place = (field) => ({ x: field.x, y: field.y, aspect: field.aspect, width: field.width, page: field.page })
let passed = 0
const ok = (name, fn) => { fn(); passed += 1; console.log(`ok  ${name}`) }

ok('window merge, the move is newer: the text typed elsewhere stays and the box keeps the new place', () => {
  const [result] = merge.mergeNoteTextFields([base], [moved], [typed])
  assert.equal(result.text, 'typed on B')
  assert.deepEqual(place(result), place(moved))
  assert.equal(result.updatedAt, 300, 'the merged box carries the newer stamp')
})

ok('window merge, the typing is newer: the move is not taken back', () => {
  const lateTyping = { ...typed, updatedAt: 400 }
  const [result] = merge.mergeNoteTextFields([base], [lateTyping], [moved])
  assert.equal(result.text, 'typed on B')
  assert.deepEqual(place(result), place(moved))
  assert.equal(result.updatedAt, 400)
})

ok('window merge, the other way round (local typed, remote moved)', () => {
  const [result] = merge.mergeNoteTextFields([base], [typed], [moved])
  assert.equal(result.text, 'typed on B')
  assert.deepEqual(place(result), place(moved))
})

ok('both typed: the newer text wins as before, the place still comes from the move', () => {
  const movedAndTyped = { ...moved, text: 'typed on A', updatedAt: 300 }
  const [result] = merge.mergeNoteTextFields([base], [movedAndTyped], [typed])
  assert.equal(result.text, 'typed on A')
  assert.deepEqual(place(result), place(moved))
  const [tie] = merge.mergeNoteTextFields([base], [{ ...typed, text: 'here' }], [{ ...typed, text: 'there' }])
  assert.equal(tie.text, 'here', 'a tie stays local')
})

ok('y and its basis always come from the same edit', () => {
  const regrown = box({ y: 0.3, aspect: 2.8, updatedAt: 150 }) // a page grow stamped a basis in one window
  const [result] = merge.mergeNoteTextFields([base], [regrown], [moved])
  assert.deepEqual([result.y, result.aspect], [moved.y, moved.aspect], 'both moved the box: the newer place, as a whole')
  const noBasis = box({ aspect: undefined })
  const [kept] = merge.mergeNoteTextFields([noBasis], [{ ...noBasis, y: 0.7, updatedAt: 300 }], [{ ...noBasis, text: 'x', updatedAt: 200 }])
  assert.equal('aspect' in kept, false, 'a place without a basis does not pick one up from the other side')
})

ok('both typed in different places: both stay, whichever is newer', () => {
  const long = box({ text: 'Zeile eins\nZeile zwei' })
  const here = { ...long, text: 'AZeile eins\nZeile zwei', updatedAt: 200 }
  const there = { ...long, text: 'Zeile eins\nZeile zwei REMOTE', updatedAt: 300 }
  for (const [local, remote] of [[here, there], [there, here]]) {
    assert.equal(merge.mergeNoteTextFields([long], [local], [remote])[0].text, 'AZeile eins\nZeile zwei REMOTE')
    const [stored] = merge.applyNoteTextFieldOps([remote], [], { upserts: [local], deletes: [], bases: [long] }, 1000).fields
    assert.deepEqual([stored.text, stored.updatedAt], ['AZeile eins\nZeile zwei REMOTE', 301], 'the main process keeps both too, newer than each')
  }
  // The same place: nothing is guessed, the newer edit wins as before. A sync conflict of both texts still makes a copy.
  assert.equal(merge.mergeNoteTextFields([long], [{ ...here, text: 'BZeile eins\nZeile zwei' }], [{ ...there, text: 'CZeile eins\nZeile zwei' }])[0].text, 'CZeile eins\nZeile zwei')
  assert.equal(merge.mergeNoteTextFieldParts(long, here, there), null)
})

ok('style, text and place each come from the side that changed them', () => {
  const restyled = box({ bold: true, color: '#c62f4a', fontSize: 20, updatedAt: 250 })
  const [result] = merge.mergeNoteTextFields([base], [restyled], [{ ...moved, text: 'neu' }])
  assert.deepEqual([result.bold, result.color, result.fontSize, result.text, result.y], [true, '#c62f4a', 20, 'neu', moved.y])
  const unstyled = { ...restyled, color: undefined, bold: undefined }
  delete unstyled.color
  delete unstyled.bold
  const [cleared] = merge.mergeNoteTextFields([restyled], [unstyled], [{ ...restyled, text: 'neu', updatedAt: 300 }])
  assert.equal('color' in cleared || cleared.bold === true, false, 'clearing a colour on one side is kept')
  assert.equal(cleared.text, 'neu')
})

ok('main process: a geometry-only op never overwrites newer text on disk (the reported repro)', () => {
  // Disk already holds B's typing; A's section move arrives with the copy it moved from.
  const ops = merge.diffNoteTextFields([base], [{ ...moved, updatedAt: base.updatedAt }], 300)
  assert.equal(ops.upserts[0].updatedAt, 300)
  assert.deepEqual(ops.bases.map((item) => item.id), ['tf-1'], 'the op carries the copy it was made from')
  const { fields } = merge.applyNoteTextFieldOps([typed], [], ops, 1000)
  assert.equal(fields[0].text, 'typed on B')
  assert.deepEqual(place(fields[0]), place(moved))
})

ok('main process: newer typing arriving on a moved box keeps the move', () => {
  const ops = merge.diffNoteTextFields([base], [{ ...typed, updatedAt: base.updatedAt }], 400)
  const { fields } = merge.applyNoteTextFieldOps([moved], [], ops, 1000)
  assert.equal(fields[0].text, 'typed on B')
  assert.deepEqual(place(fields[0]), place(moved))
  assert.equal(fields[0].updatedAt, 400)
})

ok('main process: ops without bases (an older build, a journal entry) keep the whole-box rule', () => {
  const { fields } = merge.applyNoteTextFieldOps([typed], [], { upserts: [moved], deletes: [] }, 1000)
  assert.deepEqual([fields[0].text, fields[0].y], ['old', moved.y])
  const stale = merge.applyNoteTextFieldOps([moved], [], { upserts: [typed], deletes: [] }, 1000)
  assert.equal(stale.fields[0], moved, 'an older whole box does not replace a newer one')
})

ok('main process: the disk unchanged since the base, the op lands as sent', () => {
  const ops = merge.diffNoteTextFields([base], [{ ...moved, updatedAt: base.updatedAt }], 300)
  const { fields } = merge.applyNoteTextFieldOps([base], [], ops, 1000)
  assert.deepEqual(fields[0], { ...moved, updatedAt: 300 })
})

// A delete and a section move of the same box: the delete stands, whichever comes first or is newer. Typing is
// still compared with the delete by time, as before.
ok('main process: a move stamped after the delete does not bring the box back', () => {
  const ops = merge.diffNoteTextFields([base], [{ ...moved, updatedAt: base.updatedAt }], 300)
  const result = merge.applyNoteTextFieldOps([], [{ id: 'tf-1', deletedAt: 250 }], ops, 1000)
  assert.deepEqual(result.fields, [])
  assert.deepEqual(result.tombstones, [{ id: 'tf-1', deletedAt: 250 }], 'the tombstone stays')
  assert.deepEqual(merge.applyNoteTextFieldOps([], [], ops, 1000).fields, [], 'nor when its tombstone already expired')
})

ok('main process: a delete after a stored move deletes, even when the move is stamped later', () => {
  const ops = merge.diffNoteTextFields([base], [], 250)
  assert.deepEqual(ops.bases.map((item) => item.id), ['tf-1'], 'a delete carries the copy it deleted')
  for (const stored of [moved, { ...moved, updatedAt: 200 }]) {
    const result = merge.applyNoteTextFieldOps([stored], [], ops, 1000)
    assert.deepEqual(result.fields, [], `move at ${stored.updatedAt}, delete at 250`)
    assert.deepEqual(result.tombstones, [{ id: 'tf-1', deletedAt: 250 }])
  }
})

ok('main process: typing the deleting window had not seen keeps the box, whatever the stamps', () => {
  const tomb = [{ id: 'tf-1', deletedAt: 250 }]
  for (const at of [300, 200]) {
    // The typing arrives after the delete: typed at 300 (after it) or at 200 (before it, saved late).
    const typedOps = merge.diffNoteTextFields([base], [{ ...typed, updatedAt: base.updatedAt }], at)
    const result = merge.applyNoteTextFieldOps([], tomb, typedOps, 1000)
    assert.equal(result.fields[0]?.text, 'typed on B', `typed at ${at}, deleted at 250: the box and its text stay`)
    assert.deepEqual(result.tombstones, [], 'and its tombstone goes')
  }
  // The delete arrives after the typing: the deleting window's copy had the old text.
  const deleteOps = merge.diffNoteTextFields([base], [], 250)
  for (const stored of [{ ...typed, updatedAt: 200 }, { ...typed, updatedAt: 300 }]) {
    const result = merge.applyNoteTextFieldOps([stored], [], deleteOps, 1000)
    assert.equal(result.fields[0]?.text, 'typed on B', `typing at ${stored.updatedAt}, delete at 250 of the old text: the typing stays`)
    assert.deepEqual(result.tombstones, [], 'no tombstone for a box that stays')
  }
  // The deleting window had seen the typed text: the delete goes through, whatever the stamps.
  const seenOps = merge.diffNoteTextFields([typed], [], 150)
  assert.deepEqual(merge.applyNoteTextFieldOps([{ ...typed, updatedAt: 200 }], [], seenOps, 1000).fields, [], 'the typed text was seen: deleted')
  assert.deepEqual(merge.applyNoteTextFieldOps([{ ...typed, y: 0.9, updatedAt: 400 }], [], seenOps, 1000).fields, [], 'a later move does not keep it')
})

ok('main process: an older build without bases keeps the time rule', () => {
  const tomb = [{ id: 'tf-1', deletedAt: 250 }]
  assert.equal(merge.applyNoteTextFieldOps([], tomb, { upserts: [{ ...typed, updatedAt: 300 }], deletes: [] }, 1000).fields[0]?.text, 'typed on B', 'an edit after the delete comes back')
  assert.deepEqual(merge.applyNoteTextFieldOps([], tomb, { upserts: [{ ...typed, updatedAt: 200 }], deletes: [] }, 1000).fields, [], 'an edit before it does not')
  assert.deepEqual(merge.applyNoteTextFieldOps([{ ...typed, updatedAt: 200 }], [], { upserts: [], deletes: [{ id: 'tf-1', deletedAt: 250 }] }, 1000).fields, [], 'a newer delete removes it')
  assert.equal(merge.applyNoteTextFieldOps([{ ...typed, updatedAt: 300 }], [], { upserts: [], deletes: [{ id: 'tf-1', deletedAt: 250 }] }, 1000).fields.length, 1, 'an older delete does not')
})

ok('window merge: a box deleted on one side and only moved on the other stays deleted, both ways', () => {
  assert.deepEqual(merge.mergeNoteTextFields([base], [moved], []), [], 'moved here, deleted elsewhere')
  assert.deepEqual(merge.mergeNoteTextFields([base], [], [moved]), [], 'deleted here, moved elsewhere')
  assert.equal(merge.mergeNoteTextFields([base], [typed], [])[0]?.text, 'typed on B', 'typed here, deleted elsewhere: the text stays')
  assert.equal(merge.mergeNoteTextFields([base], [], [typed])[0]?.text, 'typed on B', 'deleted here, typed elsewhere: the text stays')
})

ok('a stale base: the disk changed twice since; the parts still go to the side that changed them', () => {
  // Disk: typed by one window, then moved by another. This window moved it from the oldest copy.
  const disk = box({ text: 'typed on B', y: 0.7, aspect: 1.5, updatedAt: 250 })
  const ops = merge.diffNoteTextFields([base], [{ ...moved, updatedAt: base.updatedAt }], 300)
  const [result] = merge.applyNoteTextFieldOps([disk], [], ops, 1000).fields
  assert.equal(result.text, 'typed on B', 'the text typed elsewhere stays')
  assert.deepEqual([result.y, result.aspect], [moved.y, moved.aspect], 'both moved it: the newer place')
  const [older] = merge.applyNoteTextFieldOps([{ ...disk, updatedAt: 400 }], [], ops, 1000).fields
  assert.deepEqual([older.text, older.y, older.aspect], ['typed on B', 0.7, 1.5], 'the disk move is newer: its place')
})

ok('a base from another save (not what this box was edited from) never costs text', () => {
  // The base names the box but holds other text than the disk, as if it came from an older read.
  const foreign = box({ text: 'a much older text', updatedAt: 50 })
  const [result] = merge.applyNoteTextFieldOps([typed], [], { upserts: [{ ...moved, text: 'a much older text', updatedAt: 300 }], deletes: [], bases: [foreign] }, 1000).fields
  assert.equal(result.text, 'typed on B', 'the op did not change the text against its base, so the disk text stays')
  assert.equal(result.y, moved.y)
  const stray = merge.applyNoteTextFieldOps([typed], [], { upserts: [], deletes: [], bases: [base] }, 1000)
  assert.deepEqual(stray.fields, [typed], 'a base without an op changes nothing')
})

ok('the ops parser keeps bases only for boxes that are sent, sanitised', () => {
  const ops = famd.parseNoteTextFieldOps({
    upserts: [moved],
    deletes: [],
    bases: [base, { ...base, id: 'tf-other' }, { ...base, x: 'junk' }, { id: 'bad id!' }, { ...base, id: 'tf-gone' }],
  })
  assert.deepEqual(ops.bases.map((item) => item.id), ['tf-1'])
  const withDelete = famd.parseNoteTextFieldOps({ upserts: [], deletes: [{ id: 'tf-gone', deletedAt: 5 }], bases: [{ ...base, id: 'tf-gone' }, base] })
  assert.deepEqual(withDelete.bases.map((item) => item.id), ['tf-gone'], 'a deleted box keeps its base too')
  assert.equal('bases' in famd.parseNoteTextFieldOps({ upserts: [moved], deletes: [] }), false, 'no bases: the ops look as before')
})

// Two windows on one note, driven like the app: diff against the last seen disk state, the IPC parser, the
// main-process merge inside the write, then the absorb of the stored result.
for (const encoding of ['v1', 'v2']) {
  const makeDisk = (boxes) => {
    let source = famd.serializeFamd('Text\n', { ...famd.emptyFamdPayload('2026-01-01T00:00:00.000Z'), textFields: boxes }, encoding)
    return {
      boxes: () => famd.parseFamd(source).payload?.textFields ?? [],
      merge(rawOps, now) {
        const ops = famd.parseNoteTextFieldOps(JSON.parse(JSON.stringify(rawOps)))
        if (!ops.upserts.length && !ops.deletes.length) return this.boxes()
        const parsed = famd.parseFamd(source, { unpack: false })
        const merged = merge.applyNoteTextFieldOps(parsed.payload.textFields, parsed.payload.textFieldTombstones, ops, now)
        source = famd.serializeFamd(parsed.markdown, { ...parsed.payload, textFields: merged.fields, textFieldTombstones: merged.tombstones }, famd.famdEncodingForSave(source))
        return merged.fields
      },
    }
  }
  const openWindow = (disk) => {
    const win = { base: disk.boxes(), live: disk.boxes() }
    win.flush = (now) => {
      const persist = merge.persistableNoteTextFields(win.live, win.base)
      const ops = merge.diffNoteTextFields(win.base, persist, now)
      if (!ops.upserts.length && !ops.deletes.length) return
      const stored = disk.merge(ops, now)
      win.live = merge.mergeNoteTextFields(persist, win.live, stored)
      win.base = [...stored]
    }
    win.refresh = () => {
      const stored = disk.merge({ upserts: [], deletes: [] }, 0)
      win.live = merge.mergeNoteTextFields(win.base, win.live, stored)
      win.base = [...stored]
    }
    return win
  }
  for (const order of ['typing saved first', 'move saved first']) {
    ok(`${encoding}: one window folds, the other types into a box below (${order})`, () => {
      const other = box({ id: 'tf-2', y: 0.8, text: 'untouched', updatedAt: 100 })
      const disk = makeDisk([base, other])
      const folder = openWindow(disk)
      const typist = openWindow(disk)
      folder.live = folder.live.map((field) => ({ ...field, y: field.id === 'tf-1' ? 0.6 : 0.9, aspect: 1.6 })) // the section edit
      typist.live = typist.live.map((field) => (field.id === 'tf-1' ? { ...field, text: 'typed on B', updatedAt: 200 } : field))
      if (order === 'typing saved first') { typist.flush(200); folder.flush(300) } else { folder.flush(300); typist.flush(400) }
      folder.refresh()
      typist.refresh()
      const stored = disk.boxes()
      const one = stored.find((field) => field.id === 'tf-1')
      assert.equal(one.text, 'typed on B', 'the typed text is on disk')
      assert.equal(one.y, 0.6, 'and so is the move')
      assert.equal(one.aspect, 1.6)
      assert.equal(stored.find((field) => field.id === 'tf-2').y, 0.9, 'the other box moved too')
      for (const win of [folder, typist]) {
        assert.deepEqual(win.live.map((field) => [field.id, field.text, field.y]), stored.map((field) => [field.id, field.text, field.y]), 'both windows show what is stored')
      }
    })
  }
  for (const order of ['delete saved first', 'typing saved first']) {
    ok(`${encoding}: one window types, the other deletes the box meanwhile (${order})`, () => {
      const disk = makeDisk([base])
      const typist = openWindow(disk)
      const deleter = openWindow(disk)
      typist.live = typist.live.map((field) => ({ ...field, text: 'typed on B', updatedAt: 200 }))
      deleter.live = []
      if (order === 'delete saved first') { deleter.flush(250); typist.flush(260) } else { typist.flush(200); deleter.flush(250) }
      typist.refresh()
      deleter.refresh()
      assert.deepEqual(disk.boxes().map((field) => field.text), ['typed on B'], 'the typed text is on disk')
      assert.deepEqual([typist.live.map((field) => field.text), deleter.live.map((field) => field.text)], [['typed on B'], ['typed on B']], 'and in both windows')
    })
  }
  for (const order of ['delete saved first', 'move saved first']) {
    ok(`${encoding}: one window folds, the other deletes a box below (${order})`, () => {
      const disk = makeDisk([base])
      const folder = openWindow(disk)
      const deleter = openWindow(disk)
      folder.live = folder.live.map((field) => ({ ...field, y: 0.6, aspect: 1.6 }))
      deleter.live = []
      if (order === 'delete saved first') { deleter.flush(250); folder.flush(300) } else { folder.flush(300); deleter.flush(250) }
      folder.refresh()
      deleter.refresh()
      assert.deepEqual(disk.boxes(), [], 'the box stays deleted on disk')
      assert.deepEqual([folder.live, deleter.live], [[], []], 'and in both windows')
    })
  }
}

console.log(`note text field merge: ${passed} checks ok`)
