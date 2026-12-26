// Source scan behind check-i18n-catalog: finds every string that can reach the screen in German.
// It parses all renderer sources (src/**/*.ts(x)) and the Electron main-process sources (electron/*.cjs) with the
// TypeScript parser, so template literals, ternary fallbacks, JSX text and attribute expressions are all seen.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

export const SAMPLE = 'Alpha'

// Properties and attributes whose value is shown to the user.
const UI_PROPS = new Set([
  'title', 'label', 'description', 'detail', 'details', 'placeholder', 'message', 'hint', 'tooltip', 'caption', 'summary',
  'heading', 'subtitle', 'alt', 'text', 'name', 'group', 'error', 'warning', 'status', 'body', 'buttonLabel', 'confirmLabel',
  'cancelLabel', 'emptyLabel', 'ariaLabel', 'aria-label', 'aria-description', 'aria-placeholder', 'aria-valuetext', 'data-tooltip',
  'helper', 'help', 'note', 'reason', 'instruction', 'prompt', 'legend', 'unit', 'suffix', 'prefix', 'badge', 'tag', 'shortcutLabel',
])
// Calls whose string arguments are shown to the user.
const UI_CALLS = new Set([
  'toast', 'showToast', 'setStatus', 'setNotice', 'showNotice', 'notice', 'setError', 'setMessage', 'setFeedback', 'setHint',
  'localizeText', 'showErrorBox', 'showMessageBox', 'alert', 'confirm', 'prompt', 'confirmDialog', 'askConfirm', 'announce',
  'pushNotice', 'reportError', 'setBanner', 'setStatusMessage', 'setSyncMessage', 'setActionStatus',
])
// Strings inside these calls are not UI text (diagnostics for developers, module loading, translations already given).
const SKIP_CALLS = new Set(['uiText', 'require', 'import', 'assert', 'equal', 'strictEqual', 'deepEqual', 'ok', 'warn', 'debug', 'log', 'info', 'trace',
  'RegExp', 'test', 'match', 'matchAll', 'replace', 'replaceAll', 'split', 'startsWith', 'endsWith', 'includes', 'indexOf', 'localeCompare',
  'getElementById', 'querySelector', 'querySelectorAll', 'closest', 'matches', 'getAttribute', 'setAttribute', 'removeAttribute', 'hasAttribute',
  'addEventListener', 'removeEventListener', 'dispatchEvent', 'getItem', 'setItem', 'removeItem', 'invoke', 'handle', 'on', 'once', 'emit',
  'createElement', 'sendMessage', 'postMessage', 'send', 'resolve', 'join', 'basename', 'extname', 'dirname', 'normalize', 'relative'])

const isStringLike = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)

const calleeName = (call) => {
  const expression = call.expression
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  return ''
}

// A template placeholder holds a name, a number or (for an optional suffix) nothing. Each template is sampled several
// ways; the check accepts it when any of them translates completely.
const NUMERIC_EXPRESSION = /(?:count|length|size|total|number|index|confidence|percent|progress|bytes|seconds|minutes|days|\bn\b|\bmb\b|samples|examples|imported|updated|classes|Math\.|[-+*/]\s*\d|\d\s*[-+*/%])/iu
const VERSION_EXPRESSION = /version|latest|\.to\b/iu
const OPTIONAL_EXPRESSION = /(?:warning|note|suffix|tail|extra|hint|where|\?|&&|\|\|)/iu
const sampleKinds = {
  names: () => 'Alpha',
  numbers: () => '3',
  empty: () => '',
  numbersOnly: (expression) => (VERSION_EXPRESSION.test(expression) ? '2026.11.6' : NUMERIC_EXPRESSION.test(expression) ? '3' : ''),
  numbersAndNames: (expression) => (VERSION_EXPRESSION.test(expression) ? '2026.11.6' : NUMERIC_EXPRESSION.test(expression) ? '3' : 'Alpha'),
  smart: (expression) => (VERSION_EXPRESSION.test(expression) ? '2026.11.6' : OPTIONAL_EXPRESSION.test(expression) ? '' : NUMERIC_EXPRESSION.test(expression) ? '3' : 'Alpha'),
}

const textOfTemplate = (node, sample) => {
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  let result = node.head.text
  for (const span of node.templateSpans) result += sample(span.expression.getText()) + span.literal.text
  return result
}

