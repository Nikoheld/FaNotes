// Compares two V8 heap snapshots (.heapsnapshot) of the same renderer: which kinds of objects grew, how many nodes are
// detached, and the retaining path of an object that is new in the second snapshot.
//   node scripts/lib/heap-snapshot-diff.mjs before.heapsnapshot after.heapsnapshot [top=25] [paths=4]
// Object ids are stable inside one heap, so "new" means: its id is not in the first snapshot.
import fs from 'node:fs'

export const load = (file) => {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  const { node_fields: nodeFields, edge_fields: edgeFields, node_types: nodeTypes, edge_types: edgeTypes } = raw.snapshot.meta
  const nodeSize = nodeFields.length
  const edgeSize = edgeFields.length
  const field = (name) => nodeFields.indexOf(name)
  const [fType, fName, fId, fSelf, fEdges, fDetached] = ['type', 'name', 'id', 'self_size', 'edge_count', 'detachedness'].map(field)
  const edgeField = (name) => edgeFields.indexOf(name)
  const [eType, eName, eTo] = ['type', 'name_or_index', 'to_node'].map(edgeField)
  const { nodes, edges, strings } = raw
  const count = nodes.length / nodeSize
  return { nodes, edges, strings, count, nodeSize, edgeSize, fType, fName, fId, fSelf, fEdges, fDetached, eType, eName, eTo, nodeTypes: nodeTypes[0], edgeTypes: edgeTypes[0] }
}

const summarize = (snapshot) => {
  const { nodes, strings, count, nodeSize, fType, fName, fId, fSelf, fDetached, nodeTypes } = snapshot
  const groups = new Map()
  const ids = new Set()
  let detached = 0
  let detachedSize = 0
  for (let index = 0; index < count; index += 1) {
    const base = index * nodeSize
    const type = nodeTypes[nodes[base + fType]]
    const name = strings[nodes[base + fName]]
    ids.add(nodes[base + fId])
    const size = nodes[base + fSelf]
    if (fDetached >= 0 && nodes[base + fDetached] === 2) { detached += 1; detachedSize += size }
    const key = type === 'string' || type === 'concatenated string' || type === 'sliced string' ? `(${type})` : type === 'native' || type === 'object' || type === 'closure' || type === 'array' || type === 'hidden' || type === 'code' ? `${type}:${name.slice(0, 60)}` : `(${type})`
    const entry = groups.get(key) ?? { count: 0, size: 0 }
    entry.count += 1
    entry.size += size
    groups.set(key, entry)
  }
  return { groups, ids, detached, detachedSize }
}

/** Shortest retaining path (by BFS from the roots over the reverse graph is expensive; this walks forward from the root). */
export const retainingPath = (snapshot, targetIndex) => {
  const { nodes, edges, strings, count, nodeSize, edgeSize, fName, fType, fEdges, eType, eName, eTo, nodeTypes, edgeTypes } = snapshot
  const firstEdge = new Uint32Array(count + 1)
  for (let index = 0; index < count; index += 1) firstEdge[index + 1] = firstEdge[index] + nodes[index * nodeSize + fEdges]
  const parent = new Int32Array(count).fill(-2)
  const via = new Int32Array(count).fill(-1)
  parent[0] = -1
  const queue = [0]
  for (let head = 0; head < queue.length && parent[targetIndex] === -2; head += 1) {
    const node = queue[head]
    for (let edge = firstEdge[node]; edge < firstEdge[node + 1]; edge += 1) {
      const type = edgeTypes[edges[edge * edgeSize + eType]]
      if (type === 'weak' || type === 'shortcut') continue
      const to = edges[edge * edgeSize + eTo] / nodeSize
      if (parent[to] !== -2) continue
      parent[to] = node
      via[to] = edge
      queue.push(to)
    }
  }
  const path = []
  for (let node = targetIndex; node > 0 && parent[node] >= -1; node = parent[node]) {
    const edge = via[node]
    const type = edgeTypes[edges[edge * edgeSize + eType]]
    const label = type === 'element' || type === 'hidden' ? `[${edges[edge * edgeSize + eName]}]` : strings[edges[edge * edgeSize + eName]]
    path.push(`${nodeTypes[nodes[node * nodeSize + fType]]}:${strings[nodes[node * nodeSize + fName]].slice(0, 50)} <-${label}-`)
    if (path.length > 30) break
  }
  return path
}

export const diff = (beforeFile, afterFile, { top = 25, paths = 4 } = {}) => {
  const before = summarize(load(beforeFile))
  const afterSnapshot = load(afterFile)
  const after = summarize(afterSnapshot)
  const rows = []
  for (const [key, value] of after.groups) {
    const old = before.groups.get(key) ?? { count: 0, size: 0 }
    rows.push({ key, dCount: value.count - old.count, dKb: Math.round((value.size - old.size) / 1024), count: value.count, kb: Math.round(value.size / 1024) })
  }
  rows.sort((a, b) => b.dKb - a.dKb)
  const out = [`detached nodes: ${before.detached} -> ${after.detached} (${Math.round(before.detachedSize / 1024)} KB -> ${Math.round(after.detachedSize / 1024)} KB)`, 'growth by kind (self size):']
  for (const row of rows.slice(0, top)) out.push(`  ${String(row.dKb).padStart(7)} KB  ${String(row.dCount).padStart(8)} objects  ${row.key}  (now ${row.count} / ${row.kb} KB)`)
  const byCount = [...rows].sort((a, b) => b.dCount - a.dCount).slice(0, 12)
  out.push('growth by count:')
  for (const row of byCount) out.push(`  ${String(row.dCount).padStart(8)} objects ${String(row.dKb).padStart(7)} KB  ${row.key}`)
  // retaining paths of the largest new objects of the top growing kinds
  const { nodes, strings, count, nodeSize, fType, fName, fId, fSelf, nodeTypes } = afterSnapshot
  for (const row of rows.slice(0, paths)) {
    let best = -1
    let bestSize = -1
    for (let index = 0; index < count; index += 1) {
      const base = index * nodeSize
      if (before.ids.has(nodes[base + fId])) continue
      const type = nodeTypes[nodes[base + fType]]
      const key = type === 'string' || type === 'concatenated string' || type === 'sliced string' ? `(${type})` : (type === 'native' || type === 'object' || type === 'closure' || type === 'array' || type === 'hidden' || type === 'code') ? `${type}:${strings[nodes[base + fName]].slice(0, 60)}` : `(${type})`
      if (key === row.key && nodes[base + fSelf] > bestSize) { best = index; bestSize = nodes[base + fSelf] }
    }
    if (best > 0) out.push(`retaining path of a new ${row.key} (${bestSize} B):`, ...retainingPath(afterSnapshot, best).map((line) => `    ${line}`))
  }
  return out.join('\n')
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , beforeFile, afterFile, top, paths] = process.argv
  console.log(diff(beforeFile, afterFile, { top: Number(top || 25), paths: Number(paths || 4) }))
}
