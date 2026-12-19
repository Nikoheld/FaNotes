// Helpers for the PDF text-mark checks in the real app: find the screen box of characters in a page's text
// layer, drag over them with the real mouse, and read what is painted as a mark.
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Screen box of characters [from, to) of leaf span number `spanIndex` of page `pageNo`. */
export const charBox = (page, pageNo, spanIndex, from, to) => page.evaluate(([n, index, a, b]) => {
  const host = document.querySelector(`[data-pdf-page="${n}"] .pdf-note-text-layer`)
  const leaves = [...host.querySelectorAll('span')].filter((s) => !s.classList.contains('pdf-anchored-mark-part') && !s.querySelector('span:not(.pdf-anchored-mark-part)'))
  const span = leaves[index]
  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT)
  let offset = 0
  const place = (target) => {
    walker.currentNode = span
    offset = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (target <= offset + node.length) return [node, target - offset]
      offset += node.length
    }
    return null
  }
  const range = document.createRange()
  const [sn, so] = place(a)
  const [en, eo] = place(b)
  range.setStart(sn, so)
  range.setEnd(en, eo)
  const rect = range.getBoundingClientRect()
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, y: (rect.top + rect.bottom) / 2, text: span.textContent }
}, [pageNo, spanIndex, from, to])

/** Index of the first leaf span of the page whose text contains `needle`, and where. */
export const findSpan = (page, pageNo, needle, skip = 0) => page.evaluate(([n, text, skipCount]) => {
  const host = document.querySelector(`[data-pdf-page="${n}"] .pdf-note-text-layer`)
  const leaves = [...host.querySelectorAll('span')].filter((s) => !s.classList.contains('pdf-anchored-mark-part') && !s.querySelector('span:not(.pdf-anchored-mark-part)'))
  let seen = 0
  for (let index = 0; index < leaves.length; index += 1) {
    let at = leaves[index].textContent.indexOf(text)
    while (at >= 0) {
      if (seen === skipCount) return { index, at, count: leaves.length }
      seen += 1
      at = leaves[index].textContent.indexOf(text, at + 1)
    }
  }
  return null
}, [pageNo, needle, skip])

/**
 * Real mouse drag from the start edge of the first character box to the end edge of the last one.
 * `direction`: the way the text runs on screen: 'x' (left to right), 'y' (top to bottom, a page turned 90 degrees) or '-y'.
 */
export const dragBetween = async (page, from, to, direction = 'x') => {
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const cx = (box) => (box.left + box.right) / 2
  const cy = (box) => (box.top + box.bottom) / 2
  const edge = {
    x: [[from.left + 0.5, from.y], [to.right - 0.5, to.y]],
    y: [[cx(from), from.top + 0.5], [cx(to), to.bottom - 0.5]],
    '-y': [[cx(from), from.bottom - 0.5], [cx(to), to.top + 0.5]],
  }[direction]
  const [[startX, startY], [endX, endY]] = edge
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move((startX + endX) / 2, (startY + endY) / 2, { steps: 4 })
  await page.mouse.move(endX, endY, { steps: 6 })
  await page.mouse.up()
  await sleep(150)
}

export const selectedText = (page) => page.evaluate(() => window.getSelection()?.toString() ?? '')

/** The characters painted as a mark on a page, one string per painted piece, in text-layer order. */
export const markedPieces = (page, pageNo) => page.evaluate((n) => {
  const host = document.querySelector(`[data-pdf-page="${n}"] .pdf-note-text-layer`)
  if (!host) return []
  const out = []
  for (const part of host.querySelectorAll('.pdf-anchored-mark-part')) out.push(part.textContent)
  for (const span of host.querySelectorAll('.pdf-anchored-mark:not(.pdf-anchored-mark-partial)')) out.push(span.textContent)
  return out
}, pageNo)

/** Like `markedPieces`, with the colour each piece is painted in ('' for the default yellow). */
export const markedDetail = (page, pageNo) => page.evaluate((n) => {
  const host = document.querySelector(`[data-pdf-page="${n}"] .pdf-note-text-layer`)
  if (!host) return []
  const out = []
  const read = (node) => out.push({ text: node.textContent, color: node.style.getPropertyValue('--pdf-mark').trim(), id: node.dataset.pdfMark ?? '' })
  for (const part of host.querySelectorAll('.pdf-anchored-mark-part')) read(part)
  for (const span of host.querySelectorAll('.pdf-anchored-mark:not(.pdf-anchored-mark-partial)')) read(span)
  return out
}, pageNo)

/** Stored marks of a note file (the JSON block the app writes). */
export const storedMarks = (fs, file) => {
  const text = fs.readFileSync(file, 'utf8')
  const at = text.indexOf('<!-- fanotes-pdf-marks-v1')
  if (at < 0) return []
  const start = text.indexOf('{', at)
  const end = text.indexOf('\n-->', start)
  return JSON.parse(text.slice(start, end)).marks
}
