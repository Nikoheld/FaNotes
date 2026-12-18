// CPU time and thread counts of the app's processes, from /proc (Linux), grouped by role.
import fs from 'node:fs'

const children = (pid) => { try { return fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/u).filter(Boolean).map(Number) } catch { return [] } }
const tree = (pid) => { const out = [pid]; for (const child of children(pid)) out.push(...tree(child)); return out }
const role = (pid) => {
  let cmd = ''
  try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/gu, ' ') } catch { return 'gone' }
  if (/fanotes-ocr|native-ocr/u.test(cmd)) return 'ocr-sidecar'
  const type = /--type=([a-z-]+)/u.exec(cmd)?.[1]
  if (type === 'renderer') return 'renderer'
  if (type) return type
  if (/xvfb|Xvfb/iu.test(cmd)) return 'xvfb'
  return 'main'
}
const ticks = (pid) => {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = raw.slice(raw.lastIndexOf(')') + 2).split(' ')
    return { cpu: (Number(fields[11]) + Number(fields[12])) / 100, threads: Number(fields[17]) }
  } catch { return null }
}
const rss = (pid) => { try { return Number(/VmRSS:\s+(\d+)/u.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]) / 1024 } catch { return 0 } }

export const snapshotProcesses = (rootPid) => {
  const roles = {}
  for (const pid of tree(rootPid)) {
    const kind = role(pid)
    const stat = ticks(pid)
    if (kind === 'gone' || kind === 'xvfb' || !stat) continue
    roles[kind] ??= { cpu: 0, threads: 0, rssMb: 0 }
    roles[kind].cpu += stat.cpu
    roles[kind].threads += stat.threads
    roles[kind].rssMb += rss(pid)
  }
  return roles
}

export const diffProcesses = (before, after) => Object.fromEntries(Object.keys(after).map((kind) => [kind, {
  cpuSeconds: Math.round((after[kind].cpu - (before[kind]?.cpu ?? 0)) * 10) / 10,
  threads: after[kind].threads,
  rssMb: Math.round(after[kind].rssMb),
}]))
