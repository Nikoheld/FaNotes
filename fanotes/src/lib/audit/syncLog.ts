// The sync log for the journal on this device. The engine writes German sentences with note names in them; the journal
// gets the sentence as it stands in the rule table (with {p1} for the name) and the values next to it. The names become
// pseudonyms in the main process. A sentence that is in no table is looked up among the app's own; what is not found
// there is sent without its text.
import { sourceOf } from '../errorIdentity'
import { fileErrorCode } from '../fileErrors'
import { compileTemplateRules, matchTemplate } from '../templateText'
import { SYNC_LOG_RULES } from '../sync/logText'

type Entry = { at: string; level: 'info' | 'warn' | 'error'; text: string }
type Source = { getState: () => { log: readonly Entry[] }; subscribe: (listener: () => void) => () => void }

let rules: ReturnType<typeof compileTemplateRules> | null = null

export const describeSyncEntry = async (entry: Entry): Promise<Record<string, unknown>> => {
  rules ??= compileTemplateRules(SYNC_LOG_RULES)
  const code = fileErrorCode(entry.text)
  const event = { k: 'sync', level: entry.level, ...(code ? { code } : {}) }
  const found = matchTemplate(rules, entry.text)
  if (!found) {
    const msg = await sourceOf(entry.text)
    return msg ? { ...event, msg } : event
  }
  const values: Record<string, string | number> = {}
  for (const [name, value] of Object.entries(found.values)) {
    if (name.startsWith('p')) values[name] = value
    else if (name.startsWith('n')) values[name] = Number(value)
    // The message of an error: only when it is one of the app's own, for it can hold anything.
    else if (name.startsWith('c')) { const known = await sourceOf(value); if (known) values[name] = known }
  }
  return { ...event, msg: found.template, values }
}

/**
 * Reports entries written after `since`. The engine restores older ones from the last start, and only those are told by
 * their time: what follows an entry already seen is new, whatever the clock says.
 */
export const followSyncLog = (source: Source, report: (event: Record<string, unknown>) => void, since = Date.now()) => {
  let seen: readonly Entry[] | null = null
  let last = since
  const look = () => {
    const { log } = source.getState()
    // The state changes many times during a round, the log rarely.
    if (log === seen) return
    const known = seen?.length ? log.lastIndexOf(seen[seen.length - 1]) : -1
    const before = new Set((seen ?? []).map((entry) => `${entry.at} ${entry.text}`))
    seen = log
    const fresh = known >= 0 ? log.slice(known + 1) : log.filter((entry) => Date.parse(entry.at) >= last && !before.has(`${entry.at} ${entry.text}`))
    if (!fresh.length) return
    last = Math.max(last, Date.parse(fresh[fresh.length - 1].at))
    // The names are looked up when the window has nothing better to do.
    window.requestIdleCallback(() => { for (const entry of fresh) void describeSyncEntry(entry).then(report, () => undefined) })
  }
  look()
  return source.subscribe(look)
}
