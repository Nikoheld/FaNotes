// A tiny DOM for running the classic browser scripts under fanotes-site/public in node:test without jsdom.
// It covers only what share.js, profile.js and fanotes-i18n.js touch; it is not a general DOM.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')

export class FakeText {
  constructor(data) { this.nodeType = 3; this.data = String(data); this.parentNode = null }
  get textContent() { return this.data }
  set textContent(value) { this.data = String(value) }
  get parentElement() { return this.parentNode }
}

export class FakeElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.childNodes = []
    this.parentNode = null
    this.className = ''
    this.attributes = {}
    this.listeners = {}
    this.dataset = {}
    this.clicks = 0
    const store = {}
    this.style = {
      setProperty: (name, value) => { store[name] = String(value) },
      removeProperty: (name) => { delete store[name] },
      getPropertyValue: (name) => store[name] ?? '',
    }
    this.styleValues = store
  }
  get firstChild() { return this.childNodes[0] ?? null }
  get children() { return this.childNodes.filter((node) => node.nodeType === 1) }
  get parentElement() { return this.parentNode }
  get textContent() { return this.childNodes.map((node) => node.textContent).join('') }
  set textContent(value) {
    this.childNodes.forEach((node) => { node.parentNode = null })
    this.childNodes = []
    if (String(value) !== '') this.appendChild(new FakeText(value))
  }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this
    this.childNodes.push(node)
    return node
  }
  removeChild(node) {
    const index = this.childNodes.indexOf(node)
    if (index >= 0) this.childNodes.splice(index, 1)
    node.parentNode = null
    return node
  }
  replaceChild(next, old) {
    const index = this.childNodes.indexOf(old)
    if (next.parentNode) next.parentNode.removeChild(next)
    next.parentNode = this
    this.childNodes.splice(index, 1, next)
    old.parentNode = null
    return old
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value)
    if (name === 'class') this.className = String(value)
  }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null }
  removeAttribute(name) { delete this.attributes[name] }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) }
  removeEventListener(type, listener) { this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry !== listener) }
  click() {
    this.clicks += 1
    for (const listener of this.listeners.click || []) listener({ target: this })
  }
  closest() { return null }
  all() {
    const out = []
    const visit = (node) => { for (const child of node.childNodes) { if (child.nodeType === 1) { out.push(child); visit(child) } } }
    visit(this)
    return out
  }
  byClass(name) { return this.all().filter((node) => node.className.split(/\s+/u).includes(name)) }
  byTag(name) { return this.all().filter((node) => node.tagName === name.toUpperCase()) }
}

/** Runs the given public/ scripts in one shared global (like classic <script> tags). */
export function createPage({ search = '', pathname = '/', hostname = 'fanotes.fasrv.ch', fetch, languages = ['de-CH'], extra = {} } = {}) {
  const timers = new Map()
  let nextTimer = 1
  const document = {
    hidden: false,
    title: '',
    readyState: 'complete',
    listeners: {},
    documentElement: null,
    createElement: (tag) => new FakeElement(tag, document),
    createElementNS: (_ns, tag) => new FakeElement(tag, document),
    createTextNode: (text) => new FakeText(text),
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) },
    removeEventListener(type, listener) { this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry !== listener) },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: (id) => elements[id] ?? null,
    createTreeWalker: () => ({ nextNode: () => null }),
  }
  const elements = {}
  document.body = new FakeElement('body', document)
  document.documentElement = new FakeElement('html', document)
  document.documentElement.classList = {
    classes: new Set(),
    add(name) { this.classes.add(name) },
    remove(name) { this.classes.delete(name) },
  }
  const root = new FakeElement('div', document)
  elements['share-view'] = root
  const profileRoot = new FakeElement('main', document)
  elements['profile-view'] = profileRoot
  document.body.appendChild(root)
  const windowListeners = {}
  const sandbox = {
    document,
    location: { protocol: 'https:', hostname, search, pathname, href: '' },
    navigator: { languages, language: languages[0], platform: 'Linux x86_64', userAgent: 'test' },
    scrollY: 0,
    scrolls: [],
    devicePixelRatio: 1,
    scrollTo(x, y) { this.scrolls.push([x, y]) },
    setTimeout(fn, delay) { const id = nextTimer++; timers.set(id, { fn, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    addEventListener(type, listener) { (windowListeners[type] ||= []).push(listener) },
    removeEventListener(type, listener) { windowListeners[type] = (windowListeners[type] || []).filter((entry) => entry !== listener) },
    requestAnimationFrame: () => 0,
    fetch,
    URLSearchParams,
    Node: { TEXT_NODE: 3 },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    Element: FakeElement,
    MutationObserver: class { observe() {} },
    console,
    ...extra,
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  const context = vm.createContext(sandbox)
  return {
    window: sandbox,
    document,
    root,
    profileRoot,
    timers,
    windowListeners,
    run(relativePath, timeout = 3000) { vm.runInContext(readFileSync(join(publicDir, relativePath), 'utf8'), context, { filename: relativePath, timeout }) },
    /** Lets promise chains settle (fetch stubs resolve on microtasks). */
    async settle(rounds = 6) { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve)) },
    runTimer(id) { const timer = timers.get(id); timers.delete(id); timer?.fn() },
    pendingTimers() { return [...timers.entries()].map(([id, timer]) => ({ id, delay: timer.delay })) },
  }
}

export const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
