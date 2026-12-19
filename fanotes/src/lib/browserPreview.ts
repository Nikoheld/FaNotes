import { APP_VERSION } from './appVersion'
import { DEFAULT_SETTINGS } from '../defaults'
import { getUiLanguage } from '../i18n'
import type { AiStreamEvent, AppSettings, DrawingLibraryDocument, FaNotesApi, UpdateState, VaultEntry, WorksheetDocument } from '../types'
import { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from './spellingResources'
import { loadBrowserHandwritingRecognitionResources } from './handwritingRecognitionResources'
import { createBrowserAddonsApi } from './addons/browserAddonsApi'
import {
  applyFolderLocations,
  contentDirectory,
  contentRoots,
  forgetFolderLocations,
  isPlaceholderDescendant,
  planFolderContentMove,
  resolveWebStoredPath,
  retargetFolderLocations,
  validateWebFolderPaths,
  type FolderLocationMap,
} from './webFolderLocations'

export const BROWSER_INITIAL_FILES: Record<string, string> = {
  'Willkommen.md': `# Willkommen bei FaNotes

Hier treffen **Markdown**, freie Handschrift und schön gesetzte Mathematik auf derselben ruhigen Notizseite zusammen. Deine Notizen bleiben normale Markdown-Dateien und lassen sich jederzeit auch mit anderen Editoren öffnen.

## Schnellstart

- Wähle links einen Bereich oder erstelle einen eigenen Ordner.
- Schreibe mit Tastatur oder Grafiktablett direkt auf derselben Notizseite.
- Importiere Bilder oder PDFs als Arbeitsblätter und fülle sie mit Textfeldern oder dem Stift aus.
- Konvertierte Mathematik wird als LaTeX gespeichert und sauber gesetzt dargestellt.
- Mit \`[[Notizname]]\` kannst du später Wissensseiten miteinander verbinden.

## Handschrift: schreiben wie auf Papier

1. Öffne eine Notiz und aktiviere oben den **Stift**.
2. Schreibe mit Grafiktablett, Touch-Stift oder Maus direkt auf die sichtbare Seite. Tastaturtext und Tinte bleiben dabei in derselben Ansicht.
3. Stiftfarbe, Breite, Druckempfindlichkeit, Glättung und Papierart findest du unter **Einstellungen → Stift & Erkennung**.

Deine Striche werden als editierbare Tinte automatisch im Vault gespeichert. Eine Seite darf vollständig handschriftlich bleiben – eine Umwandlung in Text ist niemals Pflicht.

### Natürlich löschen

- Kritzele ein geschriebenes Wort oder einen Zeichenbereich mehrfach hin und her durch, um ihn direkt zu löschen.
- Unter **Durchkritzel-Empfindlichkeit** stellst du von 0 bis 100 Prozent ein, wie gründlich du dafür kritzeln musst.
- Für einzelne Striche gibt es weiterhin den Radierer. Mit **Strg+Z** holst du eine versehentliche Löschung sofort zurück.

### Handschrift erkennen und konvertieren

- FaNotes erstellt im Hintergrund eine lokale, unsichtbare Transkription. Dadurch findet die Vault-Suche auch noch nicht konvertierte Handschrift, ohne das Aussehen der Seite zu verändern.
- Mit **Bereich konvertieren** rahmst du nur die gewünschte Stelle ein; **Seite konvertieren** verarbeitet die gesamte Seite.
- **Automatisch** unterscheidet normale Sätze von Mathematik. Brüche, Wurzeln, Hoch- und Tiefstellungen sowie Grenzen an Summen und Integralen werden anhand ihrer räumlichen Anordnung gelesen.
- Die Standarderkennung funktioniert sofort ohne Training. In **GlyphenWerk** kannst du zusätzliche Beispiele deiner eigenen Schrift erfassen, testen und damit die Erkennung personalisieren.

### Mathematik mit dem Stift

- Der Mathematik-Löser kann einen handschriftlichen Term nach einem Doppeltipp vereinfachen oder eine Gleichung lösen.
- Der Mathematik-Korrigierer prüft einen eingerahmten Rechenweg Schritt für Schritt und markiert nur sicher nachweisbare Fehler.
- Nach persönlichem GlyphenWerk-Training kann **Text → Handschrift** getippten Text oder berechnete Lösungen als variierende, verbundene Tinte einfügen.

> Alles bleibt lokal: sichtbare Tinte, Suchtranskription und persönliches Training verlassen dein Gerät nicht durch FaNotes.

## Kleine Handschrift-Übung

- [ ] Schreibe ein Wort mit dem Stift und lösche es durch Durchkritzeln.
- [ ] Schreibe einen kurzen Satz und finde ihn anschließend über die Suche.
- [ ] Schreibe einen Bruch oder eine Wurzel und probiere **Bereich konvertieren** aus.

Viel Freude beim Festhalten deiner Gedanken!
`,
  'Mathematik/Analysis.md': '# Analysis\n\n## Integrale\n\n$$\\int_a^b f(x)\\,dx$$\n\n#mathematik #prüfung\n',
  'Deutsch/Literatur.md': '# Literatur\n\nGedanken und Textanalysen sammeln.\n',
}

export const BROWSER_INITIAL_FILES_EN: Record<string, string> = {
  'Welcome.md': `# Welcome to FaNotes

This calm note page brings **Markdown**, free handwriting, and beautifully typeset mathematics together. Your notes remain standard Markdown files and can always be opened in other editors.

## Quick start

- Choose an area on the left or create your own folder.
- Write with the keyboard or a drawing tablet directly on the same note page.
- Import images or PDFs as worksheets and fill them in with text boxes or your pen.
- Converted mathematics is stored as LaTeX and displayed with clean typesetting.
- Use \`[[Note name]]\` to connect knowledge pages later.

## Handwriting: write as you would on paper

1. Open a note and enable the **Pen** at the top.
2. Write directly on the visible page with a drawing tablet, touch pen, or mouse. Typed text and ink stay in the same view.
3. Pen color, width, pressure sensitivity, smoothing, and paper style are available under **Settings → Pen & Recognition**.

Your strokes are saved automatically as editable ink in the vault. A page can remain entirely handwritten—converting it to text is always optional.

### Erase naturally

- Scribble back and forth over a written word or area several times to erase it directly.
- Use **Scribble erase sensitivity** from 0 to 100 percent to control how thoroughly you need to scribble.
- The eraser remains available for individual strokes. Press **Ctrl+Z** to restore something you erased by accident.

### Recognize and convert handwriting

- FaNotes creates a local, invisible transcript in the background. Vault search can therefore find handwriting that has not been converted yet without changing how the page looks.
- Use **Convert selection** to frame only the area you want; **Convert page** processes the complete page.
- **Automatic** distinguishes ordinary sentences from mathematics. Fractions, roots, superscripts, subscripts, and limits on sums and integrals are read from their spatial arrangement.
- Standard recognition works immediately without training. In **GlyphenWerk**, you can capture and test examples of your own writing to personalize recognition.

### Mathematics with the pen

- After a double-tap, the math solver can simplify a handwritten expression or solve an equation.
- The math checker reviews a selected calculation step by step and marks only errors that can be proven reliably.
- After personal GlyphenWerk training, **Text → Handwriting** can insert typed text or calculated solutions as naturally varying, connected ink.

> Everything stays local: visible ink, search transcripts, and personal training never leave your device through FaNotes.

## A short handwriting exercise

- [ ] Write a word with the pen and erase it by scribbling over it.
- [ ] Write a short sentence, then find it through search.
- [ ] Write a fraction or root and try **Convert selection**.

Enjoy capturing your thoughts!
`,
  'Mathematics/Analysis.md': '# Analysis\n\n## Integrals\n\n$$\\int_a^b f(x)\\,dx$$\n\n#mathematics #exam\n',
  'German/Literature.md': '# Literature\n\nCollect ideas and text analyses.\n',
}

export const BROWSER_STARTER_SUBJECTS = [
  { name: 'Mathematik', color: '#2a6f97' },
  { name: 'AMAT', color: '#9065b0' },
  { name: 'Deutsch', color: '#c4554d' },
  { name: 'Englisch', color: '#0f7b6c' },
  { name: 'Französisch', color: '#1d5f86' },
  { name: 'Physik', color: '#7c6a9a' },
  { name: 'Chemie', color: '#d9730d' },
  { name: 'Biologie', color: '#448361' },
  { name: 'Geschichte', color: '#ba9b4a' },
  { name: 'Geografie', color: '#b5588a' },
  { name: 'Informatik', color: '#337ea9' },
  { name: 'Wirtschaft', color: '#c47d4e' },
]
export const BROWSER_STARTER_SUBJECTS_EN = [
  { name: 'Mathematics', color: '#2a6f97' },
  { name: 'AMAT', color: '#9065b0' },
  { name: 'German', color: '#c4554d' },
  { name: 'English', color: '#0f7b6c' },
  { name: 'French', color: '#1d5f86' },
  { name: 'Physics', color: '#7c6a9a' },
  { name: 'Chemistry', color: '#d9730d' },
  { name: 'Biology', color: '#448361' },
  { name: 'History', color: '#ba9b4a' },
  { name: 'Geography', color: '#b5588a' },
  { name: 'Computer Science', color: '#337ea9' },
  { name: 'Economics', color: '#c47d4e' },
]

const BROWSER_OTHER_STARTER_FOLDERS = [
  { name: 'Vorlesungen', color: '#2a6f97' }, { name: 'Seminare', color: '#9065b0' },
  { name: 'Forschung', color: '#0f7b6c' }, { name: 'Prüfungen', color: '#c4554d' },
  { name: 'Literatur', color: '#ba9b4a' }, { name: 'Persönlich', color: '#c4554d' },
  { name: 'Ideen', color: '#9065b0' }, { name: 'Projekte', color: '#337ea9' },
  { name: 'Tagebuch', color: '#448361' }, { name: 'Dokumente', color: '#ba9b4a' },
  { name: 'Meetings', color: '#9065b0' }, { name: 'Aufgaben', color: '#c4554d' },
  { name: 'Wissen', color: '#0f7b6c' }, { name: 'Archiv', color: '#ba9b4a' },
]
const BROWSER_OTHER_STARTER_FOLDERS_EN = [
  { name: 'Lectures', color: '#2a6f97' }, { name: 'Seminars', color: '#9065b0' },
  { name: 'Research', color: '#0f7b6c' }, { name: 'Exams', color: '#c4554d' },
  { name: 'Reading', color: '#ba9b4a' }, { name: 'Personal', color: '#c4554d' },
  { name: 'Ideas', color: '#9065b0' }, { name: 'Projects', color: '#337ea9' },
  { name: 'Journal', color: '#448361' }, { name: 'Documents', color: '#ba9b4a' },
  { name: 'Meetings', color: '#9065b0' }, { name: 'Tasks', color: '#c4554d' },
  { name: 'Knowledge', color: '#0f7b6c' }, { name: 'Archive', color: '#ba9b4a' },
]

export const browserInitialFiles = () => getUiLanguage() === 'en' ? BROWSER_INITIAL_FILES_EN : BROWSER_INITIAL_FILES
export const browserStarterSubjects = () => getUiLanguage() === 'en' ? BROWSER_STARTER_SUBJECTS_EN : BROWSER_STARTER_SUBJECTS
export const browserStarterFolders = () => {
  const folders = getUiLanguage() === 'en'
    ? [...BROWSER_STARTER_SUBJECTS_EN, ...BROWSER_OTHER_STARTER_FOLDERS_EN]
    : [...BROWSER_STARTER_SUBJECTS, ...BROWSER_OTHER_STARTER_FOLDERS]
  return [...new Map(folders.map((folder) => [folder.name, folder])).values()]
}

const uniquePath = (preferred: string, exists: (path: string) => boolean) => {
  if (!exists(preferred)) return preferred
  const dot = preferred.lastIndexOf('.')
  const stem = dot > 0 ? preferred.slice(0, dot) : preferred
  const extension = dot > 0 ? preferred.slice(dot) : ''
  let number = 2
  while (exists(`${stem} ${number}${extension}`)) number += 1
  return `${stem} ${number}${extension}`
}

const previewAiCancelled = new Set<string>()
const previewAiListeners = new Set<(event: AiStreamEvent) => void>()
/** A canned answer for the browser demo: fixes a few typos, shortens, or answers with a fixed sentence. */
const previewAiAnswer = (prompt: string): string => {
  const material = /<text>\n([\s\S]*?)\n<\/text>/u.exec(prompt)?.[1] ?? ''
  const task = /TASK: ([^\n]*)/u.exec(prompt)?.[1] ?? ''
  if (/flashcards/u.test(task)) return '{"cards":[{"q":"Was ist die Kernaussage?","a":"Die Kernaussage steht im Text."},{"q":"Was ist ein zweiter Punkt?","a":"Ein zweiter Punkt aus dem Text."}]}'
  if (/multiple-choice/u.test(task)) return '{"questions":[{"question":"Was stimmt?","options":["A","B","C","D"],"answer":1,"explanation":"Weil B stimmt."}]}'
  if (/Pick the most important/u.test(task)) return `{"marks":[{"quote":"${(material.split(/(?<=[.!?])\s/u)[0] ?? '').replace(/"/gu, '')}"}]}`
  if (/Fix spelling/u.test(task)) return material.replace(/\bZele\b/gu, 'Zelle').replace(/\bteh\b/gu, 'the').replace(/ein Tippfehler/gu, 'einen Tippfehler')
  if (/Rewrite for clarity/u.test(task)) return material.replace(/Collect/gu, 'Gather')
  if (/clearly shorter/u.test(task)) return material.split(/(?<=[.!?])\s/u)[0] ?? material
  if (/Summarize/u.test(task)) return '- Kernpunkt eins\n- Kernpunkt zwei'
  if (/Explain|Answer the user/u.test(task)) return 'Kurz erklärt: **Die Zelle** ist die kleinste Einheit des Lebens.'
  return material
}

export function createBrowserPreviewApi(): FaNotesApi {
  const english = getUiLanguage() === 'en'
  const starterSubjects = browserStarterSubjects()
  let settings = { ...DEFAULT_SETTINGS, ...(english ? { recognitionLanguage: 'en' as const, defaultFolder: 'Inbox', dailyNotesFolder: 'Daily Notes' } : {}) }
  const files = new Map(Object.entries(browserInitialFiles()))
  const initialFolders = [english ? 'Inbox' : 'Eingang', ...starterSubjects.map(({ name }) => name)]
  const folders = new Set(initialFolders)
  let folderLocations: FolderLocationMap = {}
  const folderColors = new Map<string, string>([[english ? 'Inbox' : 'Eingang', '#6b7280'], ...starterSubjects.map(({ name, color }) => [name, color] as [string, string])])
  const assets = new Map<string, string>()
  const drawings = new Map<string, DrawingLibraryDocument>()
  const worksheets = new Map<string, WorksheetDocument>()
  const updateState: UpdateState = {
    status: 'up-to-date',
    supported: false,
    currentVersion: APP_VERSION,
    latestVersion: APP_VERSION,
    publishedAt: new Date().toISOString(),
    releaseNotes: [],
    downloadedBytes: 0,
    totalBytes: 0,
    progress: 0,
    error: null,
    block: null,
    checkedAt: new Date().toISOString(),
    installationKind: 'managed-appimage',
    autoCheckUpdates: true,
    autoDownloadUpdates: true,
    installUpdatesOnQuit: true,
    updateChannel: 'stable',
  }

  const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')
  const nameOf = (path: string) => path.split('/').pop() ?? path
  const storedExists = (candidate: string) => files.has(candidate) || folders.has(candidate)
  const resolveStored = (logical: string, allowMissing = false) => resolveWebStoredPath(folderLocations, logical, storedExists, allowMissing)
  const listStored = (parent: string): VaultEntry[] => {
    const items: VaultEntry[] = []
    folders.forEach((folder) => {
      if (parentOf(folder) !== parent) return
      items.push({ name: nameOf(folder), relativePath: folder, kind: 'folder', color: folderColors.get(folder), children: [] })
    })
    files.forEach((content, relativePath) => {
      if (parentOf(relativePath) !== parent) return
      items.push({ name: nameOf(relativePath), relativePath, kind: 'file', extension: 'md', size: content.length })
    })
    return items
  }

  const tree = () => {
    const root: VaultEntry[] = []
    const directories = new Map<string, VaultEntry[]>()
    directories.set('', root)
    ;[...folders].sort().forEach((folder) => {
      if (isPlaceholderDescendant(folder, folderLocations)) return
      const parts = folder.split('/')
      const name = parts.pop()!
      const parent = parts.join('/')
      const children: VaultEntry[] = []
      directories.set(folder, children)
      const bucket = directories.get(parent) ?? root
      bucket.push({ name, relativePath: folder, kind: 'folder', color: folderColors.get(folder), children })
    })
    files.forEach((content, relativePath) => {
      if (isPlaceholderDescendant(relativePath, folderLocations)) return
      const parts = relativePath.split('/')
      const name = parts.pop()!
      const parent = parts.join('/')
      ;(directories.get(parent) ?? root).push({ name, relativePath, kind: 'file', extension: 'md', size: content.length })
    })
    applyFolderLocations(root, folderLocations, listStored)
    const sort = (entries: VaultEntry[]) => entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, getUiLanguage()) : a.kind === 'folder' ? -1 : 1).forEach((entry) => entry.children && sort(entry.children))
    sort(root)
    return root
  }

  return {
    platform: 'browser-preview',
    bootstrap: async () => ({ vaultPath: english ? '/home/demo/Documents/FaNotes' : '/home/demo/Dokumente/FaNotes', vaultName: english ? 'School' : 'Schule', settings, onboardingRequired: false, starterSubjects }),
    reportRendererReady: () => undefined,
    completeOnboarding: async () => ({ vaultPath: english ? '/home/demo/Documents/FaNotes' : '/home/demo/Dokumente/FaNotes', vaultName: english ? 'School' : 'Schule', settings, onboardingRequired: false, starterSubjects }),
    selectVault: async () => ({ vaultPath: english ? '/home/demo/Documents/FaNotes' : '/home/demo/Dokumente/FaNotes', vaultName: english ? 'School' : 'Schule', settings, onboardingRequired: false, starterSubjects }),
    getCachedTree: async () => tree(),
    getFastTree: async () => tree(),
    getTree: async () => tree(),
    entryMissing: async () => false,
    readFile: async (path) => {
      const content = files.get(resolveStored(path, false))
      if (content === undefined) throw new Error('Datei nicht gefunden.')
      return content
    },
    readAssetDataUrl: async (path) => assets.get(path) ?? '',
    readFamdInk: async () => null,
    readNoteCompanion: async () => null,
    readNotePaperStyle: async () => null,
    setNotePaperStyle: async (_path, paperStyle) => paperStyle,
    readNoteLinks: async () => [],
    writeNoteLinks: async (_path, links) => links,
    readNoteBackups: async () => [],
    writeNoteBackups: async (_path, backups) => backups,
    writeNoteTextFields: async (_path, fields) => fields,
    readSubjectBooks: async () => [],
    writeSubjectBooks: async (books) => books,
    importSubjectBook: async () => null,
    openSubjectBookPopout: async (path) => ({ open: true, bookPath: path }),
    closeSubjectBookPopout: async () => ({ open: false }),
    onSubjectBookPopoutClosed: () => () => {},
    readAssetBytes: async (path) => {
      const source = assets.get(path) ?? ''
      if (!source) throw new Error('Die lokale Bild- oder PDF-Datei wurde nicht gefunden.')
      if (source.startsWith('data:')) {
        const comma = source.indexOf(',')
        if (comma < 0) throw new Error('Ungültige Data-URL.')
        const header = source.slice(0, comma)
        const body = source.slice(comma + 1)
        if (/;base64/iu.test(header)) {
          const binary = atob(body)
          const bytes = new Uint8Array(binary.length)
          for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
          return bytes
        }
        return new TextEncoder().encode(decodeURIComponent(body))
      }
      const response = await fetch(source)
      if (!response.ok) throw new Error(`Datei konnte nicht geladen werden (HTTP ${response.status}).`)
      return new Uint8Array(await response.arrayBuffer())
    },
    loadSpellingResources: loadBrowserSpellingResources,
    loadSpellingWordCandidates: loadBrowserSpellingWordCandidates,
    loadHandwritingRecognitionResources: loadBrowserHandwritingRecognitionResources,
    writeFile: async (path, content) => { files.set(resolveStored(path, true), content); return { modifiedAt: new Date().toISOString() } },
    createNote: async (parent = '', preferredName = english ? 'Untitled Note' : 'Unbenannte Notiz') => {
      const filename = preferredName.toLowerCase().endsWith('.md') ? preferredName : `${preferredName}.md`
      const physicalParent = contentDirectory(folderLocations, parent, (candidate) => folders.has(candidate))
      const roots = contentRoots(folderLocations, parent)
      const taken = (candidateName: string) => roots.some((root) => files.has([root, candidateName].filter(Boolean).join('/')) || folders.has([root, candidateName].filter(Boolean).join('/')))
      const base = filename.replace(/\.md$/iu, '')
      let chosen = filename
      if (taken(chosen)) {
        let index = 2
        while (taken(`${base} ${index}.md`)) index += 1
        chosen = `${base} ${index}.md`
      }
      const path = [physicalParent, chosen].filter(Boolean).join('/')
      const logicalPath = [parent, chosen].filter(Boolean).join('/')
      files.set(path, `# ${chosen.replace(/\.md$/i, '')}\n\n`)
      return { relativePath: logicalPath, entry: { name: chosen, relativePath: logicalPath, kind: 'file', extension: 'md' } }
    },
    createFolder: async (parent = '', preferredName = english ? 'New Folder' : 'Neuer Ordner') => {
      const physicalParent = contentDirectory(folderLocations, parent, (candidate) => folders.has(candidate))
      const roots = contentRoots(folderLocations, parent)
      const taken = (candidateName: string) => roots.some((root) => folders.has([root, candidateName].filter(Boolean).join('/')) || files.has([root, candidateName].filter(Boolean).join('/')))
      let chosen = preferredName
      if (taken(chosen)) {
        let index = 2
        while (taken(`${preferredName} ${index}`)) index += 1
        chosen = `${preferredName} ${index}`
      }
      const path = [physicalParent, chosen].filter(Boolean).join('/')
      const logicalPath = [parent, chosen].filter(Boolean).join('/')
      folders.add(path)
      return { relativePath: logicalPath, entry: { name: chosen, relativePath: logicalPath, kind: 'folder', children: [] } }
    },
    setFolderColor: async (path, color) => {
      const stored = folders.has(path) ? path : resolveStored(path, false)
      if (!folders.has(stored)) throw new Error('Ordner nicht gefunden.')
      if (color) folderColors.set(stored, color)
      else folderColors.delete(stored)
      return { color }
    },
    getFolderLocations: async (path) => {
      if (!folders.has(path) && !folders.has(resolveStored(path, false))) throw new Error('Ordner nicht gefunden.')
      return { paths: [...(folderLocations[path] ?? [])] }
    },
    pickFolderLocation: async () => null,
    setFolderLocations: async (path, rawPaths, moveContents) => {
      if (!folders.has(path)) throw new Error('Ordner nicht gefunden.')
      const validated = validateWebFolderPaths(path, rawPaths, folderLocations, (candidate) => folders.has(candidate), (value) => value.replace(/^\/+|\/+$/gu, ''))
      const previous = folderLocations[path] ?? []
      const oldPrimary = previous[0] ?? path
      const newPrimary = validated[0] ?? path
      let moved = 0
      let conflicts: string[] = []
      if (moveContents && oldPrimary !== newPrimary) {
        const plan = planFolderContentMove(oldPrimary, newPrimary, [...files.keys()], [...folders])
        conflicts = plan.conflicts
        for (const move of plan.folderMoves) {
          if (!folders.has(move.from)) continue
          folders.delete(move.from)
          folders.add(move.to)
          const color = folderColors.get(move.from)
          if (color) {
            folderColors.delete(move.from)
            folderColors.set(move.to, color)
          }
        }
        for (const move of plan.fileMoves) {
          const content = files.get(move.from)
          if (content === undefined) continue
          files.delete(move.from)
          files.set(move.to, content)
          moved += 1
        }
      }
      if (validated.length) folderLocations = { ...folderLocations, [path]: validated }
      else {
        const next = { ...folderLocations }
        delete next[path]
        folderLocations = next
      }
      return { paths: validated, moved, conflicts }
    },
    renameEntry: async (path, nextName) => {
      const logical = path
      path = resolveStored(path, false)
      const wasFolder = folders.has(path) && !files.has(path)
      const parent = path.split('/').slice(0, -1).join('/')
      const next = [parent, nextName].filter(Boolean).join('/')
      if (files.has(path)) {
        const content = files.get(path)!
        files.delete(path)
        const storedNext = next.toLowerCase().endsWith('.md') ? next : `${next}.md`
        files.set(storedNext, content)
        return [parentOf(logical), nameOf(storedNext)].filter(Boolean).join('/')
      }
      const movedFolders = [...folders].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`))
      movedFolders.forEach((candidate) => {
        folders.delete(candidate)
        folders.add(candidate === path ? next : `${next}${candidate.slice(path.length)}`)
      })
      const movedFiles = [...files.entries()].filter(([candidate]) => candidate.startsWith(`${path}/`))
      movedFiles.forEach(([candidate, content]) => {
        files.delete(candidate)
        files.set(`${next}${candidate.slice(path.length)}`, content)
      })
      const movedColors = [...folderColors.entries()].filter(([candidate]) => candidate === path || candidate.startsWith(`${path}/`))
      movedColors.forEach(([candidate, color]) => {
        folderColors.delete(candidate)
        folderColors.set(candidate === path ? next : `${next}${candidate.slice(path.length)}`, color)
      })
      const shown = [parentOf(logical), nameOf(next)].filter(Boolean).join('/')
      if (wasFolder) folderLocations = retargetFolderLocations(folderLocations, logical, shown)
      return shown
    },
    moveEntry: async (rawPath, rawDestFolder) => {
      const logical = rawPath
      const path = resolveStored(rawPath, false)
      const logicalDest = typeof rawDestFolder === 'string' ? rawDestFolder.replace(/^\/+|\/+$/gu, '') : ''
      const movingFolder = folders.has(path) && !files.has(path)
      const dest = movingFolder ? logicalDest : contentDirectory(folderLocations, logicalDest, (candidate) => folders.has(candidate))
      if (dest && !folders.has(dest)) throw new Error('Der Zielordner wurde nicht gefunden.')
      if (dest === path || dest.startsWith(`${path}/`)) throw new Error('Ein Ordner kann nicht in sich selbst verschoben werden.')
      const parent = path.split('/').slice(0, -1).join('/')
      if (parent === dest) return logical
      const name = path.split('/').pop() || path
      const nextPreferred = [dest, name].filter(Boolean).join('/')
      const exists = (candidate: string) => files.has(candidate) || folders.has(candidate)
      let next = nextPreferred
      if (exists(next)) {
        const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : ''
        const base = extension ? name.slice(0, -extension.length) : name
        let index = 2
        while (exists([dest, `${base} ${index}${extension}`].filter(Boolean).join('/'))) index += 1
        next = [dest, `${base} ${index}${extension}`].filter(Boolean).join('/')
      }
      if (files.has(path)) {
        const content = files.get(path)!
        files.delete(path)
        files.set(next, content)
        return [logicalDest, nameOf(next)].filter(Boolean).join('/')
      }
      const movedFolders = [...folders].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`))
      movedFolders.forEach((candidate) => {
        folders.delete(candidate)
        folders.add(candidate === path ? next : `${next}${candidate.slice(path.length)}`)
      })
      const movedFiles = [...files.entries()].filter(([candidate]) => candidate.startsWith(`${path}/`))
      movedFiles.forEach(([candidate, content]) => {
        files.delete(candidate)
        files.set(`${next}${candidate.slice(path.length)}`, content)
      })
      const movedColors = [...folderColors.entries()].filter(([candidate]) => candidate === path || candidate.startsWith(`${path}/`))
      movedColors.forEach(([candidate, color]) => {
        folderColors.delete(candidate)
        folderColors.set(candidate === path ? next : `${next}${candidate.slice(path.length)}`, color)
      })
      const shown = [logicalDest, nameOf(next)].filter(Boolean).join('/')
      if (movingFolder) folderLocations = retargetFolderLocations(folderLocations, logical, shown)
      return shown
    },
    trashEntry: async (rawPath) => {
      const logical = rawPath
      const path = resolveStored(rawPath, false)
      const forgotten = forgetFolderLocations(folderLocations, logical)
      if (forgotten !== folderLocations) folderLocations = forgotten
      ;[...files.keys()].forEach((candidate) => {
        if (candidate === path || candidate.startsWith(`${path}/`)) files.delete(candidate)
      })
      ;[...folders].forEach((candidate) => {
        if (candidate === path || candidate.startsWith(`${path}/`)) folders.delete(candidate)
      })
      ;[...folderColors.keys()].forEach((candidate) => {
        if (candidate === path || candidate.startsWith(`${path}/`)) folderColors.delete(candidate)
      })
    },
    search: async (query) => {
      const needle = query.toLocaleLowerCase('de')
      const noteHits = [...files.entries()].flatMap(([relativePath, content]) => content.toLocaleLowerCase('de').includes(needle) ? [{ relativePath, title: relativePath.split('/').pop()!.replace(/\.md$/i, ''), excerpt: content.replace(/[#*_`]/g, '').slice(0, 180), matches: 1, kind: 'note' as const }] : [])
      const drawingHits = [...drawings.values()].flatMap((drawing) => {
        try {
          const document = JSON.parse(drawing.drawingJson) as { searchTranscript?: unknown }
          const transcript = typeof document.searchTranscript === 'string' ? document.searchTranscript : ''
          const searchable = `${drawing.title}\n${transcript}`
          if (!searchable.toLocaleLowerCase('de').includes(needle)) return []
          return [{
            relativePath: drawing.dataRelativePath,
            title: drawing.title,
            excerpt: searchable.slice(0, 180),
            matches: 1,
            kind: 'drawing' as const,
            drawingId: drawing.id,
          }]
        } catch {
          return []
        }
      })
      return [...noteHits, ...drawingHits]
    },
    saveDrawing: async ({ id = crypto.randomUUID(), title, imageData, drawingJson }) => {
      const imageRelativePath = `.fanotes/assets/${id}.png`
      const dataRelativePath = `.fanotes/assets/${id}.json`
      let updatedAt = new Date().toISOString()
      try {
        const parsed = JSON.parse(drawingJson) as { updatedAt?: unknown }
        if (typeof parsed.updatedAt === 'string') updatedAt = parsed.updatedAt
      } catch {
        // The desktop side validates JSON; the preview keeps its fallback timestamp.
      }
      if (imageData) assets.set(imageRelativePath, imageData)
      drawings.set(id, { id, title, updatedAt, imageRelativePath, dataRelativePath, drawingJson })
      return { id, title, updatedAt, imageRelativePath, dataRelativePath }
    },
    listDrawings: async () => [...drawings.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ drawingJson: _drawingJson, ...item }) => item),
    readDrawing: async (id) => {
      const drawing = drawings.get(id)
      if (!drawing) throw new Error('Zeichnung nicht gefunden.')
      return { ...drawing }
    },
    importPdfNote: async () => null,
    importWorksheet: async () => {
      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const sourceRelativePath = `.fanotes/worksheets/${id}.png`
      const dataRelativePath = `.fanotes/worksheets/${id}.json`
      const document: WorksheetDocument = {
        schemaVersion: 1,
        id,
        title: 'Demo-Arbeitsblatt',
        kind: 'image',
        mimeType: 'image/png',
        sourceRelativePath,
        dataRelativePath,
        createdAt: now,
        updatedAt: now,
        textBoxes: [],
      }
      const demo = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1273" viewBox="0 0 900 1273"><rect width="900" height="1273" fill="#fff"/><text x="70" y="100" font-family="sans-serif" font-size="38" font-weight="700" fill="#242733">Demo-Arbeitsblatt</text><text x="70" y="154" font-family="sans-serif" font-size="20" fill="#555">Trage deine Antworten mit Tastatur oder Stift ein.</text>${Array.from({ length: 9 }, (_, index) => `<text x="75" y="${260 + index * 95}" font-family="sans-serif" font-size="24" fill="#252833">${index + 1}. Aufgabe ${index + 1}</text><line x1="300" y1="${268 + index * 95}" x2="820" y2="${268 + index * 95}" stroke="#aeb3c0" stroke-width="2"/>`).join('')}</svg>`
      assets.set(sourceRelativePath, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(demo)}`)
      worksheets.set(id, document)
      return { ...document, textBoxes: [] }
    },
    importOneNote: async () => null,
    importOneNotePages: async () => ({ imported: [], skipped: [], failed: [], cancelled: false, inkPages: 0, layoutPages: 0, imageCount: 0, strokeCount: 0, warnings: [] }),
    cancelOneNoteImport: async () => ({ cancelled: false }),
    closeOneNote: async () => ({ closed: true }),
    onOneNoteProgress: () => () => {},
    readWorksheetHtml: async () => {
      throw new Error('Importierte OneNote-Seiten gibt es nur in der Desktop-App.')
    },
    readWorksheet: async (id) => {
      const document = worksheets.get(id)
      if (!document) throw new Error('Arbeitsblatt nicht gefunden.')
      return structuredClone(document)
    },
    saveWorksheet: async (document) => {
      const saved = { ...structuredClone(document), updatedAt: new Date().toISOString() }
      worksheets.set(document.id, saved)
      return structuredClone(saved)
    },
    deleteWorksheet: async (id) => {
      const document = worksheets.get(id)
      if (document) {
        worksheets.delete(id)
        assets.delete(document.sourceRelativePath)
      }
      return { id }
    },
    lmStudioListModels: async () => [{
      key: 'fanotes/demo-local-8b',
      displayName: 'FaNotes Demo Local 8B',
      publisher: 'Browser-Vorschau',
      quantization: 'Q4_K_M',
      params: '8B',
      loaded: true,
      maxContextLength: 32_768,
      description: 'Lokales Vorschaumodell für die Browser-Demo.',
    }],
    lmStudioTransform: async ({ model, markdown, actions, instruction }) => {
      const additions = [
        actions.includes('summary') ? '\n\n## KI-Zusammenfassung\n\n- Lokal erzeugte Vorschau der Notiz.' : '',
        actions.includes('study') ? '\n\n## Lernfragen\n\n1. Was ist die wichtigste Aussage dieser Notiz?\n   <details><summary>Antwort</summary>Die Kernaussage aus dem vorhandenen Inhalt.</details>' : '',
        actions.includes('instruction') && instruction ? `\n\n> Freier Auftrag: ${instruction}` : '',
      ].join('')
      return { markdown: `${markdown.trimEnd()}${additions}\n`, model, stats: { inputTokens: 128, outputTokens: 64, tokensPerSecond: 42 } }
    },
    aiListModels: async (connection) => [{
      provider: connection.provider,
      key: `${connection.provider}/fanotes-demo`,
      displayName: `${connection.provider} · FaNotes Demo`,
      publisher: 'Browser-Vorschau',
      quantization: connection.provider === 'ollama' || connection.provider === 'lmstudio' ? 'Q4_K_M' : null,
      params: null,
      loaded: true,
      maxContextLength: 32_768,
      description: 'Vorschaumodell für den gemeinsamen AI-Bereich.',
    }],
    aiTransform: async ({ connection, markdown, actions, instruction }) => actions.length === 1 && actions[0] === 'markImportant'
      ? { provider: connection.provider, model: connection.model, markdown: '{"marks":[]}', stats: { inputTokens: 32, outputTokens: 8, tokensPerSecond: 40 } }
      : ({
      provider: connection.provider,
      model: connection.model,
      markdown: `${markdown.trimEnd()}${actions.includes('summary') ? '\n\n## AI-Zusammenfassung\n\n- Erzeugte Vorschau der Notiz.' : ''}${actions.includes('instruction') && instruction ? `\n\n> Freier Auftrag: ${instruction}` : ''}\n`,
      stats: { inputTokens: 128, outputTokens: 64, tokensPerSecond: 42 },
    }),
    aiAsk: async ({ connection, text, imageDataUrl, question }) => ({
      provider: connection.provider,
      model: connection.model,
      answer: `${question ? `**${question}**\n\n` : ''}Vorschau-Antwort zu ${imageDataUrl ? 'der ausgewählten Handschrift' : `„${(text ?? '').slice(0, 60)}“`}: Die Kernaussage kurz erklärt.`,
    }),
    aiCapabilities: async () => ({ streaming: true, vision: true, local: true, reportsLoadState: true }),
    aiCancel: async (requestId) => { previewAiCancelled.add(requestId) },
    onAiStream: (callback) => { previewAiListeners.add(callback); return () => { previewAiListeners.delete(callback) } },
    aiChat: async ({ connection, messages, requestId }) => {
      const prompt = String(messages.find((message) => message.role === 'user')?.content ?? '')
      const reply = `<result>${previewAiAnswer(prompt)}</result>`
      for (let at = 0; at < reply.length; at += 24) {
        await new Promise((resolve) => window.setTimeout(resolve, 12))
        if (requestId && previewAiCancelled.has(requestId)) throw new Error('Abgebrochen')
        if (requestId) previewAiListeners.forEach((listener) => listener({ requestId, kind: 'text', text: reply.slice(0, at + 24) }))
      }
      return { text: reply, provider: connection.provider, model: connection.model, stats: { inputTokens: 100, outputTokens: 40 }, truncated: false }
    },
    grokBuild: async () => { throw new Error('Grok Build verbindest du in der Desktop-App.') },
    saveSettings: async (next: AppSettings) => { settings = next; return settings },
    resetAppData: async () => { settings = { ...DEFAULT_SETTINGS }; return { restarting: false } },
    getUpdateState: async () => ({ ...updateState, autoCheckUpdates: settings.autoCheckUpdates, autoDownloadUpdates: settings.autoDownloadUpdates, installUpdatesOnQuit: settings.installUpdatesOnQuit, updateChannel: settings.updateChannel }),
    checkForUpdates: async () => ({ ...updateState, checkedAt: new Date().toISOString() }),
    downloadUpdate: async () => ({ ...updateState }),
    installUpdate: async () => ({ ...updateState }),
    onUpdateState: () => () => undefined,
    revealInFolder: async () => undefined,
    openExternal: async (url) => { window.open(url, '_blank', 'noopener,noreferrer') },
    onBeforeClose: () => () => undefined,
    confirmClose: () => undefined,
    cancelClose: () => undefined,
    requestClose: () => window.close(),
    addons: createBrowserAddonsApi(),
    // In-memory vault as a flat file tree; state and the session survive reloads in localStorage so the sync flow can be exercised in dev mode.
    sync: {
      vaultId: async () => 'browser-preview',
      scan: async () => [...files.entries()].map(([path, content]) => ({ path, size: new TextEncoder().encode(content).byteLength, mtimeMs: 0 })),
      read: async (path) => {
        const content = files.get(path)
        if (content === undefined) throw new Error(`„${path}“ gibt es in der Vorschau nicht.`)
        return new TextEncoder().encode(content)
      },
      write: async (path, bytes, mtimeMs) => {
        files.set(path, new TextDecoder().decode(bytes))
        const folder = path.split('/').slice(0, -1).join('/')
        if (folder) folders.add(folder)
        return { path, size: bytes.byteLength, mtimeMs: mtimeMs || 0 }
      },
      remove: async (path) => { files.delete(path) },
      readState: async (vaultId) => window.localStorage.getItem(`fanotes-preview-sync-state:${vaultId}`),
      writeState: async (vaultId, json) => { if (json === null) window.localStorage.removeItem(`fanotes-preview-sync-state:${vaultId}`); else window.localStorage.setItem(`fanotes-preview-sync-state:${vaultId}`, json) },
      readSecrets: async () => window.localStorage.getItem('fanotes-preview-sync-secrets'),
      writeSecrets: async (json) => { if (json === null) window.localStorage.removeItem('fanotes-preview-sync-secrets'); else window.localStorage.setItem('fanotes-preview-sync-secrets', json) },
    },
  }
}
