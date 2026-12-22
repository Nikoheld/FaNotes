'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createHash } = require('node:crypto')
const { createRedactor, hasSecret, isSecretKey } = require('./redact.cjs')
const { createPseudonyms } = require('./pseudonyms.cjs')

const pseudonyms = createPseudonyms(Buffer.alloc(32, 7))
const redactor = createRedactor({ pseudonyms, appRoots: [__dirname] })
const hex = (text) => Buffer.from(text).toString('hex')

// Invented values in the shape of the real ones, put together here so that no scanner takes this file for a leak.
const PLANTED = {
  mcp: `fnmcp_${'Zt7Kp2Qx9Lm4'}Rw8Nv3Bc6`,
  openai: `sk-${'proj-Ab3De6Gh9Jk2Mn5Pq8'}`,
  anthropic: `sk-${'ant-api03-Zz1Yy2Xx3Ww4'}`,
  github: `ghp_${'16C7e42F292c6912E7710c838347Ae178B4a'}`,
  githubNew: `github_pat_${'11ABCDEFG0aBcDeFgHiJkL'}`,
  google: `AIza${'SyD3m0K3yV4lu3F0rT3stsOnly12345678'}`,
  xai: `xai-${'qW3eR5tY7uI9oP1aS2dF4'}`,
  slack: `xoxb-${'1234567890-abcdefGHIJ'}`,
  aws: `AKIA${'IOSFODNN7EXAMPLE'}`,
  jwt: `eyJ${'hbGciOiJIUzI1NiJ9'}.eyJzdWIiOiIxMjM0In0.${'dBjftJeZ4CVPmB92K27u'}`,
}

test('every known kind of key disappears, wherever it stands', () => {
  for (const [kind, secret] of Object.entries(PLANTED)) {
    for (const line of [secret, `Fehler (${secret})`, `{"x":"${secret}"}`, `a\n${secret}\nb`, `url?x=${secret}&y=1`, `„${secret}“`, `'${secret}'`]) {
      for (const out of [redactor.text(line), redactor.log(line)]) assert.ok(!out.includes(secret) && !out.includes(secret.slice(-10)), `${kind}: ${out}`)
    }
  }
})

