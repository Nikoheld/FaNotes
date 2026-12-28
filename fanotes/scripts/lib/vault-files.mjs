import fs from 'node:fs'
import path from 'node:path'

const goneAsNull = (look) => { try { return look() } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error } }

/**
 * The files of a vault while the app works in it, as sorted names below `folder` with `/` between folders. `readdirSync` with
 * `recursive` falls over when the app moves a folder in the middle of its walk (ENOENT); here what goes meanwhile is gone.
 * Whatever begins with a dot is the app's own (`.fanotes`: history, trash, caches) and left out; `hidden: true` gives it too, for
 * "nowhere in the vault" and for folders of the app itself. `folders: true` names the folders as well.
 * A `folder` that is not there at all is still an error.
 */
export const vaultFiles = (folder, { hidden = false, folders = false } = {}) => {
  const names = []
  const walk = (entries, below) => {
    for (const entry of entries) {
      if (!hidden && entry.name.startsWith('.')) continue
      const name = below + entry.name
      const full = path.join(folder, name)
      if (entry.isDirectory()) {
        const inside = goneAsNull(() => fs.readdirSync(full, { withFileTypes: true }))
        if (inside && folders) names.push(name)
        if (inside) walk(inside, `${name}/`)
      } else if (entry.isFile() || goneAsNull(() => fs.statSync(full))?.isFile()) names.push(name)
    }
  }
  walk(fs.readdirSync(folder, { withFileTypes: true }), '')
  return names.sort()
}
