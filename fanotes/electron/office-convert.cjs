'use strict'

// Office (.docx/.pptx) -> PDF bytes. Untrusted input: the package is validated
// (size, entry count, zip bomb) before any engine sees it, and every engine
// works on a private copy in a temp folder (never on the vault file).
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { readZip } = require('./office-zip.cjs')
const engines = require('./office-engines.cjs')

const MAX_OFFICE_BYTES = 96 * 1024 * 1024
const MAX_PDF_BYTES = 96 * 1024 * 1024
// Total of all XML parts (.xml/.rels), independent of any compression ratio.
const MAX_XML_TOTAL_BYTES = 64 * 1024 * 1024
const RENDER_TIMEOUT_MS = 90_000
const MAIN_PART = { word: 'word/document.xml', powerpoint: 'ppt/presentation.xml' }

/** Engines that turned out to be missing stay off for the rest of the session. */
const unavailable = new Set()

class OfficeConvertError extends Error {}

function looksLikePdf(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length > 64 && bytes.toString('latin1', 0, 5) === '%PDF-'
}

/** Throws OfficeConvertError for anything that is not a sane docx/pptx package; returns the opened zip. */
function validateOfficePackage(bytes, kind) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new OfficeConvertError('Die Datei ist leer.')
  if (bytes.length > MAX_OFFICE_BYTES) throw new OfficeConvertError('Die Datei ist zu groß (maximal 96 MB).')
  let zip
  try {
    zip = readZip(bytes)
  } catch (error) {
    throw new OfficeConvertError(error?.message || 'Die Datei ist kein gültiges Office-Dokument.')
  }
  if (!zip.has(MAIN_PART[kind])) {
    throw new OfficeConvertError(kind === 'word' ? 'Die Datei ist kein gültiges Word-Dokument (.docx).' : 'Die Datei ist keine gültige PowerPoint-Präsentation (.pptx).')
  }
  let xmlBytes = 0
  for (const name of zip.names()) if (/\.(?:xml|rels)$/iu.test(name)) xmlBytes += zip.size(name)
  if (xmlBytes > MAX_XML_TOTAL_BYTES) throw new OfficeConvertError('Das Dokument enthält zu viel XML.')
  return zip
}

/** Decodes an XML part (UTF-8, or UTF-16 with a BOM or an obvious NUL pattern) to a string. */
function decodeXmlBytes(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le')
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2)).swap16().toString('utf16le')
  if (bytes.length >= 4 && bytes[0] === 0x3c && bytes[1] === 0x00) return bytes.toString('utf16le')
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x3c) return Buffer.from(bytes).swap16().toString('utf16le')
  return bytes.toString('utf8').replace(/^﻿/u, '')
}

function decodeXmlEntities(text) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/giu, (_, hex, dec, name) => {
    if (name) return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()]
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}

