/** Line diff and resolution for a Markdown sync conflict. */

export type DiffRow = {
  kind: 'same' | 'added' | 'removed'
  text: string
}

const linesOf = (value: string) => value.replace(/\r\n/gu, '\n').split('\n')

const lcsTable = (left: string[], right: string[]) => {
  const rows = left.length + 1
  const columns = right.length + 1
  const table = Array.from({ length: rows }, () => new Uint16Array(columns))
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      table[row][column] = left[row - 1] === right[column - 1]
        ? table[row - 1][column - 1] + 1
        : Math.max(table[row - 1][column], table[row][column - 1])
    }
  }
  return table
}

/** Largest changed middle (rows x columns) the quadratic LCS table may cover; Uint16 cells, so about 8 MB. */
const MAX_LCS_CELLS = 4_000_000

const diffMiddle = (left: string[], right: string[]): DiffRow[] => {
  if (left.length * right.length > MAX_LCS_CELLS) {
    return [
      ...left.map((text) => ({ kind: 'removed' as const, text })),
      ...right.map((text) => ({ kind: 'added' as const, text })),
    ]
  }
  const table = lcsTable(left, right)
  const rows: DiffRow[] = []
  let row = left.length
  let column = right.length
  while (row > 0 && column > 0) {
    if (left[row - 1] === right[column - 1]) {
      rows.push({ kind: 'same', text: left[row - 1] })
      row -= 1
      column -= 1
    } else if (table[row - 1][column] >= table[row][column - 1]) {
      rows.push({ kind: 'removed', text: left[row - 1] })
      row -= 1
    } else {
      rows.push({ kind: 'added', text: right[column - 1] })
      column -= 1
    }
  }
  while (row > 0) {
    rows.push({ kind: 'removed', text: left[row - 1] })
    row -= 1
  }
  while (column > 0) {
    rows.push({ kind: 'added', text: right[column - 1] })
    column -= 1
  }
  return rows.reverse()
}


/** Unified line diff. Common leading and trailing lines are matched first; only a very large changed middle falls back to one replacement block. */
export const diffLines = (before: string, after: string): DiffRow[] => {
  const left = linesOf(before)
  const right = linesOf(after)
  let head = 0
  while (head < left.length && head < right.length && left[head] === right[head]) head += 1
  let tail = 0
  while (
    tail < left.length - head
    && tail < right.length - head
    && left[left.length - 1 - tail] === right[right.length - 1 - tail]
  ) tail += 1
  const prefix: DiffRow[] = left.slice(0, head).map((text) => ({ kind: 'same' as const, text }))
  const suffix: DiffRow[] = left.slice(left.length - tail).map((text) => ({ kind: 'same' as const, text }))
  return [...prefix, ...diffMiddle(left.slice(head, left.length - tail), right.slice(head, right.length - tail)), ...suffix]
}

export const isMarkdownConflictPath = (path: string) => /\.(md|markdown|famd)$/iu.test(path)

const paragraphs = (value: string) => value.replace(/\r\n/gu, '\n').split(/\n{2,}/u).map((part) => part.trim()).filter(Boolean)

/**
 * Keep the server copy, then append local paragraphs that are not already in it.
 * Binary files are not merged; callers leave those as conflict copies.
 */
export const mergeMarkdownKeepingBoth = (remote: string, local: string) => {
  const remoteText = remote.replace(/\r\n/gu, '\n').trimEnd()
  const remoteParts = new Set(paragraphs(remoteText))
  const extras = paragraphs(local).filter((part) => !remoteParts.has(part))
  if (!extras.length) return remoteText ? `${remoteText}\n` : ''
  const divider = '\n\n'
  return `${remoteText}${remoteText ? divider : ''}${extras.join(divider)}\n`
}

export type ConflictChoice = 'remote' | 'local' | 'both'

export const resolveMarkdownConflict = (remote: string, local: string, choice: ConflictChoice) => {
  if (choice === 'remote') return remote.replace(/\r\n/gu, '\n')
  if (choice === 'local') return local.replace(/\r\n/gu, '\n')
  return mergeMarkdownKeepingBoth(remote, local)
}
