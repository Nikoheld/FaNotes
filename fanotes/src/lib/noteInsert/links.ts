import { originalPath } from '../../../electron/windowsNames.mjs'
import { imageCandidates } from '../noteImagePaths'
import { parseHyperlink, resolveNoteLinkPath } from '../hyperlinks'

type Entry = Parameters<typeof resolveNoteLinkPath>[3][number]

const filePaths = (entries: readonly Entry[], into = new Set<string>()) => {
  for (const entry of entries) {
    if (entry.kind === 'folder') filePaths(entry.children ?? [], into)
    else into.add(entry.relativePath)
  }
  return into
}

const encoded = (path: string) => path.replace(/[%\s()<>]/gu, (char) => encodeURIComponent(char).replace(/\(/gu, '%28').replace(/\)/gu, '%29'))

/**
 * Links of a vault note, written so that they mean the same from another note. Only links that would mean something else
 * there are changed. A link inside the source (`#Überschrift`) stays: the heading comes along. `targets` are Markdown
 * destinations and `[[wiki targets` as written (core.mjs `linkTargetsIn`).
 */
export const linksFromOtherFolder = (targets: readonly string[], noteLinks: readonly string[], source: string | null, target: string, tree: readonly Entry[]): Array<[string, string]> => {
  // A file from outside the vault: its links point to notes and files that are not there, they stay as written.
  if (!source || source.split('/').slice(0, -1).join('/') === target.split('/').slice(0, -1).join('/')) return []
  const files = filePaths(tree)
  const changed = new Map<string, string>()
  for (const raw of [...targets, ...noteLinks.map((link) => `[[${link}`)]) {
    if (raw.startsWith('[[')) {
      const written = raw.slice(2)
      const hash = written.indexOf('#')
      const name = (hash < 0 ? written : written.slice(0, hash)).trim()
      const anchor = hash < 0 ? '' : written.slice(hash + 1)
      if (!name) continue
      const meant = resolveNoteLinkPath(name, anchor, source, tree)
      if (meant && resolveNoteLinkPath(name, anchor, target, tree) !== meant) changed.set(raw, `${originalPath(meant)}${hash < 0 ? '' : written.slice(hash)}`)
      continue
    }
    if (/^[a-z][a-z0-9+.-]*:/iu.test(raw) || raw.startsWith('#') || raw.startsWith('/')) continue
    const link = parseHyperlink(raw)
    const path = raw.replace(/[?#].*$/u, '')
    const suffix = raw.slice(path.length)
    let decoded = path
    try { decoded = decodeURIComponent(path) } catch { /* a bare % in a file name */ }
    const direct = (from: string) => imageCandidates(decoded, from).find((candidate) => files.has(candidate))
    const meant = direct(source) ?? (link?.kind === 'note' ? resolveNoteLinkPath(decoded, suffix.replace(/^#/u, ''), source, tree) : null)
    // Found by its bare name only, the link would change its meaning with the next note of that name.
    if (meant && direct(target) !== meant) changed.set(raw, `/${encoded(originalPath(meant))}${suffix}`)
    // A picture the tree does not list (inside `.fanotes`): its path counts from the vault root already.
    else if (!meant && /^(?:\.\.?\/)/u.test(decoded)) {
      const [first] = imageCandidates(decoded, source)
      if (first && !first.startsWith('..')) changed.set(raw, `/${encoded(first)}${suffix}`)
    }
  }
  return [...changed]
}
