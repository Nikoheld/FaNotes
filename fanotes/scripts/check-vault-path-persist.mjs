// QA D-1: the vault path must never be written as null while a vault is open, and a vault lost to a null config
// (written by builds up to 2026.12.1) is found again instead of a new empty vault being created.
// Node part: electron/vault-recovery.cjs. App part (Electron under Xvfb, temp profile, synthetic vault):
// 1. a start that migrates settings (as after every update) keeps "vaultPath" on disk while the vault is open,
//    and a SIGKILL in that session reopens the same vault;
// 2. a config with "vaultPath": null and the remembered last vault reopens it without asking;
// 3. the same config without the remembered path offers the marked vault and reopens it once confirmed.
// Set FANOTES_VAULT_PERSIST_NODE_ONLY=1 to run the node part only (no renderer build needed).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { connect, createProfile, createReporter, describeApp, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const recovery = require(path.join(root, 'electron', 'vault-recovery.cjs'))

// ---- node part ----------------------------------------------------------------------------------------------
{
  const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-vault-recovery-'))
  try {
    const userData = path.join(temporary, 'userData')
    const home = path.join(temporary, 'home')
    const marked = path.join(home, 'Schule', 'Notizen')
    const plain = path.join(home, 'Fotos')
    const linked = path.join(temporary, 'elsewhere', 'Vault')
    for (const directory of [userData, path.join(marked, '.fanotes'), plain, path.join(linked, '.lernwerk')]) fs.mkdirSync(directory, { recursive: true })

    assert.equal(recovery.vaultPathFromConfig({ vaultPath: null }), null)
    assert.equal(recovery.vaultPathFromConfig({ vaultPath: 'relative/path' }), null)
    assert.equal(recovery.vaultPathFromConfig({ vaultPath: marked }), marked)
    assert.equal(recovery.vaultPathForDisk(null, marked), marked, 'null must never replace a known vault path')
    assert.equal(recovery.vaultPathForDisk(linked, marked), linked)
    assert.equal(recovery.vaultPathForDisk(null, null), null)
    assert.equal(await recovery.looksLikeVault(marked), true)
    assert.equal(await recovery.looksLikeVault(plain), false)

    // Nothing remembered: the marked folder is found, but only as an offer.
    let candidates = await recovery.recoveryCandidates({ userData, searchPlaces: [home] })
    assert.deepEqual(candidates, [{ vaultPath: marked, certain: false }])
    // Vault paths named by folder-locations.json (plain keys) are offered too; folders without the marker are not.
    fs.writeFileSync(path.join(userData, 'folder-locations.json'), JSON.stringify({ version: 1, vaults: { [linked]: {}, [plain]: {} } }))
    candidates = await recovery.recoveryCandidates({ userData, searchPlaces: [home] })
    assert.deepEqual(candidates.map((entry) => entry.vaultPath), [linked, marked])
    // The remembered path comes first and is the only certain one.
    const writes = []
    const write = async (file, text) => { writes.push(file); fs.writeFileSync(file, text) }
    await recovery.rememberLastVault(userData, marked, write)
    await recovery.rememberLastVault(userData, marked, write)
    assert.equal(writes.length, 1, 'an unchanged vault must not rewrite last-vault.json')
    candidates = await recovery.recoveryCandidates({ userData, searchPlaces: [home] })
    assert.deepEqual(candidates[0], { vaultPath: marked, certain: true })
    assert.equal(candidates.filter((entry) => entry.certain).length, 1)
    // A remembered vault that no longer exists is not reopened.
    fs.rmSync(marked, { recursive: true })
    candidates = await recovery.recoveryCandidates({ userData, searchPlaces: [home] })
    assert.equal(candidates.some((entry) => entry.certain), false)
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
  console.log('PASS vault-recovery node part')
}

if (process.env.FANOTES_VAULT_PERSIST_NODE_ONLY === '1') process.exit(0)

// ---- app part -----------------------------------------------------------------------------------------------
const { ok, failed } = createReporter()
const configFile = (profile) => path.join(profile.userData, 'config.json')
const readConfig = (profile) => JSON.parse(fs.readFileSync(configFile(profile), 'utf8'))
const realVault = (profile) => fs.realpathSync(profile.vault)
const killHard = async (app) => {
  try { process.kill(-app.child.pid, 'SIGKILL') } catch { /* gone */ }
  for (let tries = 0; tries < 40 && app.child.exitCode === null && app.exit === null; tries += 1) await sleep(100)
  await sleep(500)
}
const treeHas = (page, name) => page.evaluate((label) => [...document.querySelectorAll('.file-tree__row')].some((row) => row.textContent?.includes(label)), name)

const profile = createProfile('fanotes-vault-persist-')
let app = null
let browser = null
try {
  fs.mkdirSync(path.join(profile.vault, 'Mathe'), { recursive: true })
  fs.writeFileSync(path.join(profile.vault, 'Mathe', 'Pruefung.md'), '# Prüfung\n\nIntegrale\n')
  const defaultVault = path.join(profile.home, 'Documents', 'FaNotes')
  // The profile config has no experimentalHandwritingToTextSeenVersion: the start migrates it, as after an update.
  assert.equal(readConfig(profile).settings.experimentalHandwritingToTextSeenVersion, undefined)

  // 1. migration persist while the vault is open, then an unclean exit
  app = launch(profile)
  let page
  ;({ browser, page } = await connect(app))
  ok('vault opens', await until(() => treeHas(page, 'Mathe'), 'tree', 30_000).catch(() => false), describeApp(app))
  const migrated = await until(() => {
    const config = readConfig(profile)
    return config.settings?.experimentalHandwritingToTextSeenVersion ? config : null
  }, 'migration written', 20_000).catch(() => null)
  ok('migration was written back', Boolean(migrated))
  ok('config keeps vaultPath while the vault is open', migrated && migrated.vaultPath && fs.realpathSync(migrated.vaultPath) === realVault(profile), JSON.stringify(migrated?.vaultPath))
  ok('onboarding state kept', migrated?.onboarding?.completed === true)
  await browser.close().catch(() => {})
  await killHard(app)
  ok('config after SIGKILL still names the vault', readConfig(profile).vaultPath && fs.realpathSync(readConfig(profile).vaultPath) === realVault(profile), JSON.stringify(readConfig(profile).vaultPath))
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  ok('relaunch after SIGKILL reopens the vault', await until(() => treeHas(page, 'Mathe'), 'tree after kill', 30_000).catch(() => false))
  ok('no new default vault created', !fs.existsSync(defaultVault))
  await browser.close().catch(() => {})
  await killHard(app)
  ok('last vault remembered', recovery.vaultPathFromConfig(JSON.parse(fs.readFileSync(path.join(profile.userData, 'last-vault.json'), 'utf8'))) !== null)

  // 2. a null config written by an earlier build, with the remembered last vault: reopened without asking
  const config = readConfig(profile)
  fs.writeFileSync(configFile(profile), `${JSON.stringify({ ...config, vaultPath: null }, null, 2)}\n`)
  profile.answerDialogs({ message: [] })
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  ok('null config + remembered vault reopens it', await until(() => treeHas(page, 'Mathe'), 'tree after null config', 30_000).catch(() => false))
  ok('no question asked for the remembered vault', !fs.existsSync(`${profile.dialogs}.messages`))
  ok('config names the vault again', await until(() => readConfig(profile).vaultPath && fs.realpathSync(readConfig(profile).vaultPath) === realVault(profile), 'config restored', 10_000).catch(() => false))
  await browser.close().catch(() => {})
  await killHard(app)

  // 3. the same without last-vault.json (the state an earlier build leaves): the marked vault is offered
  fs.rmSync(path.join(profile.userData, 'last-vault.json'), { force: true })
  fs.writeFileSync(configFile(profile), `${JSON.stringify({ ...readConfig(profile), vaultPath: null }, null, 2)}\n`)
  profile.answerDialogs({ message: [0] })
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  ok('offered vault reopens after confirmation', await until(() => treeHas(page, 'Mathe'), 'tree after confirmation', 30_000).catch(() => false))
  const asked = fs.existsSync(`${profile.dialogs}.messages`) ? fs.readFileSync(`${profile.dialogs}.messages`, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
  ok('the user was asked once, naming the vault', asked.length === 1 && fs.realpathSync(asked[0].detail) === realVault(profile), JSON.stringify(asked))
  ok('still no new default vault', !fs.existsSync(defaultVault))
  await browser.close().catch(() => {})
  await killHard(app)
  app = null
} catch (error) {
  ok('flow ran', false, `${error?.stack ?? error} ${app ? describeApp(app) : ''}`)
} finally {
  if (app) await stop(app, browser)
  profile.dispose()
}

if (failed()) {
  console.log(`${failed()} check(s) failed`)
  process.exit(1)
}
console.log('vault path persistence: all checks passed')
