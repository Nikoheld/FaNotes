// Live co-editing of editable link shares, desktop half (src/lib/collab/publicShareLive.ts) against the real
// share server module (fanotes-site/share-api.mjs + share-live.mjs) in this process. Temp dirs, synthetic notes.
//
// Regression for the stuck share (2026-11): the desktop kept its share session in memory only, so after a
// restart nothing uploaded the owner's edits any more and the share kept its old text. Here the owner's
// local note grows to the full dialogue while no session runs, and the next start has to upload it.
// Also: two devices typing at once (both edits survive, both files end with the merged text), edits made
// offline on both sides, a file that changes outside the editor, and the owner stopping the share.
// Usage: node scripts/check-public-share-live.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'public-share-live-'))
const shareDir = join(scratch, 'shares')
mkdirSync(shareDir, { recursive: true })
Object.assign(process.env, {
  FANOTES_SHARE_DIR: shareDir,
  FANOTES_PROFILE_DIR: join(scratch, 'profiles'),
  FANOTES_SHARE_LIVE_MATERIALIZE_MS: '80',
  FANOTES_SHARE_LIVE_MATERIALIZE_MAX_MS: '300',
  FANOTES_SHARE_LIVE_WAIT_MS: '4000',
})
globalThis.window ??= Object.assign(Object.create(null), { fanotes: { platform: 'linux' } })

const deadline = setTimeout(() => { console.log('not ok - the whole check timed out'); process.exit(1) }, 150_000)
deadline.unref()
let failures = 0
const ok = (label, condition, detail = '') => {
  if (condition) console.log(`ok - ${label}`)
  else { failures += 1; console.log(`not ok - ${label}${detail ? `: ${detail}` : ''}`) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, timeout = 8000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return true
    await sleep(50)
  }
  ok(`in time: ${what}`, false)
  return false
}

