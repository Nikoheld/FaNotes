// Live co-editing of editable link shares, desktop half (src/lib/collab/publicShareLive.ts) against the real
// share server module (fanotes-site/share-api.mjs + share-live.mjs) in this process. Temp dirs, synthetic notes.
//
// Regression for the stuck share (2026-11): the desktop kept its share session in memory only, so after a
// restart nothing uploaded the owner's edits any more and the share kept its old text. Here the owner's
// local note grows to the full dialogue while no session runs, and the next start has to upload it.
// Also: two devices typing at once (both edits survive, both files end with the merged text), edits made
// offline on both sides, a file that changes outside the editor, and the owner stopping the share.
// Pre-release hunt: a vault switch with a binding change still waiting to be stored (FC4), the editor's
// attachment after its live note closed and opened again (FC6), trash and undo of a bound note (FF1), joining
// again after a verified join withdrew the device's token (FC5), and which vault a share belongs to (FC3).
// Usage: node scripts/check-public-share-live.mjs
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, promises as fsPromises, rmSync, writeFileSync } from 'node:fs'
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
  // Strict owner keys: a share without one cannot be ended by a link holder (the server default allows it during the rollout).
  FANOTES_SHARE_KEYLESS_WRITES: '0',
})
// A slow disk: the server appends every accepted update to its log before it announces it. Polls answered in
// that window used to say "seq N" without update N, and the device skipped the update for good (the flaky
// "the restored note follows the share"). Slowing the append makes that window wide.
const appendFile = fsPromises.appendFile.bind(fsPromises)
fsPromises.appendFile = async (...args) => { await new Promise((resolve) => setTimeout(resolve, 40)); return appendFile(...args) }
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
const device = (name, options = {}) => {
  const files = new Map()
  const state = options.state ?? new Map()
  const written = []
  const stopped = []
  const busy = []
  const host = {
    vaultId: async () => `vault${name}`.padEnd(16, '0').replace(/[^a-f0-9]/gu, 'a'),
    readState: async (id) => state.get(id) ?? null,
    writeState: async (id, json) => { if (json === null) state.delete(id); else state.set(id, json) },
    readFile: async (path) => (files.has(path) ? files.get(path) : null),
    writeFile: async (path, text, over) => {
      host.beforeWrite?.(path)
      // As the app does it: only over the version the text was made from.
      if (typeof over === 'string' && files.get(path) !== over) throw new Error('NOTE_STALE: test')
      files.set(path, text)
    },
    onBusy: (error) => busy.push(error.message),
    origin: () => origin,
    onWritten: (path) => written.push(path),
    onStopped: (binding) => stopped.push(binding.shareId),
    identity: () => options.identity ?? null,
  }
  let live = null
  return {
    host,
    files,
    state,
    written,
    stopped,
    busy,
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
  const ownerOpen = await ownerLive.openLive(PATH, () => owner.files.get(PATH))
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

  // 7b. The sync writes Anna's file (not open in the editor) right before the session writes the others' text into it.
  const has = (...lines) => lines.every((line) => anna.files.get(annaPath)?.includes(line))
  const ownerAdds = (line) => { owner.files.set(PATH, `${owner.files.get(PATH)}\n${line}`); ownerLive.filesChanged([PATH]) }
  anna.host.beforeWrite = (path) => { anna.host.beforeWrite = null; anna.files.set(path, `${anna.files.get(path)}\nAnnas zweites Gerät.`) }
  ownerAdds('Noch eine Zeile.')
  await until(() => has('Annas zweites Gerät.', 'Noch eine Zeile.'), 'a version that lands right before the session writes the file stays, and the others\' text is in it')
  await until(async () => (await remoteText())?.includes('Annas zweites Gerät.'), 'it joins the share too')

  // The same right after the editor let go of the note.
  const { note: annasNote } = await annaLive.openLive(annaPath, (path) => anna.files.get(path) ?? null)
  ownerAdds('Während Anna sie offen hat.')
  await until(() => annasNote.ytext.toString().includes('Während Anna sie offen hat.'), 'the owner\'s line reaches Anna\'s editor')
  anna.host.beforeWrite = (path) => { anna.host.beforeWrite = null; anna.files.set(path, `${anna.files.get(path)}\nNach dem Schliessen.`) }
  annaLive.release(annasNote)
  await until(() => has('Nach dem Schliessen.', 'Während Anna sie offen hat.'), 'a version that lands when the note was just closed stays too')
  await until(() => owner.files.get(PATH)?.includes('Nach dem Schliessen.'), 'and reaches the owner')

  // The sync writes the file after the editor let go of the note and before the session reads it again.
  const { note: annasLast } = await annaLive.openLive(annaPath, (path) => anna.files.get(path) ?? null)
  const annaSaves = () => { const text = annasLast.ytext.toString(); anna.files.set(annaPath, text); annaLive.noteSaved(annaPath, text) }
  const typed = '\nGleich wieder weg.'
  annasLast.ytext.insert(annasLast.ytext.length, typed)
  annaSaves()
  annasLast.ytext.delete(annasLast.ytext.length - typed.length, typed.length)
  ownerAdds('Kurz vor dem Schliessen.')
  await until(() => annasLast.ytext.toString().includes('Kurz vor dem Schliessen.'), 'the owner\'s line is in Anna\'s editor, not in her file yet')
  annaLive.release(annasLast)
  anna.files.set(annaPath, `Vom Tablet.\n${anna.files.get(annaPath)}`)
  await until(() => has('Vom Tablet.', 'Kurz vor dem Schliessen.'), 'a version from the sync right after the closing stays, with the others\' text')
  await until(async () => (await remoteText())?.includes('Vom Tablet.'), 'and it is in the share')
  ok('what was deleted before the closing does not come back', !has('Gleich wieder weg.') && !(await remoteText()).includes('Gleich wieder weg.'))

  // The same without a save here: the note was only read while the owner typed.
  const open = async () => (await annaLive.openLive(annaPath, (path) => anna.files.get(path) ?? null)).note
  const annaReads = await open()
  ownerAdds('Beim Lesen dazugekommen.')
  await until(() => annaReads.ytext.toString().includes('Beim Lesen dazugekommen.'), 'the owner\'s line shows while Anna reads')
  annaLive.release(annaReads)
  anna.files.set(annaPath, `Nur gelesen.\n${anna.files.get(annaPath)}`)
  await until(() => has('Nur gelesen.', 'Beim Lesen dazugekommen.'), 'only read, nothing saved: the version from the sync stays, with the others\' text')
  await until(async () => (await remoteText())?.includes('Nur gelesen.'), 'and it is in the share as well')

  // The file got a paragraph before the note was opened; it is deleted while the note is open. The sync's version still has it
  // (first round), or not (second round): it does not come back.
  for (const [round, still] of [['first', true], ['second', false]]) {
    const paragraph = `Absatz ${round}.\n`
    await sleep(700)
    anna.files.set(annaPath, `${paragraph}${anna.files.get(annaPath)}`)
    const note = await open()
    const at = note.ytext.toString().indexOf(paragraph)
    ok(`${round} round: the paragraph is in the open note`, at >= 0)
    note.ytext.delete(at, paragraph.length)
    annaLive.release(note)
    const file = anna.files.get(annaPath)
    anna.files.set(annaPath, `Kopf ${round}.\n${still ? file : file.replace(paragraph, '')}`)
    await until(() => has(`Kopf ${round}.`) && !has(paragraph.trim()), `${round} round: the version from the sync stays, the deleted paragraph is gone from the note`)
    await until(async () => { const text = await remoteText(); return text?.includes(`Kopf ${round}.`) && !text.includes(paragraph.trim()) }, `${round} round: and from the share`)
  }

  // 7c. The file is replaced at every try: three tries, then the newer file stays and Anna is told. Nothing runs on by itself.
  await until(() => owner.files.get(PATH)?.includes('Annas zweites Gerät.'), 'the owner has it as well')
  let tries = 0
  anna.host.beforeWrite = (path) => { tries += 1; anna.files.set(path, `${anna.files.get(path)}\nFassung ${tries}.`) }
  ownerAdds('Zeile während des Schreibens.')
  await until(() => anna.busy.length > 0, 'Anna is told that the file kept changing')
  const kept = anna.files.get(annaPath)
  await sleep(1500)
  ok('three tries, told once, the newer file stays', tries === 3 && anna.busy.length === 1 && anna.files.get(annaPath) === kept && has('Fassung 1.', 'Fassung 2.', 'Fassung 3.'))
  anna.host.beforeWrite = null
  annaLive.filesChanged([annaPath])
  await until(() => has('Fassung 1.', 'Fassung 2.', 'Fassung 3.', 'Zeile während des Schreibens.'), 'with the file\'s next change both are in it')

  // 8. The owner stops the share: Anna's app lets go, her note stays.
  // A share made before owner keys: nobody who only has the link ends it; the owner's key adopts and ends it.
  assert.equal((await api('DELETE', id)).status, 403)
  assert.equal((await fetch(`${origin}/api/v1/share/${id}`, { method: 'DELETE', headers: { 'X-FaNotes-Share-Owner': randomBytes(32).toString('base64url') } })).status, 200)
  await until(() => anna.stopped.includes(id), 'Anna\'s app notices the stopped share')
  ok('the stopped share is no longer bound on Anna\'s side', !annaLive.isBound(annaPath))
  ok('Anna keeps her note', (anna.files.get(annaPath) ?? '').includes('Frühstück'))
  await anna.quit()
  await owner.quit()

  // ── Pre-release hunt ──────────────────────────────────────────────────
  const legacyShare = (shareId, path, content, extra = {}) => writeFileSync(join(shareDir, `${shareId}.json`), JSON.stringify({
    schemaVersion: 1, id: shareId, mode: 'edit', kind: 'note', rootPath: path, title: 'Notiz', notes: [{ path, title: 'Notiz', content }],
    updatedAt: '2026-11-24T11:11:54.000Z', stopped: false, editors: [], present: [], revision: 3, history: [], ...extra,
  }))
  const shareText = async (shareId) => (await api('GET', shareId)).body?.notes?.[0]?.content

  // FC4: a vault switch while a binding change waits to be stored. Both vaults share one state store (as the
  // app's sync state directory); the next vault's id is slow to come.
  const vaultShare = 'a1'.repeat(16)
  legacyShare(vaultShare, 'Mathe/Brüche.md', 'Brüche\n')
  const sharedState = new Map()
  const vaultA = device('aaaa', { state: sharedState })
  const vaultB = device('bbbb', { state: sharedState })
  const slowB = { ...vaultB.host, vaultId: async () => { await sleep(700); return 'bbbb'.padEnd(16, '0') } }
  vaultA.files.set('Mathe/Brüche.md', 'Brüche\n')
  const liveA = await vaultA.start()
  const tokenA = (await liveA.join(vaultShare, { name: 'vera' })).token
  await liveA.bind({ shareId: vaultShare, sharePath: 'Mathe/Brüche.md', vaultPath: 'Mathe/Brüche.md', role: 'owner', name: 'vera', token: tokenA, basis: null })
  liveA.list()[0].basis = 'Brüche\nneu\n'
  liveA['persist']()
  await liveA.attach(slowB).catch(() => undefined)
  await sleep(200)
  const stored = [...sharedState.values()].map((json) => JSON.parse(json).bindings ?? [])
  ok('FC4: the vault A bindings are still stored after the switch', stored.some((list) => list.length === 1 && list[0].vaultPath === 'Mathe/Brüche.md'))
  ok('FC4: the waiting change was stored under vault A', stored.some((list) => list[0]?.basis === 'Brüche\nneu\n'))
  await liveA.ready()
  liveA.detach()
  const liveA2 = await vaultA.start()
  ok('FC4: vault A comes back with its binding', liveA2.isBound('Mathe/Brüche.md'))

  // FC6: the editor's live note closes and the editor attaches to the next one: when it lets go, the module
  // writes the file again for the others' typing.
  const opened = await liveA2.openLive('Mathe/Brüche.md', () => vaultA.files.get('Mathe/Brüche.md'))
  await opened.note.close()
  const reopened = await liveA2.openLive('Mathe/Brüche.md', () => vaultA.files.get('Mathe/Brüche.md'))
  ok('FC6: a new live note after the first closed', Boolean(reopened.note) && reopened.note !== opened.note)
  liveA2.release(reopened.note)
  const other = device('cccc')
  const otherLive = await other.start()
  const otherToken = (await otherLive.join(vaultShare, { name: 'carl' })).token
  other.files.set('Brüche.md', await shareText(vaultShare) ?? '')
  await otherLive.bind({ shareId: vaultShare, sharePath: 'Mathe/Brüche.md', vaultPath: 'Brüche.md', role: 'editor', name: 'carl', token: otherToken, basis: other.files.get('Brüche.md') })
  await until(() => Boolean(otherLive._noteFor('Brüche.md')), 'the second device is live')
  otherLive._noteFor('Brüche.md').ytext.insert(0, 'Von Carl\n')
  ok('FC6: the released note\'s file follows the others again', await until(() => vaultA.files.get('Mathe/Brüche.md')?.startsWith('Von Carl\n'), 'the file is written after release'))

  // FF1: the bound note goes to the trash; a new note at the same path does not join the share; undo restores.
  // The share record follows the live document after a short delay: wait for Carl's line before taking the reference.
  await until(async () => ((await shareText(vaultShare)) ?? '').startsWith('Von Carl\n'), 'the share record has the line of the other device')
  const before = await shareText(vaultShare)
  const unbound = await liveA2.unbindUnder('Mathe')
  ok('FF1: trashing unbinds the note', unbound.length === 1 && !liveA2.isBound('Mathe/Brüche.md'))
  const trashed = vaultA.files.get('Mathe/Brüche.md')
  vaultA.files.set('Mathe/Brüche.md', 'Privat: meine Noten\n')
  await vaultA.quit()
  const liveA3 = await vaultA.start()
  await sleep(600)
  ok('FF1: a new note at the same path is not bound after a restart', !liveA3.isBound('Mathe/Brüche.md'))
  ok('FF1: and nothing of it reaches the share', !(await shareText(vaultShare) ?? '').includes('Privat') && (await shareText(vaultShare)) === before)
  vaultA.files.set('Mathe/Brüche.md', trashed)
  await liveA3.restoreBindings(unbound)
  ok('FF1: undo binds the note again', liveA3.isBound('Mathe/Brüche.md'))
  otherLive._noteFor('Brüche.md').ytext.insert(0, 'Wieder da\n')
  await until(() => vaultA.files.get('Mathe/Brüche.md')?.startsWith('Wieder da\n'), 'the restored note follows the share')
  await otherLive.persistNow()
  otherLive.detach()

  // FC5: a verified join of the same username withdraws the token this device got before verifying; with its
  // verified username the device joins again and its waiting edit goes out.
  const ownerId = '5e'.repeat(16)
  mkdirSync(join(scratch, 'profiles', 'names'), { recursive: true })
  writeFileSync(join(scratch, 'profiles', 'names', 'lena.json'), JSON.stringify({ username: 'lena', ownerId, joinedAt: '2026-11-01T00:00:00.000Z' }))
  const lenaShare = 'b2'.repeat(16)
  legacyShare(lenaShare, 'Lena.md', 'Hallo\n')
  const lena = device('dddd', { identity: { name: 'lena', account: 'lena', ownerId } })
  lena.files.set('Lena.md', 'Hallo\n')
  const lenaLive = await lena.start()
  const unverified = (await lenaLive.join(lenaShare, { name: 'lena' })).token
  await lenaLive.bind({ shareId: lenaShare, sharePath: 'Lena.md', vaultPath: 'Lena.md', role: 'owner', name: 'lena', token: unverified, basis: 'Hallo\n' })
  await until(() => Boolean(lenaLive._noteFor('Lena.md')), 'Lena is live')
  const verifiedJoin = await api('POST', `${lenaShare}/join`, { name: 'lena', account: 'lena', ownerId, token: true })
  ok('FC5: the verified join is accepted', verifiedJoin.status === 200 && typeof verifiedJoin.body?.token === 'string')
  lenaLive._noteFor('Lena.md').ytext.insert(0, 'Nach dem Wechsel\n')
  ok('FC5: the device joins again and its edit reaches the share', await until(async () => (await shareText(lenaShare))?.startsWith('Nach dem Wechsel\n'), 'the edit after joining again', 12_000))
  ok('FC5: the new token is stored', lenaLive.list()[0].token !== unverified)
  await lena.quit()
  await vaultA.quit()

  // FC3: which vault a share belongs to.
  const shareLib = await vite.ssrLoadModule('/src/lib/sync/share.ts')
  const dialogue = 'Titel\nZeile eins\nZeile zwei\nZeile drei\nZeile vier\n'
  ok('FC3: the same text matches', shareLib.sharedTextMatches(dialogue, dialogue))
  ok('FC3: a copy that grew matches', shareLib.sharedTextMatches(dialogue, `${dialogue}Neu\n`))
  ok('FC3: another note at that path does not', !shareLib.sharedTextMatches(dialogue, 'Titel\nGanz anders\n'))
  ok('FC3: a short note matches only when equal', !shareLib.sharedTextMatches('# Mathe\n', '# Mathe\nPrivat\n') && shareLib.sharedTextMatches('# Mathe\n', '# Mathe'))
  const local = new Map([['Bio/A.md', dialogue], ['Bio/B.md', 'fremd\n']])
  const folder = { kind: 'folder', notes: [{ path: 'Bio/A.md', content: dialogue }, { path: 'Bio/B.md', content: 'Bio B\nb1\nb2\n' }, { path: 'Bio/C.md', content: 'C\n' }] }
  const half = await shareLib.matchShareToVault({ payload: folder, rootPath: 'Bio', readLocal: async (path) => local.get(path) ?? null })
  ok('FC3: one match out of two existing notes is not enough', !half.claim && half.matched.length === 1)
  local.set('Bio/B.md', 'Bio B\nb1\nb2\nb3\n')
  const most = await shareLib.matchShareToVault({ payload: folder, rootPath: 'Bio', readLocal: async (path) => local.get(path) ?? null })
  ok('FC3: the vault with the matching notes claims the share (only those notes)', most.claim && most.matched.map((note) => note.vaultPath).join() === 'Bio/A.md,Bio/B.md')
  const uploads = []
  const port = { exchange: async (request) => { uploads.push(JSON.parse(request.body).id); return { status: 200, body: '{}' } } }
  const directory = { shares: [
    { id: 'c3'.repeat(16), link: '', title: 'a', rootPath: 'Bio/A.md', mode: 'live', kind: 'note', createdAt: '', stopped: false, vaultId: 'a'.repeat(32) },
    { id: 'd4'.repeat(16), link: '', title: 'b', rootPath: 'Bio/A.md', mode: 'live', kind: 'note', createdAt: '', stopped: false, vaultId: 'b'.repeat(32) },
    { id: 'e5'.repeat(16), link: '', title: 'c', rootPath: 'Bio/A.md', mode: 'live', kind: 'note', createdAt: '', stopped: false },
  ] }
  const entries = [{ path: 'Bio/A.md', kind: 'file', content: dialogue }]
  await shareLib.refreshLiveShares({ entries, directory, port, origin, vaultId: 'a'.repeat(32) })
  ok('FC3: a live upload goes only to the shares of this vault', uploads.join() === 'c3'.repeat(16), uploads.join())
  ok('FC3: the vault id survives the settings round trip', shareLib.parseShareDirectory(shareLib.serializeShareDirectory(directory)).shares[0].vaultId === 'a'.repeat(32))
} finally {
  releaseShareLive()
  await vite.close()
  await new Promise((resolve) => site.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failures ? `${failures} check(s) failed` : 'public share live: all checks passed')
process.exit(failures ? 1 : 0)
