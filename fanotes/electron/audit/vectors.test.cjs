'use strict'

// What the redactor, the pseudonyms and the journal make of the same input here and on the tablet. The cases are here, the
// answers in scripts/fixtures/audit-vectors.json, and AuditVectorsTest.kt (android/core) reads the same file. After a change of
// the rules: FANOTES_WRITE_VECTORS=1 node --test electron/audit/vectors.test.cjs, look at the difference, and change the
// tablet too.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createJournal, journalFolder } = require('./journal.cjs')
const { auditFolder, createPseudonyms, keyFile } = require('./pseudonyms.cjs')
const { createRedactor, hasSecret, isSecretKey } = require('./redact.cjs')

const FILE = path.join(__dirname, '../../scripts/fixtures/audit-vectors.json')
const KEY = Buffer.alloc(32, 7)
// Invented values in the shape of the real ones, put together here and cut into pieces in the file so that no scanner takes
// either for a leak.
const PLANTED = [
  `fnmcp_${'Zt7Kp2Qx9Lm4'}Rw8Nv3Bc6`, `sk-${'proj-Ab3De6Gh9Jk2Mn5Pq8'}`, `sk-${'ant-api03-Zz1Yy2Xx3Ww4'}`, `ghp_${'16C7e42F292c6912E7710c838347Ae178B4a'}`, `github_pat_${'11ABCDEFG0aBcDeFgHiJkL'}`,
  `AIza${'SyD3m0K3yV4lu3F0rT3stsOnly12345678'}`, `xai-${'qW3eR5tY7uI9oP1aS2dF4'}`, `xoxb-${'1234567890-abcdefGHIJ'}`, `AKIA${'IOSFODNN7EXAMPLE'}`, `eyJ${'hbGciOiJIUzI1NiJ9'}.eyJzdWIiOiIxMjM0In0.${'dBjftJeZ4CVPmB92K27u'}`,
]
const PIECES = /(?<=fnmcp_|sk-|ghp_|github_pat_|AIza|xai-|xoxb-|AKIA|eyJ|-----BEGIN )/u

