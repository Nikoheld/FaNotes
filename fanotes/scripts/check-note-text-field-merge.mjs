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

ok('the ops parser keeps bases only for boxes that are sent, sanitised', () => {
  const ops = famd.parseNoteTextFieldOps({
    upserts: [moved],
    deletes: [],
    bases: [base, { ...base, id: 'tf-other' }, { ...base, x: 'junk' }, { id: 'bad id!' }],
  })
  assert.deepEqual(ops.bases.map((item) => item.id), ['tf-1'])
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
}

console.log(`note text field merge: ${passed} checks ok`)
