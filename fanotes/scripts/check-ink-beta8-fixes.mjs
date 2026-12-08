// Source checks for the beta8 ink fixes: section titles, layer-locked selections and export history.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
const pdf = readFileSync(join(root, 'src/components/PdfNoteView.tsx'), 'utf8')
const fn = (source, name) => {
  const start = source.indexOf(`const ${name} = useCallback(`)
  assert.ok(start >= 0, `${name} exists`)
  const end = source.indexOf('\n  }, [', start)
  return source.slice(start, end)
}

// A typed section title bumps the revision: it arms the autosave and defeats a stale in-flight "clean".
const title = fn(board, 'setSectionTitle')
assert.match(title, /bumpRevision\(\)/, 'setSectionTitle bumps the revision')
assert.match(board, /\[bumpRevision, commitSections, setDirty\]/)

// Delete and arrow nudge drop strokes whose layer was locked or hidden after the lasso.
assert.match(board, /const actionableSelection = \(\) =>/)
assert.match(board, /selectableIndexes\(strokesRef\.current, selected, layersRef\.current/)
assert.match(fn(board, 'deleteSelectedInk'), /new Set\(actionableSelection\(\)\)/)
assert.match(fn(board, 'nudgeSelectedInk'), /const indexes = actionableSelection\(\)/)

// Export restores cloned history: the move/resize and foreign-erase steps are keyed again on the new entries.
assert.match(board, /const undoSteps = stepsOf\(undoRef\.current\)/)
assert.match(board, /rekey\(saved\.undo, undoSteps\)/)
assert.match(board, /rekey\(saved\.redo, redoSteps\)/)

// Seite drehen: clicks queue and read the stored turn.
assert.match(pdf, /currentRotation: \(\) => rotationRef\.current/)
assert.match(pdf, /turnChainRef\.current\.then\(run, run\)/)
console.log('ink-beta8-fixes: ok')