const SECRET_LINES = [
  ...PLANTED.flatMap((secret) => [secret, `Fehler (${secret})`, `{"x":"${secret}"}`, `a\n${secret}\nb`, `url?x=${secret}&y=1`, `„${secret}“`, `'${secret}'`]),
  'Authorization: Bearer abc.DEF-123_xyz', 'authorization=Basic dXNlcjpwYXNzd29ydA==', 'Cookie: sid=9f8e7d6c5b; other=1', 'Set-Cookie: fanotes_session=Q1w2E3r4T5; Path=/',
  '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nhkiG9w0BAQ\n-----END PRIVATE KEY-----', '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk', String.raw`"pem":"-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIIr\n-----END EC PRIVATE KEY-----"`,
  'Schlüssel: Abcd-1234'.normalize('NFD'), 'WIEDERHERSTELLUNGSSCHLÜSSEL: ABCD-EFGH-1234'.normalize('NFD'), 'Müller sagt: Passwort = Grün-2026'.normalize('NFD'),
  'http://anna:Sommer2026@192.168.1.4:4096/v1', 'https://fanotes.example/share/0123456789abcdef0123456789abcdef#k=Zz9Yy8Xx7Ww6', 'https://fanotes.example/api/v1/share/0123456789abcdef0123456789abcdef/files/1', 'fanotes://share/0123456789abcdef0123456789abcdef',
  'https://x.example/cb?code=4/0AX4XfWh&state=1', 'https://x.example/v1?api_key=abcd1234', 'password: hunter2', 'PASSWORT: hunter2', 'Passwort ist hunter2!', '{"apiKey":"abcd-1234"}', String.raw`{\"password\":\"hunter2x\"}`, 'ownerKey=0a1b2c3d4e5f60718293a4b5c6d7e8f9',
  'OPENAI_API_KEY=plainlooking1', 'the key abcDEF123456ghiJKL789 was refused', 'Wiederherstellungscode: ABCD-EFGH-1234', 'WIEDERHERSTELLUNGSSCHLÜSSEL: ABCD-EFGH-1234', 'Schlüssel abcDEF123456ghiJKL789',
]
const PLAIN_LINES = [
  'Der Schlüssel zum Erfolg ist Übung.', 'Zürich/Übung.fanote ist da'.normalize('NFD'), 'Das Passwort fehlt.', 'token: missing', 'Aufgabe 3: f(x) = 2x + 1', 'Mathe/Analysis.fanote, 48213 Bytes, 2026-12-21', 'https://de.wikipedia.org/wiki/Schl%C3%BCssel', 'key: value', 'maxTokens 4096',
  '3f2a91c07be4d5e6', 'Zeile 1\nZeile 2\tTab', 'Zeile\r\nzwei', 'a\u202eb\u200bc\u0007', `Text${String.fromCodePoint(0xe0041, 0xe0042)}`, `Stift ${String.fromCodePoint(0x1f58a)} und \ud800 allein`, `${PLANTED[1].slice(0, 9)}\u200b${PLANTED[1].slice(9)}`, 'pass\u00adword: hunter2', '',
]
const NAME_LINES = [
  '„Geheimplan“ wurde nicht hochgeladen: „Zürich Ferien“ fehlt', 'Konflikt bei „Der "Geheimplan" von Lena“', '„Der “Geheimplan” von Lena“ fehlt', '„Der “Geheimplan“ von Lena“ fehlt', '„Der "Geheimplan" von Lena“ und „Ämter“ fehlen',
  "ENOENT: no such file or directory, open '/home/lena/Zürich Ferien/Geheimplan.md'", "can't open 'Lena's Geheimplan.md'", 'Unexpected token \'G\', "Geheimplan "... is not valid JSON', 'Datei Zürich Ferien/Geheimplan.fanote fehlt', 'Datei Lena Geheimplan.md fehlt',
  'C:\\Users\\Lena\\Geheimplan.md gesperrt', '\\\\nas\\Lena\\Geheimplan', '~/Geheimplan/Lena', 'Vault /home/lena/Meine Notizen/Geheimplan nicht erreichbar', 'Freigabe „Geheimplan',
  'anna.müller@geheimplan.example schreibt'.normalize('NFD'), '„Lena Ämter“ fehlt in Zürich/Ämter.md'.normalize('NFD'),
  'lena@geheimplan.example schreibt an http://geheimplan.local/Lena?x=Ämter von 192.168.1.17:8080 und [fe80::1]:80', '«Geheimplan» und ‚Lena‘ und `Ämter`', 'Geheimplan/Lena/Ämter', '“Conflict” in “Mathe/Analysis.md”', 'lena@ämter.example', '2001:db8:0:1:2:3:4:5 nicht erreichbar',
  '„Mathe/Analysis.md“ fehlt', 'sync.done', 'Geheimplan.md', 'HTTP 503 nach 3 Versuchen', '3/4 fertig, 12 km/h, n/a', 'Konflikt bei „{p1}“: die lokale Fassung liegt jetzt unter „{p2}“.', 'x'.repeat(50).concat(' ').repeat(20),
]
/** What stands in memory, and how it can come out. */
const HELD = ['Gänse/füßchen "42" & mehr', 'abc', 'Kiste 47', 'ΟΔΟΣ ΑΘΗΝΑΣ', 'q7Rt-Zz9Yy8Xx7Ww6_Vv5Uu4', 'abcdefgh', 'efghijkl']
const HELD_LINES = HELD.flatMap((secret) => [secret, JSON.stringify(secret), encodeURIComponent(secret), encodeURI(secret), Buffer.from(secret).toString('hex').toUpperCase(), secret.normalize('NFD'), ...['', 'a', 'ab'].map((before) => Buffer.from(`${before}${secret}${before}`).toString('base64')), Buffer.from(`ab${secret}z`).toString('base64url'), secret.toUpperCase(), secret.toLowerCase()].map((spelling) => `x ${spelling} y`)).concat('1 abcdefghijkl 2', 'İİ KISTE 47 ende', 'abc bleibt')
const VALUES = [
  { apiKey: 'plain', nested: [{ password: 'hunter2', list: { refreshToken: ['aaaa', { inner: 'bbbb' }] } }], maxTokens: 4096, hasPassword: true, secret: '', note: `mit ${PLANTED[3]}`, [PLANTED[6]]: 1, cookie: { deep: { deeper: ['cccc', 1, true, null] } }, k: 'x', kind: 'Text\u202e' },
  [[[[[[[[[[[[[['zu tief']]]]]]]]]]]]]], 'token: abcd1234', 3.5, null,
]
const KEYS = ['Schlüssel'.normalize('NFD'), 'apiKey', 'API_KEY', 'x-api-key', 'ownerKey', 'passwords', 'k', 'clientSecret', 'accessToken', 'Passwort', 'vaultKey', 'key', 'keyboard', 'monkey', 'path', 'title', 'author', 'ok', 'kind', 'passed']
const PATHS = ['Mathe/Analysis.fanote', '/Mathe/Analysis.fanote', './Mathe\\Analysis.fanote', 'Zu\u0308rich.md', 'Zürich.md', '', '.hidden/x.md']
const EVENTS = [
  { level: 'info', area: 'app', event: 'start', d: { version: '2026.12.2', platform: 'android', first: true } },
  { level: 'warn', area: 'sync', event: 'conflict', note: 'Mathe/Analysis.fanote', d: { word: 'was-empty', count: 3, list: ['Ordner/Geheimplan.md', 4, true], 'bad key': 1, none: '' } },
  { level: 'info', area: 'save', event: 'done', note: 'Zu\u0308rich.md', ms: 12.345, bytes: 48213 },
  { level: 'info', area: 'sync', event: 'round', ms: 912.6, code: 'http-503' }, { level: 'error', area: 'disk', event: 'full', code: 'not a code' },
  { level: 'info', area: 'nowhere', event: 'done' }, { level: 'info', area: 'app', event: 'Not a word' }, { level: 'info', area: 'app', event: 'long', d: Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`d${index}`, 'wort '.repeat(80)])) },
]

