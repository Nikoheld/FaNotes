// Reads the note text of a shared .famd note with the same header rules as the desktop app
// (fanotes/electron/famdV2.mjs), Android (FamdV2.kt) and Kanti+ web (kanti-web/src/lib/famd.ts):
// only a real payload header cuts the note, a damaged header stays damaged and its payload never
// becomes note text, and prose that mentions the token stays text. The page never draws ink from
// the payload (the server sends it as note.ink), so this only has to cut the text and tell whether
// the embedded drawing is unreadable. Held to the shared fixtures by fanotes-site/share-famd.test.mjs.
(function (root) {
  const V1_TOKEN = 'fanotes-famd:v1'
  const V2_TOKEN = 'fanotes-famd:v2'
  const V1_SCHEMA = 'fanotes-famd-v1'
  const V2_SCHEMA = 'fanotes-famd-v2'
  const MAX_JSON_CHARS = 32 * 1024 * 1024

  const CRC = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let b = 0; b < 8; b += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    CRC[n] = c >>> 0
  }
  const crc32Hex = (text) => {
    const bytes = new TextEncoder().encode(text)
    let c = 0xffffffff
    for (let j = 0; j < bytes.length; j += 1) c = (CRC[(c ^ bytes[j]) & 255] ^ (c >>> 8)) >>> 0
    return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
  }

  // Where the payload starts: a port of the desktop rules (fanotes/electron/famdV2.mjs `lastHeader`,
  // `payloadCutIndexAny`, `isActiveV2`, `locateV2`), which Android mirrors. The fixtures in
  // android/core/src/test/resources/famd/shared/ hold all the readers to the same answers.
  const HEADER_OPENERS = { v1: /<!--\s*fanotes-famd:v1\b/uy, v2: /<!--\s*fanotes-famd:v2\b/uy };
  const HEADER_LINES = {
      v1: /^<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n/u,
      v2: /^<!--\s*fanotes-famd:v2\s+chars=(\d+)\s+crc=([0-9a-fA-F]{8})\s*-->\r?\n/u,
  };
  const HEADER_LINE_MAX = 1024;
  const BOM = 0xfeff;
  const SCHEMA_LINE = '{"schema":"fanotes-famd-v';
  const HEADER_PAYLOAD = 2;
  const HEADER_DAMAGED = 1;
  const MANGLED_LEAD_MAX = 8;
  /** Text follows the payload (an outside tool appended to it): only a payload that checks out still counts as one. */
  const payloadVouches = (version, json, crc) => {
      if (version === 'v2')
          return crc32Hex(json) === String(crc).toLowerCase();
      try {
          const parsed = JSON.parse(json);
          return Boolean(parsed) && parsed.schema === V1_SCHEMA;
      }
      catch {
          return false;
      }
  };
  /** Only ASCII whitespace and a byte order mark count as blank (the same explicit rule as desktop and Android). */
  const blankFrom = (source, from) => {
      for (let index = from; index < source.length; index += 1) {
          const code = source.charCodeAt(index);
          if (code === 32 || (code >= 9 && code <= 13) || code === BOM)
              continue;
          return false;
      }
      return true;
  };
  const startsLine = (source, at) => at === 0 || source[at - 1] === '\n' || (at === 1 && source.charCodeAt(0) === BOM);
  /** How a line-start opener relates to a payload: a payload (complete, cut short or damaged inside), a damaged header, or text. */
  const classifyOpener = (source, at, version) => {
      const head = source.slice(at, at + HEADER_LINE_MAX);
      const match = HEADER_LINES[version].exec(head);
      if (match) {
          const length = Number(match[1]);
          const jsonStart = at + match[0].length;
          if (Number.isSafeInteger(length) && length >= 2 && source[jsonStart] === '{') {
              const jsonEnd = jsonStart + length;
              const vouches = () => jsonEnd <= source.length && source[jsonEnd - 1] === '}' && payloadVouches(version, source.slice(jsonStart, jsonEnd), match[2]);
              if (jsonEnd > source.length || blankFrom(source, jsonEnd))
                  return { kind: HEADER_PAYLOAD, verify: vouches };
              const newline = source.indexOf('\n', jsonStart);
              if (newline < 0 || blankFrom(source, newline))
                  return { kind: HEADER_PAYLOAD, verify: vouches };
              if (vouches())
                  return { kind: HEADER_PAYLOAD, verify: () => true };
          }
      }
      const lineEnd = head.indexOf('\n');
      if (lineEnd < 0) {
          if (at + head.length === source.length)
              return { kind: HEADER_DAMAGED };
          return version === 'v2' && (head.includes('crc=') || head.includes('chars=')) ? { kind: HEADER_DAMAGED } : { kind: 0 };
      }
      const line = head.slice(0, lineEnd);
      if (version === 'v2' && (line.includes('crc=') || line.includes('chars=')))
          return { kind: HEADER_DAMAGED };
      return source.startsWith(SCHEMA_LINE, at + lineEnd + 1) || blankFrom(source, at + lineEnd + 1) ? { kind: HEADER_DAMAGED } : { kind: 0 };
  };
  const isAsciiAlnum = (code) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  /** The `chars=` of a mangled header line (`<!- …`, `!-- …`, NBSP in front), or -1 when the line is not one. */
  const mangledHeaderChars = (line, version) => {
      let lead = 0;
      while (lead < line.length && !isAsciiAlnum(line.charCodeAt(lead)))
          lead += 1;
      if (lead > MANGLED_LEAD_MAX)
          return -1;
      const match = new RegExp(`^fanotes-famd:${version}[ \\t]+chars=([0-9]+)([ \\t]+crc=[0-9a-fA-F]{8})?[ \\t]*(-->)?[ \\t\\r]*$`, 'u').exec(line.slice(lead));
      if (!match)
          return -1;
      const length = Number(match[1]);
      return Number.isSafeInteger(length) && length >= 2 ? length : -1;
  };
  /** A mangled header line directly followed by the payload it announces: the start of that line, or -1. */
  const mangledOpenerStart = (source, version) => {
      let at = source.lastIndexOf(`\n${SCHEMA_LINE}`);
      while (at >= 0) {
          const lineStart = source.lastIndexOf('\n', at - 1) + 1;
          if (at - lineStart <= HEADER_LINE_MAX) {
              const length = mangledHeaderChars(source.slice(lineStart, at), version);
              if (length >= 0) {
                  const jsonStart = at + 1;
                  const newline = source.indexOf('\n', jsonStart);
                  const lineEnd = newline < 0 ? source.length : newline;
                  const jsonEnd = jsonStart + length;
                  if (jsonEnd > source.length || jsonEnd === lineEnd || (jsonEnd === lineEnd - 1 && source[jsonEnd] === '\r'))
                      return lineStart;
              }
          }
          if (at === 0)
              break;
          at = source.lastIndexOf(`\n${SCHEMA_LINE}`, at - 1);
      }
      return -1;
  };
  /** A v2 header that lost the newline before it and whose payload checks out (length and CRC), or -1. */
  const midLineV2Start = (source) => {
      let at = source.lastIndexOf(V2_TOKEN);
      while (at >= 0) {
          const opener = /<!--\s*$/u.exec(source.slice(Math.max(0, at - 64), at));
          const openAt = opener ? at - opener[0].length : -1;
          if (openAt > 0 && source[openAt - 1] !== '\n') {
              const match = HEADER_LINES.v2.exec(source.slice(openAt, openAt + HEADER_LINE_MAX));
              const length = match ? Number(match[1]) : 0;
              const jsonStart = match ? openAt + match[0].length : 0;
              if (match && Number.isSafeInteger(length) && length >= 2 && jsonStart + length <= source.length && source[jsonStart] === '{'
                  && payloadVouches('v2', source.slice(jsonStart, jsonStart + length), match[2]))
                  return openAt;
          }
          if (at === 0)
              break;
          at = source.lastIndexOf(V2_TOKEN, at - 1);
      }
      return -1;
  };
  /** The `<!--` that opens this version's trailing header, or -1. Prose naming the token never counts. */
  const lastHeader = (source, version) => {
      const opener = HEADER_OPENERS[version];
      let damaged = -1;
      let at = source.lastIndexOf('<!--');
      while (at >= 0) {
          if (startsLine(source, at)) {
              opener.lastIndex = at;
              if (opener.test(source)) {
                  const found = classifyOpener(source, at, version);
                  if (found.kind === HEADER_PAYLOAD && (damaged < 0 || found.verify()))
                      return { at, get strength() { return found.verify() ? 2 : 1; } };
                  if (found.kind === HEADER_DAMAGED && damaged < 0)
                      damaged = at;
              }
          }
          if (at === 0)
              break;
          at = source.lastIndexOf('<!--', at - 1);
      }
      if (version === 'v2') {
          const midLine = midLineV2Start(source);
          if (midLine >= 0)
              return { at: midLine, strength: 2 };
      }
      return { at: damaged >= 0 ? damaged : mangledOpenerStart(source, version), strength: 0 };
  };
  const outranks = (a, b) => a.at >= 0 && b.at >= 0 && a.strength > b.strength;
  const cutBefore = (source, at) => (at > 0 && source[at - 1] === '\n' ? at - 1 : at);
  const payloadCutIndexAny = (source) => {
      const v1 = lastHeader(source, 'v1');
      const v2 = lastHeader(source, 'v2');
      const winner = outranks(v1, v2) ? v1 : outranks(v2, v1) ? v2 : { at: Math.max(v1.at, v2.at) };
      return winner.at < 0 ? -1 : cutBefore(source, winner.at);
  };
  /** A damaged `<!-- fanotes-famd:vN` opener in the middle of a line, as the index of the token, or -1. */
  const lastOpenerToken = (source, token) => {
      let at = source.lastIndexOf(token);
      while (at >= 0) {
          const opener = /<!--\s*$/u.exec(source.slice(Math.max(0, at - 64), at));
          const openAt = opener ? at - opener[0].length : -1;
          if (openAt > 0 && source[openAt - 1] !== '\n')
              return at;
          if (at === 0)
              break;
          at = source.lastIndexOf(token, at - 1);
      }
      return -1;
  };
  const markerRank = (source) => {
      const h1 = lastHeader(source, 'v1');
      const h2 = lastHeader(source, 'v2');
      const v1 = outranks(h2, h1) ? -1 : h1.at;
      const v2 = outranks(h1, h2) ? -1 : h2.at;
      if (v1 >= 0 || v2 >= 0)
          return { v1, v2 };
      return { v1: lastOpenerToken(source, V1_TOKEN), v2: lastOpenerToken(source, V2_TOKEN) };
  };
  const isActiveV2 = (source) => {
      const rank = markerRank(source);
      return rank.v2 >= 0 && rank.v2 > rank.v1;
  };
  const locateV2 = (source) => {
      let start = lastHeader(source, 'v2').at;
      if (start < 0) {
          if (lastHeader(source, 'v1').at >= 0)
              return null;
          const tokenAt = lastOpenerToken(source, V2_TOKEN);
          if (tokenAt < 0)
              return null;
          start = source.lastIndexOf('<!--', tokenAt);
          if (start < 0)
              throw new Error('truncated v2 header');
      }
      const m = HEADER_LINES.v2.exec(source.slice(start, start + HEADER_LINE_MAX));
      if (!m)
          throw new Error('truncated v2 header');
      const length = Number(m[1]);
      if (!Number.isSafeInteger(length) || length < 2 || length > MAX_JSON_CHARS)
          throw new Error('bad v2 length');
      return { jsonStart: start + m[0].length, length, crc: m[2].toLowerCase() };
  };
  const isSidecarJson = (text) => {
      const t = text.trim();
      if (t.charAt(0) !== '{' || !t.includes(V1_SCHEMA))
          return false;
      try {
          return JSON.parse(t).schema === V1_SCHEMA;
      }
      catch {
          return false;
      }
  };
  /** The markdown of a handwriting note without its embedded drawing payload. */
  const stripPayload = (source) => {
      if (typeof source !== 'string' || !source)
          return '';
      let text = source;
      // A plain note has neither marker. Only a real trailing payload cuts; user text never does.
      const cut = text.includes('fanotes-famd:') ? payloadCutIndexAny(text) : -1;
      if (cut >= 0)
          text = text.slice(0, cut);
      text = text.trimEnd();
      if (isSidecarJson(text))
          return '';
      if (text.endsWith('}')) {
          // The legacy sidecar is the last JSON object that starts a line; earlier prose lines may start with `{` too.
          let from = text.length;
          for (let tries = 0; tries < 64; tries += 1) {
              const at = text.lastIndexOf('\n{', from - 1);
              if (at < 0)
                  break;
              if (isSidecarJson(text.slice(at + 1)))
                  return text.slice(0, at).replace(/\s+$/u, '');
              from = at;
          }
      }
      return text;
  };

  /** The note text without its payload, and whether the embedded drawing is unreadable (header or payload damaged). */
  const readFamd = (source) => {
    if (typeof source !== 'string' || !source) return { markdown: '', damaged: false }
    const markdown = stripPayload(source)
    if (isActiveV2(source)) {
      try {
        const at = locateV2(source)
        if (!at) throw new Error('truncated v2 header')
        if (at.jsonStart + at.length > source.length) throw new Error('truncated v2 payload')
        const json = source.slice(at.jsonStart, at.jsonStart + at.length)
        if (crc32Hex(json) !== at.crc) throw new Error('v2 checksum mismatch')
        const parsed = JSON.parse(json)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schema !== V2_SCHEMA) throw new Error('v2 schema')
        return { markdown, damaged: false }
      } catch (error) {
        return { markdown, damaged: true }
      }
    }
    const headerAt = source.includes(V1_TOKEN) ? lastHeader(source, 'v1').at : -1
    if (headerAt < 0) return { markdown, damaged: false }
    const m = HEADER_LINES.v1.exec(source.slice(headerAt, headerAt + HEADER_LINE_MAX))
    if (!m) return { markdown, damaged: true }
    const length = Number(m[1])
    if (!Number.isSafeInteger(length) || length < 2 || length > MAX_JSON_CHARS) return { markdown, damaged: true }
    const start = headerAt + m[0].length
    const raw = source.slice(start, start + length)
    if (raw.length !== length) return { markdown, damaged: true }
    try {
      const parsed = JSON.parse(raw)
      const ok = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (parsed.schema === V1_SCHEMA || parsed.schema === V2_SCHEMA)
      return { markdown, damaged: !ok }
    } catch (error) { return { markdown, damaged: true } }
  }

  const api = { readFamd, stripPayload }
  root.FANOTES_SHARE_FAMD = api
})(typeof window !== 'undefined' ? window : globalThis)