test('headers, PEM blocks, addresses with a password and share links', () => {
  const cases = [
    ['Authorization: Bearer abc.DEF-123_xyz', 'abc.DEF'],
    ['authorization=Basic dXNlcjpwYXNzd29ydA==', 'dXNlcjpw'],
    ['Cookie: sid=9f8e7d6c5b; other=1', '9f8e7d'],
    ['Set-Cookie: fanotes_session=Q1w2E3r4T5; Path=/', 'Q1w2E3'],
    [`-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nhkiG9w0BAQ\n-----END PRIVATE KEY-----`, 'MIIEvQ'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk', 'b3Blbn'],
    [String.raw`"pem":"-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIIr\n-----END EC PRIVATE KEY-----"`, 'MHcCAQ'],
    ['http://anna:Sommer2026@192.168.1.4:4096/v1', 'Sommer2026'],
    ['https://fanotes.example/share/0123456789abcdef0123456789abcdef#k=Zz9Yy8Xx7Ww6', 'Zz9Yy8'],
    ['https://fanotes.example/share/0123456789abcdef0123456789abcdef#k=Zz9Yy8Xx7Ww6', '0123456789abcdef'],
    ['https://fanotes.example/api/v1/share/0123456789abcdef0123456789abcdef/files/1', '0123456789abcdef'],
    ['fanotes://share/0123456789abcdef0123456789abcdef', '0123456789abcdef'],
    ['https://x.example/cb?code=4/0AX4XfWh&state=1', '0AX4XfWh'],
    ['https://x.example/v1?api_key=abcd1234', 'abcd1234'],
    ['password: hunter2', 'hunter2'],
    ['Passwort ist hunter2!', 'hunter2'],
    ['{"apiKey":"abcd-1234"}', 'abcd-1234'],
    [String.raw`{\"password\":\"hunter2x\"}`, 'hunter2x'],
    ['ownerKey=0a1b2c3d4e5f60718293a4b5c6d7e8f9', '0a1b2c3d'],
    ['OPENAI_API_KEY=plainlooking1', 'plainlooking1'],
    ['the key abcDEF123456ghiJKL789 was refused', 'abcDEF123456'],
    ['Wiederherstellungscode: ABCD-EFGH-1234', 'ABCD-EFGH'],
  ]
  for (const [line, secret] of cases) for (const out of [redactor.text(line), redactor.log(line)]) assert.ok(!out.includes(secret), `${line} -> ${out}`)
})

test('ordinary content stays readable', () => {
  for (const line of [
    'Der Schlüssel zum Erfolg ist Übung.', 'Das Passwort fehlt.', 'token: missing', 'Aufgabe 3: f(x) = 2x + 1',
    'Mathe/Analysis.fanote, 48213 Bytes, 2026-12-21', 'https://de.wikipedia.org/wiki/Schl%C3%BCssel', 'key: value', 'maxTokens 4096',
    '3f2a91c07be4d5e6', 'Zeile 1\nZeile 2\tTab',
  ]) assert.equal(redactor.text(line), line)
})

test('secrets held in memory are found in every spelling', () => {
  const secret = 'Gänse/füßchen "42" & mehr'
  let held = [secret, '', undefined, 'abc']
  const live = createRedactor({ secrets: () => held, pseudonyms })
  const spellings = [secret, JSON.stringify(secret), encodeURIComponent(secret), encodeURIComponent(encodeURIComponent(secret)), hex(secret), hex(secret).toUpperCase(), secret.normalize('NFD')]
  for (const before of ['', 'a', 'ab']) {
    const wrapped = Buffer.from(`${before}${secret}${before}`)
    spellings.push(wrapped.toString('base64'), wrapped.toString('base64url'))
  }
  const core = Buffer.from(secret).toString('base64').slice(4, 24)
  for (const spelling of spellings) {
    const out = live.text(`x ${spelling} y`)
    assert.ok(!out.includes('füßchen') && !out.includes(core) && out.includes('[secret]'), `${spelling} -> ${out}`)
  }
  assert.equal(live.text('abc bleibt'), 'abc bleibt', 'a value of three letters would blank out words')
  held = ['anderes Geheimnis']
  assert.ok(!live.text('das andere Geheimnis: anderes Geheimnis').includes('anderes Geheimnis'), 'a changed secret counts at once')
  assert.equal(createRedactor({ secrets: () => { throw new Error('locked') } }).text('irgendwas'), '[secret]', 'unknown secrets: nothing goes out')
})

test('hidden characters are shown and cannot split a secret', () => {
  assert.equal(redactor.text('a\u202eb\u200bc\u0007'), 'a\\u{202e}b\\u{200b}c\\u{7}')
  assert.equal(redactor.text(`Text${String.fromCodePoint(0xe0041, 0xe0042)}`), 'Text\\u{e0041}\\u{e0042}')
  const split = `${PLANTED.openai.slice(0, 9)}\u200b${PLANTED.openai.slice(9)}`
  const out = redactor.text(split)
  assert.ok(!out.includes(PLANTED.openai.slice(9)) && !out.includes(PLANTED.openai.slice(3, 9)), out)
  assert.equal(redactor.text('Zeile\r\nzwei'), 'Zeile\nzwei')
})

test('value(): secret names lose their value at every depth, numbers and switches stay', () => {
  const loop = { name: 'x' }
  loop.self = loop
  const out = redactor.value({
    apiKey: 'plain', nested: [{ password: 'hunter2', list: { refreshToken: ['aaaa', { inner: 'bbbb' }] } }], maxTokens: 4096, hasPassword: true, secret: '',
    note: `mit ${PLANTED.github}`, [PLANTED.xai]: 1, bytes: Buffer.from('geheim'), when: new Date(0), map: new Map([['cookie', 'cccc']]), loop, fn: () => 1, nan: Number.NaN,
    __proto__: null,
  })
  const text = JSON.stringify(out)
  for (const bad of ['plain', 'hunter2', 'aaaa', 'bbbb', 'cccc', 'geheim', PLANTED.github, PLANTED.xai]) assert.ok(!text.includes(bad), `${bad} in ${text}`)
  assert.equal(out.maxTokens, 4096)
  assert.equal(out.hasPassword, true)
  assert.equal(out.secret, '')
  assert.equal(out.bytes, '[6 bytes]')
  assert.equal(out.loop.self, '…')
  assert.equal(JSON.stringify(redactor.value(JSON.parse('{"__proto__":{"polluted":1}}'))), '{"__proto__":{"polluted":1}}')
  assert.equal({}.polluted, undefined)
  for (const key of ['apiKey', 'API_KEY', 'x-api-key', 'ownerKey', 'passwords', 'k', 'clientSecret', 'accessToken', 'Passwort', 'vaultKey', 'key']) assert.ok(isSecretKey(key), key)
  for (const key of ['keyboard', 'monkey', 'path', 'title', 'author', 'ok', 'kind', 'passed']) assert.ok(!isSecretKey(key), key)
})

const NAMES = ['Geheimplan', 'Zürich Ferien', 'Ämter', 'Lena']
test('log(): no name, path, quoted part or address stays', () => {
  const lines = [
    '„Geheimplan“ wurde nicht hochgeladen: „Zürich Ferien“ fehlt',
    'Konflikt bei „Der "Geheimplan" von Lena“',
    '„Der “Geheimplan” von Lena“ fehlt',
    '„Der “Geheimplan“ von Lena“ fehlt',
    '„Der "Geheimplan" von Lena“ und „Ämter“ fehlen',
    "ENOENT: no such file or directory, open '/home/lena/Zürich Ferien/Geheimplan.md'",
    "can't open 'Lena's Geheimplan.md'",
    "Unexpected token 'G', \"Geheimplan \"... is not valid JSON",
    'Datei Zürich Ferien/Geheimplan.fanote fehlt',
    'Datei Lena Geheimplan.md fehlt',
    'C:\\Users\\Lena\\Geheimplan.md gesperrt',
    '\\\\nas\\Lena\\Geheimplan',
    '~/Geheimplan/Lena',
    'Vault /home/lena/Meine Notizen/Geheimplan nicht erreichbar',
    'Freigabe „Geheimplan',
    'lena@geheimplan.example schreibt an http://geheimplan.local/Lena?x=Ämter von 192.168.1.17:8080 und [fe80::1]:80',
    '«Geheimplan» und ‚Lena‘ und `Ämter`',
    'Geheimplan/Lena/Ämter',
  ]
  for (const line of lines) {
    const out = redactor.log(line)
    for (const name of [...NAMES, 'lena', '192.168', 'fe80', 'Notizen', 'nas']) assert.ok(!out.toLowerCase().includes(name.toLowerCase()), `${line} -> ${out}`)
  }
  assert.equal(redactor.log('„Mathe/Analysis.md“ fehlt'), `${pseudonyms.note('Mathe/Analysis.md')} fehlt`)
  assert.equal(redactor.log('sync.done'), 'sync.done')
  assert.equal(redactor.log('HTTP 503 nach 3 Versuchen'), 'HTTP 503 nach 3 Versuchen')
  assert.equal(redactor.log('x'.repeat(50).concat(' ').repeat(20), 100).length, 100)
})

test('error(): class, code and places of the program, never the message', () => {
  const failure = Object.assign(new TypeError(`Geheimplan: ${PLANTED.openai}\n    at Lena (${__dirname}/Geheimplan.js:1:1)`), { code: 'ENOENT', syscall: 'open', path: '/home/lena/Geheimplan.md' })
  const out = redactor.error(failure)
  assert.equal(out.type, 'TypeError')
  assert.equal(out.code, 'ENOENT')
  assert.equal(out.syscall, 'open')
  assert.match(out.at[0], /^redact\.test\.cjs:\d+/u)
  const text = JSON.stringify(out)
  for (const bad of ['Geheimplan', 'Lena', 'lena', PLANTED.openai, 'home']) assert.ok(!text.includes(bad), text)
  assert.equal(redactor.error(new TypeError("Cannot read properties of undefined (reading 'length')")).msg, "Cannot read properties of undefined (reading 'length')")
  for (const odd of [undefined, null, 'Geheimplan', 42, { message: 'Geheimplan', name: 'Lena', code: 'Lena geheim', syscall: 'Lena/x' }, Object.create({ get stack() { throw new Error('no') } })]) {
    assert.ok(!/Geheimplan|Lena/u.test(JSON.stringify(redactor.error(odd))))
  }
})

test('hostile input does not hang the patterns', () => {
  // CPU time, so that a busy machine does not fail this.
  const from = process.cpuUsage()
  for (const bad of ['a'.repeat(200_000), '"'.repeat(100_000), 'key '.repeat(50_000), '/a'.repeat(100_000), 'password'.repeat(20_000), 'a.'.repeat(100_000), 'https://'.repeat(20_000), 'token: '.repeat(20_000), '\u200b'.repeat(100_000), 'eyJ'.repeat(50_000)]) {
    redactor.text(bad)
    redactor.log(bad)
  }
  redactor.error({ name: 'Error', message: 'x', stack: `at ${' '.repeat(1_000_000)}` })
  const used = process.cpuUsage(from)
  const ms = Math.round((used.user + used.system) / 1000)
  assert.ok(ms < 5000, `${ms} ms`)
})

test('a very long text is cut without leaving half a secret', () => {
  const held = 'Schrauben Kiste 4711 Morgenrot'
  const live = createRedactor({ secrets: () => [held], pseudonyms })
  for (const length of [1_000_000, 1_016_384]) {
    for (const before of [3, 12, held.length - 2]) {
      const out = live.text(`${'wort '.repeat(210_000).slice(0, length - before)}${held}${' ende'.repeat(20_000)}`)
      assert.ok(out.length <= 1_000_000 && !/Schr|Kiste|4711/u.test(out), out.slice(-60))
    }
  }
})

test('hasSecret: looks at all of a long text, and at every seam', () => {
  const clean = createRedactor({ secrets: () => [] }).text
  for (const before of [0, 899_990, 949_990, 1_100_000, 1_849_995]) assert.equal(hasSecret(clean, `${'wort '.repeat(before / 5)}\nPasswort: Sommer-2026-Haus\n${'ende '.repeat(20_000)}`), true, String(before))
  assert.equal(hasSecret(clean, 'wort '.repeat(400_000)), false)
  // What is blanked already is not counted again.
  assert.equal(hasSecret(clean, clean('Passwort: Sommer-2026-Haus')), false)
})

const shareSecrets = (count) => Array.from({ length: count * 2 }, (_, index) => createHash('sha256').update(`share ${index}`).digest('base64url'))

test('hundreds of shares: every spelling of every key is found, in any case and side by side', () => {
  const held = shareSecrets(200)
  const live = createRedactor({ secrets: () => held, pseudonyms })
  for (const secret of [held[0], held[199], held[399]]) {
    const bytes = Buffer.from(secret)
    const spellings = [secret, `#k=${secret}`, secret.toUpperCase(), secret.toLowerCase(), hex(secret), hex(secret).toUpperCase(), ...['', 'a', 'ab'].flatMap((before) => [Buffer.concat([Buffer.from(before), bytes, Buffer.from('zz')]).toString('base64'), Buffer.concat([Buffer.from(before), bytes]).toString('base64url')])]
    for (const spelling of spellings) {
      const out = live.text(`Datei ${spelling} hier`)
      assert.ok(out.startsWith('Datei ') && out.endsWith(' hier') && out.includes('[secret]') && !out.includes(spelling.slice(4, 24)), out)
    }
  }
  assert.equal(live.text(`${held[1]}${held[2]} ${held[3].slice(0, 20)}${held[4]}`).includes(held[4].slice(5, 20)), false)
  const overlapping = createRedactor({ secrets: () => ['abcdefgh', 'efghijkl', 'cdef'] })
  assert.equal(overlapping.text('1 abcdefghijkl 2'), '1 [secret] 2')
  const letters = createRedactor({ secrets: () => ['ΟΔΟΣ ΑΘΗΝΑΣ', 'İstanbul-Straße', 'Kiste 47'] })
  for (const text of ['İİ οδος αθηνας', 'ΟΔΟΣ ΑΘΗΝΑΣ1', 'x İstanbul-Straße', 'KISTE 47']) assert.ok(letters.text(text).includes('[secret]'), text)
  assert.equal(letters.text('İİ KISTE 47 ende'), 'İİ [secret] ende', 'letters that grow in lower case shift nothing')
})

test('200 shares cost no pause: the first text, a later one, and the one after a new share', () => {
  // CPU time, so that a busy machine does not fail this. Windows counts it in steps of 16 ms and adds the threads of the engine:
  // the best of five rounds counts. What is really slow is slow in each of them.
  const cpu = (run) => { const from = process.cpuUsage(); run(); const used = process.cpuUsage(from); return (used.user + used.system) / 1000 }
  createRedactor({ secrets: () => shareSecrets(20), pseudonyms }).text('warm up')
  const rounds = Array.from({ length: 5 }, () => {
    let held = shareSecrets(200)
    const live = createRedactor({ secrets: () => held, pseudonyms })
    const first = cpu(() => live.text('write-file'))
    const later = cpu(() => { for (let index = 0; index < 200; index += 1) live.text('„{p1}“ wurde nicht hochgeladen: {c1}') }) / 200
    held = [...held, 'ein ganz neuer Schlüssel']
    const changed = cpu(() => live.text('write-file'))
    assert.ok(!live.text('ein ganz neuer Schlüssel').includes('neuer'))
    return { first, later, changed }
  })
  const [first, later, changed] = ['first', 'later', 'changed'].map((key) => Math.min(...rounds.map((round) => round[key])))
  assert.ok(first < 60 && later < 1 && changed < 20, `first ${first} ms, later ${later} ms, after a new share ${changed} ms`)
})