const { handleShareRequest, releaseShareLive } = await import('../../fanotes-site/share-api.mjs')
const site = createHttpServer(async (request, response) => {
  if (!(await handleShareRequest(request, response, new URL(request.url, 'http://127.0.0.1')))) { response.writeHead(404); response.end() }
})
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${site.address().port}`
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { PublicShareLive, mergeLocalIntoShare } = await vite.ssrLoadModule('/src/lib/collab/publicShareLive.ts')

const api = async (method, path, body) => {
  const response = await fetch(`${origin}/api/v1/share/${path}`, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: response.status, body: await response.json().catch(() => null) }
}

/** One desktop: its vault files and its app state, kept across "restarts" (new PublicShareLive instances). */
const device = (name) => {
  const files = new Map()
  const state = new Map()
  const written = []
  const stopped = []
  const host = {
    vaultId: async () => `vault${name}`.padEnd(16, '0').replace(/[^a-f0-9]/gu, 'a'),
    readState: async (id) => state.get(id) ?? null,
    writeState: async (id, json) => { if (json === null) state.delete(id); else state.set(id, json) },
    readFile: async (path) => (files.has(path) ? files.get(path) : null),
    writeFile: async (path, text) => { files.set(path, text) },
    origin: () => origin,
    onWritten: (path) => written.push(path),
    onStopped: (binding) => stopped.push(binding.shareId),
  }
  let live = null
  return {
    files,
    written,
    stopped,
    get live() { return live },
    start: async () => { live = new PublicShareLive(); await live.attach(host); return live },
    quit: async () => { await live.persistNow(); live.detach(); await sleep(50) },
  }
}

const HOTEL_START = "# À l'hôtel: faire une réservation\n\nA) Bonjour, je voudrais réserver une chambre.\nB) Pour combien de nuits ?\n"
const HOTEL_FULL = `${HOTEL_START}A) Pour trois nuits, s'il vous plaît.\nB) Très bien. Une chambre double ?\nA) Oui, avec salle de bains.\nB) C'est noté. Bonne journée !\nA) Au revoir.`
const id = 'f57a1f938cefdafc18808c64784401b1'
const PATH = 'Französisch/Hotel.md'
// The share as production had it: made by an older version, revision 17, four history entries, never live.
writeFileSync(join(shareDir, `${id}.json`), JSON.stringify({
  schemaVersion: 1, id, mode: 'edit', kind: 'note', rootPath: PATH, title: "À l'hôtel: faire une réservation",
  notes: [{ path: PATH, title: "À l'hôtel: faire une réservation", content: HOTEL_START }],
  updatedAt: '2026-11-24T11:11:54.000Z', stopped: false, editors: [{ name: 'fabio' }], present: [], revision: 17,
  history: [13, 14, 15, 16].map((revision) => ({ revision, notes: [{ path: PATH, title: 'x', content: HOTEL_START.slice(0, 30 + revision) }] })),
}))
const remoteText = async () => (await api('GET', id)).body?.notes?.[0]?.content

try {
  // Pure merge rules.
  ok('merge: the owner copy that only grew is taken whole', mergeLocalIntoShare({ remote: HOTEL_START, local: HOTEL_FULL, basis: null, role: 'owner' }) === HOTEL_FULL)
  ok('merge: a joined copy without basis follows the share', mergeLocalIntoShare({ remote: 'a', local: 'b', basis: null, role: 'editor' }) === 'a')
  ok('merge: both sides changed different lines', mergeLocalIntoShare({ remote: 'x\n2\n3', local: '1\n2\ny', basis: '1\n2\n3', role: 'editor' }) === 'x\n2\ny')

  // 1. The owner's device with the new version: the stored share is adopted, the grown note is uploaded.
  const owner = device('fabio')
  owner.files.set(PATH, HOTEL_FULL)
  let ownerLive = await owner.start()
  const joined = await ownerLive.join(id, { name: 'fabio' })
  await ownerLive.bind({ shareId: id, sharePath: PATH, vaultPath: PATH, role: 'owner', name: 'fabio', token: joined.token, basis: null })
  await until(async () => (await remoteText()) === HOTEL_FULL, 'the owner\'s full dialogue reaches the share')
  ok('the stuck share gets the owner\'s full dialogue', (await remoteText()) === HOTEL_FULL)
  ok('the owner\'s file is unchanged', owner.files.get(PATH) === HOTEL_FULL)

  // 2. Restart: the binding survives, an edit made while the app was closed is uploaded on the next start.
  await owner.quit()
  owner.files.set(PATH, `${HOTEL_FULL}\n\nVokabeln: la chambre, la nuit`)
  ownerLive = await owner.start()
  ok('the binding is restored after a restart', ownerLive.isBound(PATH))
  await until(async () => (await remoteText())?.endsWith('la chambre, la nuit'), 'an edit made while closed is uploaded after the restart')

  // 3. A second person joins (the browser's "In der Desktop-App bearbeiten" ends here) and gets the text.
  const anna = device('anna')
  const annaPath = 'Geteilt/Hotel.md'
  let annaLive = await anna.start()
  const share = (await api('GET', id)).body
  const annaJoin = await annaLive.join(id, { name: 'anna' })
  anna.files.set(annaPath, share.notes[0].content)
  await annaLive.bind({ shareId: id, sharePath: PATH, vaultPath: annaPath, role: 'editor', name: 'anna', token: annaJoin.token, basis: share.notes[0].content })
  const taken = await annaLive.join(id, { name: 'fabio' }).then(() => null, (error) => error)
  ok('somebody else cannot join under the owner\'s name', taken?.name === 'ShareNameTakenError', String(taken))

  // 4. The owner types in the open editor (y-codemirror writes the live note): Anna's file follows within ~1 s.
  const ownerOpen = await ownerLive.openLive(PATH, owner.files.get(PATH))
  ok('the editor gets the live note', Boolean(ownerOpen.note))
  const ownerNote = ownerOpen.note
  const typedAt = Date.now()
  ownerNote.ytext.insert(ownerNote.ytext.toString().indexOf('A) Au revoir.'), 'B) Merci, à bientôt.\n')
  await until(() => anna.files.get(annaPath)?.includes('B) Merci, à bientôt.'), 'the owner\'s typing reaches Anna\'s file')
  ok(`typing arrives within about a second (${Date.now() - typedAt} ms)`, Date.now() - typedAt < 1500)
  ok('Anna\'s view reloads the file it got', anna.written.includes(annaPath))

  // 5. Both type at the same moment in different places: both survive everywhere, including the owner's file.
  const annaNote = annaLive._noteFor(annaPath)
  ownerNote.ytext.insert(0, '<!-- Dialog 4 -->\n')
  annaNote.ytext.insert(annaNote.ytext.length, '\n\nNotiz von Anna: Frühstück inklusive?')
  await until(() => ownerNote.ytext.toString() === annaNote.ytext.toString() && ownerNote.ytext.toString().includes('Frühstück') && ownerNote.ytext.toString().startsWith('<!--'), 'both documents converge with both edits')
  // The owner's editor saves (as the autosave does); Anna's file is written by the session.
  owner.files.set(PATH, ownerNote.ytext.toString())
  ownerLive.noteSaved(PATH, ownerNote.ytext.toString())
  await until(() => anna.files.get(annaPath) === ownerNote.ytext.toString(), 'Anna\'s file has the merged text')
  await until(async () => (await remoteText()) === ownerNote.ytext.toString(), 'the share record has the merged text')
  ok('concurrent edits: owner file, Anna\'s file and the share agree', owner.files.get(PATH) === anna.files.get(annaPath) && anna.files.get(annaPath) === await remoteText())

  // 6. Anna's app is closed; both edit (Anna in her file, the owner live). Her next start merges both.
  ownerLive.release(ownerNote)
  await anna.quit()
  const annaOffline = anna.files.get(annaPath).replace('B) Pour combien de nuits ?', 'B) Pour combien de nuits, madame ?')
  anna.files.set(annaPath, annaOffline)
  const liveNote = ownerLive._noteFor(PATH)
  liveNote.ytext.insert(liveNote.ytext.toString().indexOf('Vokabeln'), 'Grammatik: je voudrais = Konditional\n')
  await until(async () => (await remoteText())?.includes('Grammatik'), 'the owner\'s live edit while Anna is away')
  annaLive = await anna.start()
  await until(() => {
    const text = anna.files.get(annaPath) ?? ''
    return text.includes('nuits, madame ?') && text.includes('Grammatik:')
  }, 'Anna\'s offline edit and the owner\'s edit are both in her file')
  await until(async () => (await remoteText())?.includes('nuits, madame ?'), 'Anna\'s offline edit reached the share')
  await until(() => owner.files.get(PATH)?.includes('nuits, madame ?'), 'the owner\'s file (not open in the editor) got Anna\'s edit')

  // 7. A file changed outside the editor (sync from another device) while bound: it joins the share.
  owner.files.set(PATH, `${owner.files.get(PATH)}\nAus der Synchronisation.`)
  ownerLive.filesChanged([PATH])
  await until(() => anna.files.get(annaPath)?.endsWith('Aus der Synchronisation.'), 'an outside change of the owner\'s file reaches Anna')

  // 8. The owner stops the share: Anna's app lets go, her note stays.
  assert.equal((await api('DELETE', id)).status, 200)
  await until(() => anna.stopped.includes(id), 'Anna\'s app notices the stopped share')
  ok('the stopped share is no longer bound on Anna\'s side', !annaLive.isBound(annaPath))
  ok('Anna keeps her note', (anna.files.get(annaPath) ?? '').includes('Frühstück'))
  await anna.quit()
  await owner.quit()
} finally {
  releaseShareLive()
  await vite.close()
  await new Promise((resolve) => site.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failures ? `${failures} check(s) failed` : 'public share live: all checks passed')
process.exit(failures ? 1 : 0)
