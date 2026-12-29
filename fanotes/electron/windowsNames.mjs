// This is a *local* namespace. Old clients never walk dot folders, upload dot files or
// load their bases. An unmarked fullwidth question mark always means exactly that.
const marker = /^\.fnw([1-9][0-9]*)?-/u
const devices = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/iu
const punctuation = '<>:"|?*'
const quote = '‛'
const pairs = [...punctuation].map((c) => [c, String.fromCharCode(c.charCodeAt(0) + 0xfee0)])
for (let i = 1; i < 32; i++) pairs.push([String.fromCharCode(i), String.fromCharCode(0x2400 + i)])
pairs.push(['.', '．'], [' ', '␠'], ['~', '～'])
const substitute = new Map(pairs)
const original = new Map(pairs.map(([a, b]) => [b, a]))

export const needsWindowsName = (name) => !name || /[<>:"|?*\0-\x1f]|[. ]$|~\d/u.test(name) || devices.test(name.split('.')[0].trim())

export function windowsName(name, slot = 0) {
  if (!slot && !needsWindowsName(name)) return name
  // A device name followed by a copy suffix can cease being a device name.
  if (!slot && devices.test(name.split('.')[0].trim())) slot = 1
  let out = '.fnw' + (slot || '') + '-'
  let offset = 0
  for (const c of name) {
    offset += c.length
    if (c === quote || original.has(c)) out += quote + c
    else if ((c === '.' || c === ' ') && offset < name.length) out += c
    else out += substitute.get(c) ?? c
  }
  return out
}

export function originalName(name) {
  const match = marker.exec(name)
  if (!match || /[\\/\0]/u.test(name)) return name
  let out = ''
  let quoted = false
  for (const c of name.slice(match[0].length)) {
    if (!quoted && c === quote) { quoted = true; continue }
    out += quoted ? c : original.get(c) ?? c
    quoted = false
  }
  // Never decode a hidden path, a separator, a traversal or a partial escape.
  if (!out || out.startsWith('.') || quoted || windowsName(out, Number(match[1] || 0)) !== name) return name
  return out
}

export const isWindowsAlias = (name) => originalName(name) !== name
export const hiddenEntry = (name) => name.startsWith('.') && !isWindowsAlias(name)
export const originalPath = (path) => path.includes('.fnw') ? path.split('/').map(originalName).join('/') : path

// Allocate in memory synchronously before any I/O. Reconstruct from state *and disk*
// (including after a crash or downgrade). Reserve the stem for the whole note family.
const family = /\.(?:md|markdown|pdf|famd|fanote)$/iu
/** One key for a file name: Unicode form and case folded away (as the importer's `fold`), so "x.pdf", "X.pdf" and an NFD "Prüfung.pdf" are the same name. */
const foldChar = (char) => {
  // Upper case, then lower case, where the upper case is one character: dotless ı and long ſ fold to i and s, while ß and SS stay different (as on Windows).
  const upper = char.toUpperCase()
  return [...upper].length === 1 ? upper.toLowerCase() : char.toLowerCase()
}
export const foldName = (value) => [...value.normalize('NFC')].map(foldChar).join('')
export class WindowsNames {
  #paths = new Map()
  #used = new Set()
  #families = new Map()
  #stems = new Set()

  constructor(paths = []) {
    for (const path of paths) this.#reserve(path)
  }

  #reserve(path) {
    let local = ''
    let logical = ''
    const parts = path.split('/')
    for (const [i, name] of parts.entries()) {
      const prefix = local && local + '/'
      const parent = logical && logical + '/'
      local = prefix + name
      logical = parent + originalName(name)
      const key = logical
      if (!this.#paths.has(key) && !needsWindowsName(name)) this.#paths.set(key, local)
      this.#used.add(foldName(local))
      if (i === parts.length - 1 && family.test(name)) {
        const stem = local.replace(family, '')
        const id = key.replace(family, '')
        if (!this.#families.has(id)) this.#families.set(id, stem)
        this.#stems.add(foldName(stem))
      }
    }
  }

  local(path) {
    let local = ''
    let logical = ''
    const parts = path.split('/')
    for (const [i, name] of parts.entries()) {
      logical = logical ? logical + '/' + name : name
      const key = logical
      const known = this.#paths.get(key)
      if (known) { local = known; continue }
      const prefix = local && local + '/'
      const extension = i === parts.length - 1 && name.match(family)?.[0]
      const sibling = extension && this.#families.get(key.slice(0, -extension.length))
      let slot = 0
      local = sibling ? sibling + extension : prefix + windowsName(name)
      while (this.#used.has(foldName(local)) || (extension && !sibling && this.#stems.has(foldName(local.slice(0, -extension.length))))) {
        local = prefix + windowsName(name, ++slot)
      }
      this.#paths.set(key, local)
      this.#used.add(foldName(local))
      if (extension && !sibling) {
        const stem = local.slice(0, -extension.length)
        this.#families.set(key.slice(0, -extension.length), stem)
        this.#stems.add(foldName(stem))
      }
    }
    return local
  }
}
