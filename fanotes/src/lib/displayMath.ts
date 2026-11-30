/** Multi-line display math ($$ ... $$ and \[ ... \]) is invisible to the per-line ignore patterns,
 * so autocorrect would "fix" \text{} words inside it. This answers whether a position sits inside
 * such a block, from the lines above it. */
const FENCE = /^\s{0,3}(`{3,}|~{3,})/u

/** True when `offset` of `lines[index]` lies inside an open $$ or \[ block. */
export const insideDisplayMath = (lines: readonly string[], index: number, offset: number): boolean => {
  let open: '$$' | '\\]' | null = null
  let fence: string | null = null
  for (let at = 0; at <= index; at += 1) {
    const line = lines[at] ?? ''
    const limit = at === index ? offset : line.length
    if (!open) {
      const match = FENCE.exec(line)
      if (fence) {
        if (match && match[1][0] === fence[0] && match[1].length >= fence.length) fence = null
        continue
      }
      if (match) { fence = match[1]; continue }
    }
    for (let pos = 0; pos < limit; pos += 1) {
      const char = line[pos]
      if (char === '\\') {
        if (!open && line[pos + 1] === '[' && pos + 2 <= limit) open = '\\]'
        else if (open === '\\]' && line[pos + 1] === ']') open = null
        pos += 1
      } else if (char === '$' && line[pos + 1] === '$') {
        open = open === '$$' ? null : open ? open : '$$'
        pos += 1
      }
    }
    if (at === index && open) return true
  }
  return false
}