/** Walks one source file and returns every string-like fragment together with how it is used. */
export const scanSource = (path, text) => {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : path.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind)
  const found = []
  const lineOf = (node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
  const clean = (value) => value.replace(/\s+/gu, ' ').trim()
  const add = (node, value, context) => {
    const trimmed = clean(value)
    if (trimmed.length < 2 || /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)+$/u.test(trimmed)) return
    const template = ts.isTemplateExpression(node)
    const variants = template ? [...new Set(Object.values(sampleKinds).map((sample) => clean(textOfTemplate(node, sample))))] : [trimmed]
    found.push({ path, line: lineOf(node), text: trimmed, template, variants, context })
  }
  const jsxIgnored = (node) => {
    for (let current = node.parent; current; current = current.parent) {
      if ((ts.isJsxElement(current) && hasIgnoreAttribute(current.openingElement)) || (ts.isJsxSelfClosingElement(current) && hasIgnoreAttribute(current))) return true
    }
    return false
  }

  // Collects string fragments reachable through conditionals and logical operators, but not through arbitrary calls.
  const collectValue = (node, context) => {
    if (!node) return
    if (isStringLike(node)) { add(node, ts.isStringLiteral(node) ? node.text : textOfTemplate(node, sampleKinds.smart), context); return }
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression?.(node)) { collectValue(node.expression, context); return }
    if (ts.isConditionalExpression(node)) {
      // `getUiLanguage() === 'en' ? english : german` already picks the text per language.
      if (/getUiLanguage\(\)|uiLanguage|activeLanguage|\.en\b|isEnglish|\benglish\b/u.test(node.condition.getText(file))) return
      collectValue(node.whenTrue, context)
      collectValue(node.whenFalse, context)
      return
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
        collectValue(node.right, context)
        if (operator !== ts.SyntaxKind.AmpersandAmpersandToken) collectValue(node.left, context)
        return
      }
      if (operator === ts.SyntaxKind.PlusToken) { collectValue(node.left, context); collectValue(node.right, context) }
      return
    }
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      if (name === 'uiText' || SKIP_CALLS.has(name)) return
      if (name === 'join' || name === 'filter' || name === 'map') return
      if (UI_CALLS.has(name)) node.arguments.forEach((argument) => collectValue(argument, context))
      return
    }
    // A [German, English] pair holds the translation already; only its first entry is the source text.
    if (ts.isArrayLiteralExpression(node) && node.elements.length === 2 && node.elements.every(isStringLike) && /^prop:(?:label|hint|description|title)$/u.test(context)) { collectValue(node.elements[0], context); return }
    if (ts.isArrayLiteralExpression(node)) node.elements.forEach((element) => collectValue(element, context))
  }

  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      if (name === 'log' && path.endsWith('sync/engine.ts') && node.expression.getText(file) === 'this.log') {
        node.arguments.forEach((argument) => collectValue(argument, 'synclog'))
        node.arguments.forEach((argument) => ts.forEachChild(argument, visit))
        return
      }
      if (SKIP_CALLS.has(name)) return
      if (UI_CALLS.has(name)) {
        node.arguments.forEach((argument) => collectValue(argument, `call:${name}`))
        node.arguments.forEach((argument) => ts.forEachChild(argument, visit))
        return
      }
    }
    if (ts.isJsxText(node)) {
      if (!jsxIgnored(node)) add(node, node.text, 'jsx-text')
      else add(node, node.text, 'jsx-text-ignored')
    } else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      collectValue(node.expression, jsxIgnored(node) ? 'jsx-expression-ignored' : 'jsx-expression')
    } else if (ts.isJsxAttribute(node) && node.initializer) {
      const attribute = node.name.getText(file)
      if (UI_PROPS.has(attribute) && !jsxIgnored(node)) {
        const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer
        collectValue(value, `attr:${attribute}`)
      }
    } else if (ts.isPropertyAssignment(node)) {
      const key = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : ''
      // The English half of a { de, en } table is never translated.
      if (key === 'en' && ts.isObjectLiteralExpression(node.parent) && node.parent.properties.some((property) => property.name?.getText(file) === 'de')) return
      if (UI_PROPS.has(key)) collectValue(node.initializer, `prop:${key}`)
    } else if (ts.isThrowStatement(node) && node.expression && ts.isNewExpression(node.expression)) {
      node.expression.arguments?.forEach((argument) => collectValue(argument, 'throw'))
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && /Error$/u.test(node.expression.text)) {
      node.arguments?.forEach((argument) => collectValue(argument, 'error'))
    } else if (ts.isReturnStatement(node) && node.expression && isStringLike(node.expression)) {
      collectValue(node.expression, 'return')
    } else if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name) && /(?:label|title|message|text|hint|error|warning|notice|status|description|caption|reason)$/iu.test(node.name.text)) {
      collectValue(node.initializer, `var:${node.name.text}`)
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && ['textContent', 'innerText', 'title', 'placeholder', 'message'].includes(node.left.name.text)) {
      collectValue(node.right, `assign:${node.left.name.text}`)
    }
    // Pushes into warning/message lists: result.warnings.push(`...`)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'push'
      && /(?:warnings?|messages?|errors?|notices?|hints?|issues?|problems?)$/iu.test(node.expression.expression.getText(file))) {
      node.arguments.forEach((argument) => collectValue(argument, 'push'))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

// Only an unconditional attribute counts (`data-i18n-ignore` or `data-i18n-ignore={true}`); a computed value may be off.
const hasIgnoreAttribute = (opening) => opening.attributes.properties.some((property) => ts.isJsxAttribute(property) && property.name.getText() === 'data-i18n-ignore'
  && (!property.initializer || (ts.isJsxExpression(property.initializer) && property.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword)))

/** Lists the files the scan covers: all renderer sources and the main-process sources. */
export const listSourceFiles = (appRoot, skipFile = () => false) => {
  const out = []
  const walk = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const full = join(directory, name)
      if (statSync(full).isDirectory()) { walk(full); continue }
      const rel = relative(appRoot, full).split('\\').join('/')
      if (!/\.(?:tsx?|cjs)$/u.test(name) || /\.bundle\./u.test(name) || /\.d\.ts$/u.test(name) || /\.(?:test|spec)\.[a-z]+$/u.test(name)) continue
      if (skipFile(rel)) continue
      out.push(rel)
    }
  }
  walk(join(appRoot, 'src'))
  for (const name of readdirSync(join(appRoot, 'electron')).sort()) {
    if (name.endsWith('.cjs') && !/\.test\.cjs$/u.test(name) && !/\.bundle\./u.test(name) && !skipFile(`electron/${name}`)) out.push(`electron/${name}`)
  }
  return out
}

export const scanAll = (appRoot, skipFile) => {
  const results = []
  for (const rel of listSourceFiles(appRoot, skipFile)) results.push(...scanSource(rel, readFileSync(join(appRoot, rel), 'utf8')))
  return results
}
