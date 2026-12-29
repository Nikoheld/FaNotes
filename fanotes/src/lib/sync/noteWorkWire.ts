// What `noteWorkClient.ts` and `noteWorker.ts` say to each other. Byte arrays travel apart from the rest of a request, in parts.
import type { WorkError } from './noteWork'

export type ToNoteWorker =
  /** `bytes` belong at `offset` of the byte array number `field` (`size` bytes long) of request `id`. Answered with `more`. */
  | { id: number; type: 'part'; field: number; size: number; offset: number; bytes: Uint8Array }
  /** All parts are there: run `name`. `input` has a placeholder where each byte array goes. */
  | { id: number; type: 'run'; name: string; input: unknown }

export type FromNoteWorker =
  | { id: number; type: 'more' }
  | { id: number; type: 'done'; result: unknown }
  | { id: number; type: 'error'; error: WorkError }

type Placeholder = { $bytes: number; size: number }
const isPlaceholder = (value: object): value is Placeholder => '$bytes' in value

const walk = (value: unknown, change: (leaf: Uint8Array | Placeholder) => unknown): unknown => {
  if (!value || typeof value !== 'object') return value
  // A key goes along as it is: a handle whose bytes nobody can read out.
  if (typeof CryptoKey !== 'undefined' && value instanceof CryptoKey) return value
  if (value instanceof Uint8Array || isPlaceholder(value)) return change(value)
  if (Array.isArray(value)) return value.map((item) => walk(item, change))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item, change)]))
}

/** Takes the byte arrays out of a small structure of plain objects and arrays, and puts them back. */
export const byteFields = {
  take(value: unknown): { rest: unknown; fields: Uint8Array[] } {
    const fields: Uint8Array[] = []
    const rest = walk(value, (leaf) => (leaf instanceof Uint8Array ? { $bytes: fields.push(leaf) - 1, size: leaf.byteLength } : leaf))
    return { rest, fields }
  },
  put(value: unknown, fields: Uint8Array[]): unknown {
    return walk(value, (leaf) => {
      if (leaf instanceof Uint8Array) return leaf
      // An empty array sends no part. Any other must be whole: a note with missing bytes would be judged empty.
      const bytes = leaf.size ? fields[leaf.$bytes] : new Uint8Array(0)
      if (bytes?.byteLength !== leaf.size) throw new RangeError('Incomplete request.')
      return bytes
    })
  },
}