const linesOf = () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-vectors-'))
  try {
    fs.mkdirSync(auditFolder(profile))
    fs.writeFileSync(keyFile(profile), KEY.toString('hex'))
    const journal = createJournal({ userData: () => profile, now: () => 1_766_400_000_000, setTimer: () => 0, clearTimer() {} })
    journal.open()
    const lines = EVENTS.map(({ level, area, event, ...fields }) => {
      journal.record(level, area, event, fields)
      journal.flushSync()
      const all = fs.readdirSync(journalFolder(profile)).flatMap((name) => fs.readFileSync(path.join(journalFolder(profile), name), 'utf8').split('\n').filter(Boolean))
      return all.at(-1)?.replace(/"s":"[0-9a-f]{8}"/u, '"s":"*"') ?? null
    })
    journal.close({ write: false })
    // One that writes nothing: null instead of the line before.
    return lines.map((line, index) => (index && line === lines[index - 1] ? null : line))
  } finally { fs.rmSync(profile, { recursive: true, force: true }) }
}

const answers = () => {
  const pseudonyms = createPseudonyms(KEY)
  const own = createRedactor({ pseudonyms })
  const nameless = createRedactor()
  const holding = createRedactor({ pseudonyms, secrets: () => HELD })
  const cases = (lines, run) => lines.map((line) => ({ in: line.split(PIECES), out: run(line) }))
  return {
    key: KEY.toString('hex'), held: HELD,
    text: cases([...SECRET_LINES, ...PLAIN_LINES, ...NAME_LINES], (line) => own.text(line)),
    log: cases([...SECRET_LINES, ...PLAIN_LINES, ...NAME_LINES], (line) => own.log(line)),
    logWithoutNames: cases(NAME_LINES, (line) => nameless.log(line)),
    textWithHeld: cases(HELD_LINES, (line) => holding.text(line)),
    value: VALUES.map((value) => ({ in: JSON.stringify(value).split(PIECES), out: JSON.stringify(own.value(value)) })),
    hasSecret: cases([...SECRET_LINES, ...PLAIN_LINES], (line) => hasSecret(own.text, line)),
    secretKey: KEYS.map((name) => ({ in: [name], out: isSecretKey(name) })),
    note: PATHS.map((name) => ({ in: [name], out: pseudonyms.note(name) })), name: PATHS.map((name) => ({ in: [name], out: pseudonyms.text(name) })),
    lines: EVENTS.map((event, index) => ({ event, out: lines[index] })),
  }
}
const lines = linesOf()

test('the answers the tablet is tested with are the ones given here', () => {
  const now = `${JSON.stringify(answers(), null, 1)}\n`
  if (process.env.FANOTES_WRITE_VECTORS === '1') fs.writeFileSync(FILE, now)
  assert.equal(now, fs.readFileSync(FILE, 'utf8').replace(/\r\n/gu, '\n'), 'see the top of this file')
})

test('no planted value stands in the file in one piece', () => {
  const text = fs.readFileSync(FILE, 'utf8')
  for (const secret of PLANTED) assert.ok(!text.includes(secret), secret.slice(0, 6))
})
