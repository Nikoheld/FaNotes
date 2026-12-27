// FN-47: names and texts of the user are never translated ("Abbrechen" as a note name must not turn into "Cancel").
// The translator works on what is on screen, so every element that shows a name has to say so: `data-i18n-ignore`,
// `translate="no"`, a class listed in USER_CONTENT_SELECTOR (src/i18n.ts), or for one attribute
// `data-i18n-ignore-attrs`. This check reads all .tsx files and fails on an expression that shows user data without a mark.
// The names below are how the app calls such data; `ALLOWED` holds the places where the same word is the app's own text.
//   node scripts/check-i18n-user-names.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = path.join(root, 'src')
const ATTRIBUTES = new Set(['aria-label', 'alt', 'placeholder', 'title', 'data-tooltip'])
// `note.title`, `item.event.location`, `folder.name` ...: things the user names.
const OWNERS = /^(?:note|tab|menuTab|activeTab|splitTab|folder|task|event|calendar|lesson|exam|course|subject|hit|link|heading|doc|document|initialDocument|person|share|turn|mark|notebook|chapter|scene|node|snapshot|story|book|image|compare|deck|device|currentChapter|currentScene|card|grade|info|preview|shareJoin|target|alternative|token|entry\.grade|backup|attachment|vault|bootstrap)$/u
const FIELDS = /^(?:name|title|path|relativePath|folder|subject|location|room|excerpt|label|summary|fileName|notebookName|vaultName|vaultPath|front|back|question|answer|quote|char|teachers|notePath|bookPath|synopsis)$/u
const PLAIN = /^(?:tag|folder|folderName|folderPath|noteTitle|noteName|fileName|vaultPath|vaultName|destination|query|word|excerpt|question)$/u

/** `file: expression` of texts that belong to the app although they are called like user data. */
const ALLOWED = new Map(Object.entries({
  'components/ConversionTokenStrip.tsx: alternative.name': 'name of a character, from the recognition model',
  'components/FirstRunOnboarding.tsx: subject.name': 'suggested subjects of the first start',
  'components/WhatsNewCard.tsx: card.title': 'release card',
  'components/WorkRequestsPanel.tsx: info.label': 'state of a request',
  'components/addons/AddonStoreModal.tsx: info.title': 'title of a permission',
  // Sentences with a template that keeps the name (src/lib/uiTemplates.ts, tested in check-i18n-user-content).
  'components/LivePeople.tsx: person.name': 'template',
  'components/PersonalDictionarySection.tsx: word': 'template',
  'components/WorksheetLayer.tsx: document.title': 'template',
  // `.search-result-title > strong` and `.search-results > button > small / p` in USER_CONTENT_SELECTOR.
  'components/SearchPanel.tsx: hit.title': 'selector',
  'components/SearchPanel.tsx: hit.relativePath': 'selector',
  'components/SearchPanel.tsx: hit.excerpt': 'selector',
}))

const files = []
const walk = (directory) => {
  for (const name of fs.readdirSync(directory)) {
    const full = path.join(directory, name)
    if (fs.statSync(full).isDirectory()) walk(full)
    else if (/\.tsx$/u.test(name) && !/\.test\./u.test(name)) files.push(full)
  }
}
walk(src)

