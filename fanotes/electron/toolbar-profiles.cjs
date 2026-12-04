'use strict'

// `.fanotes/toolbar.json` in the main process: only the part that must follow folder renames and moves.
// The layout rules live in src/lib/toolbar/profiles.ts (renderer); this file keeps the same document shape:
//   { version: 1, default?, profiles?, folders?: { "<vault-relative folder>": { profile, updatedAt? } } }
// Everything it does not understand is passed through untouched.

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Parses the file text; anything that is not a toolbar document gives an empty one. */
function parseToolbarDocument(text) {
  try {
    const parsed = JSON.parse(text)
    return isPlainObject(parsed) ? parsed : { version: 1 }
  } catch {
    return { version: 1 }
  }
}

/**
 * Follows a rename or move of a folder: the assignments of the folder and everything below it get the new path
 * (`to === null` drops them). Returns the same object when nothing changes.
 */
function retargetToolbarFolders(doc, from, to) {
  if (!isPlainObject(doc) || !isPlainObject(doc.folders) || !from) return doc
  let changed = false
  const folders = {}
  for (const [folder, assignment] of Object.entries(doc.folders)) {
    if (folder === from || folder.startsWith(`${from}/`)) {
      changed = true
      if (to !== null) folders[`${to}${folder.slice(from.length)}`] = assignment
      continue
    }
    folders[folder] = assignment
  }
  return changed ? { ...doc, folders } : doc
}

function serializeToolbarDocument(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`
}

module.exports = { parseToolbarDocument, retargetToolbarFolders, serializeToolbarDocument }
