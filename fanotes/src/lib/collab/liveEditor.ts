// CodeMirror binding for a live note (loaded on demand by MarkdownEditor).
import { Prec, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { yCollab, yUndoManagerKeymap, ySyncAnnotation } from 'y-codemirror.next'
import { inkMarkerBypassFacet } from '../inkMarkers'
import type * as Y from 'yjs'
import type { LiveAwareness } from './liveAwareness'

/**
 * Text sync, remote cursors and selections (with the person's name and colour) and per-user undo:
 * Ctrl+Z only takes back this person's own edits, never the other person's.
 */
export const liveEditorExtension = (note: { ytext: Y.Text; awareness: LiveAwareness }): Extension => [
  yCollab(note.ytext, note.awareness),
  // What a peer wrote is the shared truth: it is applied as it is, only this person's own edits are protected.
  inkMarkerBypassFacet.of((transaction) => transaction.annotation(ySyncAnnotation) !== undefined),
  Prec.high(keymap.of(yUndoManagerKeymap)),
]