const i18n = fs.readFileSync(path.join(src, 'i18n.ts'), 'utf8')
const selectorList = /USER_CONTENT_SELECTOR = \[([\s\S]*?)\]\.join/u.exec(i18n)?.[1]
const attributeList = /USER_ATTRIBUTE_SELECTORS[^=]*= \{([\s\S]*?)\n\}/u.exec(i18n)?.[1]
if (!selectorList || !attributeList) throw new Error('src/i18n.ts: the list of user content was not found')
const markedClasses = new Set([...selectorList.matchAll(/'[^']*?\.([\w-]+)'/gu)].map((match) => match[1]))
const attributeClasses = new Map([...attributeList.matchAll(/(\w+|'[\w-]+'): '([^']*)'/gu)].map(([, name, list]) => [name.replaceAll("'", ''), [...list.matchAll(/\.([\w-]+)/gu)].map((match) => match[1])]))

/** The first piece of user data in what the expression shows, or null. Nested JSX is looked at on its own. */
function userData(expression) {
  let found = null
  const visit = (node) => {
    if (found) return
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return
    // Of `a ? b : c` and `a && b` only the results are shown.
    if (ts.isConditionalExpression(node)) { visit(node.whenTrue); visit(node.whenFalse); return }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) { visit(node.right); return }
      if (![ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.PlusToken].includes(operator)) return
    }
    if (ts.isElementAccessExpression(node)) { visit(node.expression); return }
    // The name of a note or folder as the tree shows it. Inside a sentence its template keeps the name.
    if (ts.isCallExpression(node) && node.expression.getText() === 'displayName') { if (!ts.isTemplateSpan(node.parent)) found = node.getText(); return }
    if (ts.isPropertyAccessExpression(node)) {
      const owner = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText().replace(/[!?]$/u, '')
      if (FIELDS.test(node.name.text) && OWNERS.test(owner)) found = node.getText()
      return
    }
    if (ts.isIdentifier(node)) { if (PLAIN.test(node.text) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) found = node.text; return }
    ts.forEachChild(node, visit)
  }
  visit(expression)
  return found
}

const openingOf = (node) => ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
const attributeOf = (opening, name) => opening.attributes.properties.find((entry) => ts.isJsxAttribute(entry) && entry.name.getText() === name)
const hasClass = (opening, classes) => {
  const text = attributeOf(opening, 'className')?.initializer?.getText() ?? ''
  return [...classes].some((name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`, 'u').test(text))
}
function marked(node, attribute, ownElement) {
  if (attribute) {
    if (attributeOf(ownElement, 'data-i18n-ignore-attrs')?.initializer?.getText().includes(attribute)) return true
    if (hasClass(ownElement, attributeClasses.get(attribute) ?? [])) return true
  }
  for (let current = node; current; current = current.parent) {
    const opening = openingOf(current)
    if (!opening) continue
    if (attributeOf(opening, 'data-i18n-ignore') || attributeOf(opening, 'translate')) return true
    if (hasClass(opening, markedClasses)) return true
  }
  return false
}
/** A component gets its text as a prop: whether it is marked is decided where the component renders it. */
const isComponent = (opening) => /^[A-Z]/u.test(opening.tagName.getText())

const problems = []
const used = new Set()
let checked = 0
for (const file of files) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const name = path.relative(src, file).split(path.sep).join('/')
  const visit = (node) => {
    if (ts.isJsxExpression(node) && node.expression) {
      const holder = node.parent
      const attribute = ts.isJsxAttribute(holder) ? holder.name.getText() : null
      const element = attribute ? holder.parent.parent : holder
      if ((!attribute || (ATTRIBUTES.has(attribute) && !isComponent(element)))) {
        const data = userData(node.expression)
        if (data) {
          checked += 1
          const key = `${name}: ${data}`
          if (!marked(element, attribute, element)) {
            // A sentence with the name in quotation marks is translated by its template, which keeps the name.
            const quoted = /„\$\{/u.test(node.expression.getText())
            if (ALLOWED.has(key)) used.add(key)
            else if (!quoted) problems.push(`${name}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${attribute ?? 'text'} {${node.expression.getText().replace(/\s+/gu, ' ').slice(0, 120)}}  (${data})`)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
// The window title holds the name of the note in view (src/lib/windowTitle.ts), and the translator watches the whole document.
if (!/<title [^>]*data-i18n-ignore/u.test(fs.readFileSync(path.join(root, 'index.html'), 'utf8'))) problems.push('index.html <title> needs data-i18n-ignore: it names the note in view')

for (const key of ALLOWED.keys()) if (!used.has(key)) problems.push(`ALLOWED entry is not needed any more: ${key}`)

if (problems.length) {
  console.error(`${problems.length} places show a name of the user without a mark, so the translator changes it:\n${problems.join('\n')}`)
  process.exit(1)
}
console.log(`i18n user names: ok (${checked} places in ${files.length} files)`)
