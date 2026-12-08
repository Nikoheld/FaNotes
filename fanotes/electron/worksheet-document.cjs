'use strict'

// Validation of worksheet documents (the `.fanotes/worksheets/<id>.json` records behind pictures, PDFs and OneNote
// pages placed on a note), of worksheet file signatures and of PNG data URLs. Moved out of main.cjs unchanged;
// the format table and the internal folder names are passed in.

const path = require('node:path')

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertWorksheetId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(value)) {
    throw new Error('Ungültige Arbeitsblatt-ID.')
  }
  return value
}


function createWorksheetValidation({ formats, internalDirectory, legacyInternalDirectory }) {
  function validateWorksheetBytes(buffer, extension) {
    const startsWith = (signature) => buffer.length >= signature.length && buffer.subarray(0, signature.length).equals(signature)
    const ascii = (start, end) => buffer.subarray(start, end).toString('ascii')
    const valid = extension === '.pdf'
      ? ascii(0, 5) === '%PDF-'
      : extension === '.png'
        ? startsWith(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        : extension === '.jpg' || extension === '.jpeg'
          ? startsWith(Buffer.from([0xff, 0xd8, 0xff]))
          : extension === '.webp'
            ? ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
            : extension === '.gif'
              ? ['GIF87a', 'GIF89a'].includes(ascii(0, 6))
              : false
    if (!valid) throw new Error('Die ausgewählte Datei stimmt nicht mit ihrem Bild- oder PDF-Format überein.')
  }

  // Lowest top edge of a floating picture, in paper widths (a very long note stays reachable).
  const SHEET_IMAGE_MAX_Y = 2000
  function validateWorksheetDocument(candidate, expectedId) {
    if (!isPlainObject(candidate)) throw new Error('Die Arbeitsblattdaten sind ungültig.')
    const id = assertWorksheetId(expectedId ?? candidate.id)
    if (candidate.id !== id || candidate.schemaVersion !== 1) throw new Error('Die Arbeitsblattdatei hat ein ungültiges Format.')
    if (typeof candidate.title !== 'string' || !candidate.title.trim() || candidate.title.length > 180 || /[\0-\x1f\x7f]/.test(candidate.title)) {
      throw new Error('Der Arbeitsblatttitel ist ungültig.')
    }
    const extension = typeof candidate.sourceRelativePath === 'string'
      ? path.posix.extname(candidate.sourceRelativePath).toLocaleLowerCase('en-US')
      : ''
    const format = formats.get(extension)
    const expectedSource = `${internalDirectory}/worksheets/${id}${extension}`
    const expectedData = `${internalDirectory}/worksheets/${id}.json`
    const legacyExpectedSource = `${legacyInternalDirectory}/worksheets/${id}${extension}`
    const legacyExpectedData = `${legacyInternalDirectory}/worksheets/${id}.json`
    const usesCurrentPaths = candidate.sourceRelativePath === expectedSource && candidate.dataRelativePath === expectedData
    const usesLegacyPaths = candidate.sourceRelativePath === legacyExpectedSource && candidate.dataRelativePath === legacyExpectedData
    if (
      !format ||
      candidate.kind !== format.kind ||
      candidate.mimeType !== format.mimeType ||
      (!usesCurrentPaths && !usesLegacyPaths)
    ) {
      throw new Error('Die Arbeitsblattquelle ist ungültig.')
    }
    const created = Date.parse(candidate.createdAt)
    const updated = Date.parse(candidate.updatedAt)
    if (!Number.isFinite(created) || !Number.isFinite(updated)) throw new Error('Die Arbeitsblatt-Zeitangaben sind ungültig.')
    const pageWidth = candidate.kind === 'html' ? Number(candidate.pageWidth) : undefined
    const pageHeight = candidate.kind === 'html' ? Number(candidate.pageHeight) : undefined
    if (candidate.kind === 'html' && (
      !Number.isFinite(pageWidth) || pageWidth < 320 || pageWidth > 3000 ||
      !Number.isFinite(pageHeight) || pageHeight < 320 || pageHeight > 30_000
    )) throw new Error('Die Größe der importierten OneNote-Seite ist ungültig.')
    if (!Array.isArray(candidate.textBoxes) || candidate.textBoxes.length > 2000) throw new Error('Das Arbeitsblatt enthält zu viele Textfelder.')
    const textBoxes = candidate.textBoxes.map((box) => {
      if (!isPlainObject(box) || typeof box.id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(box.id)) {
        throw new Error('Ein Arbeitsblatt-Textfeld ist ungültig.')
      }
      if (!Number.isInteger(box.page) || box.page < 1 || box.page > 2000) throw new Error('Eine Textfeldseite ist ungültig.')
      for (const value of [box.x, box.y, box.width, box.fontSize]) {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Eine Textfeldposition ist ungültig.')
      }
      if (box.x < 0 || box.x > 1 || box.y < 0 || box.y > 1 || box.width < 0.05 || box.width > 1 || box.fontSize < 8 || box.fontSize > 96) {
        throw new Error('Eine Textfeldposition liegt außerhalb des Arbeitsblatts.')
      }
      if (typeof box.text !== 'string' || box.text.length > 20_000 || box.text.includes('\0')) throw new Error('Ein Arbeitsblatt-Text ist ungültig.')
      return { id: box.id, page: box.page, x: box.x, y: box.y, width: box.width, text: box.text, fontSize: box.fontSize }
    })
    const rawHighlights = Array.isArray(candidate.highlights) ? candidate.highlights : []
    if (rawHighlights.length > 4000) throw new Error('Das Arbeitsblatt enthält zu viele Markierungen.')
    const highlights = rawHighlights.map((mark) => {
      if (!isPlainObject(mark) || typeof mark.id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(mark.id)) {
        throw new Error('Eine PDF-Markierung ist ungültig.')
      }
      if (!Number.isInteger(mark.page) || mark.page < 1 || mark.page > 2000) throw new Error('Eine Markierungsseite ist ungültig.')
      for (const value of [mark.x, mark.y, mark.width, mark.height]) {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Eine Markierungsposition ist ungültig.')
      }
      if (mark.x < 0 || mark.x > 1 || mark.y < 0 || mark.y > 1 || mark.width < 0.004 || mark.width > 1 || mark.height < 0.004 || mark.height > 1) {
        throw new Error('Eine Markierung liegt außerhalb des Arbeitsblatts.')
      }
      const color = typeof mark.color === 'string' && /^#[0-9a-f]{6}$/iu.test(mark.color) ? mark.color.toLowerCase() : '#ffe566'
      return { id: mark.id, page: mark.page, x: mark.x, y: mark.y, width: mark.width, height: mark.height, color }
    })
    // Additive layout of a floating picture; a worksheet without it stays a full-width block (older builds, Android).
    const rawPlacement = candidate.kind === 'image' && isPlainObject(candidate.placement) ? candidate.placement : null
    const placement = rawPlacement && [rawPlacement.x, rawPlacement.y, rawPlacement.width].every((value) => typeof value === 'number' && Number.isFinite(value))
      ? {
          width: Math.min(1, Math.max(0.08, rawPlacement.width)),
          x: Math.min(1 - Math.min(1, Math.max(0.08, rawPlacement.width)), Math.max(0, rawPlacement.x)),
          y: Math.min(SHEET_IMAGE_MAX_Y, Math.max(0, rawPlacement.y)),
          // A picture on a PDF note belongs to a page (and maybe the blank page beside it); x, y, width count in
          // that page's width then (src/lib/pdfSheetImage.ts). Readers that do not know `page` ignore it.
          ...(Number.isSafeInteger(rawPlacement.page) && rawPlacement.page >= 1 && rawPlacement.page <= 100_000 ? { page: rawPlacement.page } : {}),
          ...(Number.isSafeInteger(rawPlacement.page) && rawPlacement.side === true ? { side: true } : {}),
        }
      : null
    const aspect = placement && typeof candidate.aspect === 'number' && Number.isFinite(candidate.aspect)
      ? Math.min(50, Math.max(0.02, candidate.aspect))
      : null
    return {
      schemaVersion: 1,
      id,
      title: candidate.title.trim(),
      kind: format.kind,
      mimeType: format.mimeType,
      sourceRelativePath: expectedSource,
      dataRelativePath: expectedData,
      createdAt: new Date(created).toISOString(),
      updatedAt: new Date(updated).toISOString(),
      ...(candidate.kind === 'html' ? { pageWidth: Math.round(pageWidth), pageHeight: Math.round(pageHeight) } : {}),
      ...(candidate.kind === 'html' && /^[a-f0-9]{64}$/u.test(candidate.htmlSha256 ?? '') ? { htmlSha256: candidate.htmlSha256 } : {}),
      textBoxes,
      highlights,
      ...(placement ? { placement } : {}),
      ...(aspect !== null ? { aspect } : {}),
    }
  }


  return { validateWorksheetBytes, validateWorksheetDocument }
}

function decodePngDataUrl(imageData, maxBytes) {
  if (typeof imageData !== 'string') throw new Error('Die Zeichnung enthält kein PNG.')
  const match = /^data:image\/png;base64,([a-zA-Z0-9+/]*={0,2})$/.exec(imageData)
  if (!match || match[1].length % 4 !== 0) throw new Error('Die Zeichnung ist keine gültige PNG-Data-URL.')
  const buffer = Buffer.from(match[1], 'base64')
  if (!buffer.length || buffer.length > maxBytes) throw new Error('Die Zeichnung ist leer oder zu groß.')
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buffer.length < pngSignature.length || !buffer.subarray(0, pngSignature.length).equals(pngSignature)) {
    throw new Error('Die Bilddaten sind keine gültige PNG-Datei.')
  }
  return buffer
}


module.exports = { assertWorksheetId, createWorksheetValidation, decodePngDataUrl }