/** Quote-aware attribute parser for one start tag; values are entity-decoded. Returns null when the tag is malformed. */
function parseTagAttributes(tag) {
  const attributes = new Map()
  const body = tag.replace(/^<[^\s/>]+/u, '').replace(/\/?>$/u, '')
  const pattern = /\s*([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/uy
  let index = 0
  while (index < body.length) {
    if (/^\s*$/u.test(body.slice(index))) break
    pattern.lastIndex = index
    const match = pattern.exec(body)
    if (!match) return null
    attributes.set(match[1].replace(/^.*:/u, '').toLowerCase(), decodeXmlEntities(match[2] ?? match[3] ?? ''))
    index = pattern.lastIndex
  }
  return attributes
}

// Field codes and markup that make Word/LibreOffice load or link outside resources while opening or updating a document.
const EXTERNAL_FIELD = /\b(?:INCLUDEPICTURE|INCLUDETEXT|LINK|DDEAUTO|DDE|IMPORT|AUTOTEXT|DATABASE|MACROBUTTON)\b/iu

function hasExternalContent(xml) {
  if (/<(?:\w+:)?updateFields\b(?![^>]*\bval\s*=\s*["'](?:0|false|off)["'])/iu.test(xml)) return true
  if (/<(?:\w+:)?imagedata\b[^>]*\bsrc\s*=/iu.test(xml)) return true
  if (/\b(?:\w+:)?link\s*=\s*["'][^"']/iu.test(xml.replace(/\bw:link\b/giu, ''))) return true
  const instructions = []
  for (const match of xml.matchAll(/<(?:\w+:)?instrText\b[^>]*>([^<]*)<\/(?:\w+:)?instrText>/giu)) instructions.push(match[1])
  for (const match of xml.matchAll(/<(?:\w+:)?fldSimple\b[^>]*?\binstr\s*=\s*(?:"([^"]*)"|'([^']*)')/giu)) instructions.push(match[1] ?? match[2])
  if (EXTERNAL_FIELD.test(decodeXmlEntities(instructions.join(' ')))) return true
  return false
}

/**
 * True when the package may make Word/PowerPoint/LibreOffice load something from outside it: a relationship that is
 * not literally Internal (UNC path, URL, file: oleObject, linked image, attached template, external workbook, ...),
 * linked pictures, INCLUDEPICTURE/INCLUDETEXT/DDE fields or automatic field updates. Plain hyperlinks are only
 * clicked, never loaded, and do not count. Anything unreadable or malformed counts as external, so such packages
 * only ever reach the built-in renderer, which reads no outside resource.
 */
function hasExternalRelationships(zip) {
  try {
    for (const name of zip.names()) {
      const isRels = /\.rels$/iu.test(name)
      if (!isRels && !/\.xml$/iu.test(name)) continue
      const bytes = zip.read(name)
      if (!bytes) continue
      const xml = decodeXmlBytes(bytes)
      if (!isRels) {
        if (/^(?:word|ppt)\//iu.test(name) && hasExternalContent(xml)) return true
        continue
      }
      if (/<(?:\w+:)?Relationship\b/iu.test(xml) === false && /Relationship/iu.test(xml)) return true
      for (const tag of xml.match(/<(?:\w+:)?Relationship\b(?:"[^"]*"|'[^']*'|[^>"'])*>/giu) ?? []) {
        const attributes = parseTagAttributes(tag)
        if (!attributes) return true
        const mode = (attributes.get('targetmode') ?? 'internal').trim().toLowerCase()
        const target = (attributes.get('target') ?? '').trim()
        const hyperlink = /\/hyperlink$/iu.test(attributes.get('type') ?? '')
        if (mode !== 'internal') {
          if (hyperlink && mode === 'external') continue
          return true
        }
        // An "Internal" relationship must not point at a network location either.
        if (!hyperlink && /^(?:[a-z][a-z0-9+.-]*:|\\\\|\/\/)/iu.test(target)) return true
      }
    }
    return false
  } catch {
    return true
  }
}

/** Renders the package to print HTML in a worker thread (never on the main thread); killed after the timeout. */
function renderInWorker(bytes, kind, title, timeoutMs = RENDER_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'office-html-worker.cjs'), {
      workerData: { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), kind, title },
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    })
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      void worker.terminate()
      fn(value)
    }
    const timer = setTimeout(() => finish(reject, new Error('Zeitüberschreitung')), timeoutMs)
    worker.once('message', (message) => (message?.ok ? finish(resolve, message.rendered) : finish(reject, new Error(message?.message || 'Umwandlung fehlgeschlagen'))))
    worker.once('error', (error) => finish(reject, error))
    worker.once('exit', (code) => finish(reject, new Error(`Worker beendet (${code})`)))
  })
}

async function convertOfficeToPdf({ bytes, kind, extension: rawExtension, title = 'Dokument', scratchDir, printHtmlToPdf, platform = process.platform, env = process.env, soffice, timeoutMs, renderTimeoutMs, onEngineFailure = () => {} }) {
  const extension = rawExtension ? String(rawExtension).toLocaleLowerCase('en-US') : kind === 'word' ? '.docx' : '.pptx'
  const format = engines.OFFICE_KINDS[extension]
  if (!format || format.kind !== kind) throw new OfficeConvertError('Dieses Dateiformat kann nicht umgewandelt werden.')
  // .docx/.pptx are inspected before any engine sees them; the other formats are only size-checked (the engines open them in a private copy).
  let zip = null
  if (format.builtin) zip = validateOfficePackage(bytes, kind)
  else if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new OfficeConvertError('Die Datei ist leer.')
  else if (bytes.length > MAX_OFFICE_BYTES) throw new OfficeConvertError('Die Datei ist zu groß (maximal 96 MB).')
  const plan = engines.planEngines({
    kind,
    extension,
    platform,
    env,
    soffice: soffice === undefined ? engines.findSoffice({ platform, env }) : soffice,
    // Office (COM) and LibreOffice must not open a package that references outside resources; the built-in renderer reads none.
    disabled: zip && hasExternalRelationships(zip) ? new Set([...unavailable, 'com', 'libreoffice']) : unavailable,
  })
  if (!plan.length) throw new OfficeConvertError('Für dieses Dateiformat wird LibreOffice oder Microsoft Office benötigt. Die Datei bleibt unverändert im Vault.')
  const workDir = await fsp.mkdtemp(path.join(scratchDir, 'office-'))
  try {
    const input = path.join(workDir, `input${extension}`)
    await fsp.writeFile(input, bytes, { mode: 0o600 })
    for (const engine of plan) {
      try {
        if (engine === 'com') {
          const output = path.join(workDir, 'com-output.pdf')
          const command = engines.buildComCommand(kind, input, output, { pidFile: path.join(workDir, 'office.pid') })
          const result = await engines.runProcess({ ...command, pidFile: command.env[engines.PID_VAR], timeoutMs: timeoutMs ?? engines.ENGINE_TIMEOUT_MS, platform })
          if (result.code === engines.NOT_INSTALLED) { unavailable.add('com'); continue }
          if (result.code !== 0) throw new Error(result.timedOut ? 'Zeitüberschreitung' : result.output || result.error?.message || `Exit ${result.code}`)
          const pdf = await fsp.readFile(output)
          if (!looksLikePdf(pdf) || pdf.length > MAX_PDF_BYTES) throw new Error('Office lieferte kein gültiges PDF.')
          return { pdf, engine: kind, fallback: false }
        }
        if (engine === 'libreoffice') {
          const sofficePath = soffice === undefined ? engines.findSoffice({ platform, env }) : soffice
          const outDir = path.join(workDir, 'lo-out')
          const profile = path.join(workDir, 'lo-profile')
          await fsp.mkdir(outDir, { recursive: true })
          await fsp.mkdir(profile, { recursive: true })
          const command = engines.buildSofficeCommand(sofficePath, input, outDir, profile)
          const result = await engines.runProcess({ ...command, cwd: workDir, timeoutMs: timeoutMs ?? engines.ENGINE_TIMEOUT_MS, platform })
          if (result.code !== 0) throw new Error(result.timedOut ? 'Zeitüberschreitung' : result.output || result.error?.message || `Exit ${result.code}`)
          const pdf = await fsp.readFile(path.join(outDir, 'input.pdf'))
          if (!looksLikePdf(pdf) || pdf.length > MAX_PDF_BYTES) throw new Error('LibreOffice lieferte kein gültiges PDF.')
          return { pdf, engine: 'libreoffice', fallback: false }
        }
        const rendered = await renderInWorker(bytes, kind, title, renderTimeoutMs)
        const pdf = await printHtmlToPdf(rendered.html, { kind, ...(rendered.pageSize ? { pageSize: rendered.pageSize } : {}), ...(rendered.slideSize ? { slideSize: rendered.slideSize } : {}) })
        if (!looksLikePdf(pdf) || pdf.length > MAX_PDF_BYTES) throw new Error('Die eingebaute Umwandlung lieferte kein gültiges PDF.')
        return { pdf, engine: 'builtin', fallback: true, warnings: rendered.warnings ?? [] }
      } catch (error) {
        onEngineFailure(engine, error)
        if (engine === 'builtin') throw new OfficeConvertError('Das Dokument konnte nicht umgewandelt werden.')
      }
    }
    if (!format.builtin) throw new OfficeConvertError('Das Dokument konnte nicht umgewandelt werden. Für dieses Dateiformat wird ein funktionierendes LibreOffice oder Microsoft Office benötigt.')
    throw new OfficeConvertError('Es steht keine Umwandlung zur Verfügung.')
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { convertOfficeToPdf, hasExternalRelationships, validateOfficePackage, OfficeConvertError, MAX_OFFICE_BYTES, MAX_XML_TOTAL_BYTES, renderInWorker, resetUnavailableEngines: () => unavailable.clear() }
