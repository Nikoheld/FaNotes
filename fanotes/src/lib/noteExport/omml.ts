// LaTeX math -> Office Math Markup Language (OMML), so Word and LibreOffice show real, editable equations.
// It covers the constructs notes use (fractions, scripts, roots, Greek, operators, big operators with limits,
// \left \right, \text, accents, matrices and cases). Anything it does not know is kept as literal LaTeX text,
// and a formula that cannot be parsed at all becomes one linear run, so conversion never throws.

export const M_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math'

type Style = 'p' | 'b' | 'bi' | 'nor' | 'i'
type Nodes = N[]
type N =
  | { t: 'ch'; s: string; sty?: Style }
  | { t: 'frac'; n: Nodes; d: Nodes; bar: boolean }
  | { t: 'script'; base: Nodes; sub?: Nodes; sup?: Nodes }
  | { t: 'rad'; deg?: Nodes; e: Nodes }
  | { t: 'delim'; l: string; r: string; e: Nodes }
  | { t: 'nary'; chr: string; sub?: Nodes; sup?: Nodes; e: Nodes }
  | { t: 'limfn'; name: string; sub?: Nodes; sup?: Nodes }
  | { t: 'matrix'; rows: Nodes[][] }
  | { t: 'eqarr'; rows: Nodes[] }
  | { t: 'acc'; chr: string; e: Nodes }
  | { t: 'bar'; e: Nodes; pos: 'top' | 'bot' }
  | { t: 'group'; e: Nodes }
  /** A new line outside an environment, or (`cell`) the next column of `cases`. */
  | { t: 'br'; cell?: boolean }

const esc = (value: string) => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;')

const GREEK: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ',
  sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
}

const SYMBOLS: Record<string, string> = {
  cdot: '⋅', times: '×', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘', bullet: '∙', ltimes: '⋉', rtimes: '⋊',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
  ll: '≪', gg: '≫', prec: '≺', succ: '≻', preceq: '⪯', succeq: '⪰', doteq: '≐',
  infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', nexists: '∄', in: '∈', notin: '∉', ni: '∋',
  subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇', nsubseteq: '⊈', cup: '∪', cap: '∩', setminus: '∖', emptyset: '∅', varnothing: '∅',
  to: '→', rightarrow: '→', leftarrow: '←', gets: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', Leftrightarrow: '⇔', iff: '⇔',
  implies: '⇒', mapsto: '↦', uparrow: '↑', downarrow: '↓', longrightarrow: '⟶', longleftarrow: '⟵', Longrightarrow: '⟹', hookrightarrow: '↪',
  ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', angle: '∠', perp: '⊥', parallel: '∥', mid: '∣', degree: '°',
  neg: '¬', lnot: '¬', land: '∧', wedge: '∧', lor: '∨', vee: '∨', oplus: '⊕', otimes: '⊗', odot: '⊙', top: '⊤', bot: '⊥', vdash: '⊢', models: '⊨',
  prime: '′', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ', wp: '℘', imath: 'ı', jmath: 'ȷ', therefore: '∴', because: '∵',
  langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrace: '{', rbrace: '}', lbrack: '[', rbrack: ']', vert: '|', Vert: '‖',
  triangle: '△', square: '□', checkmark: '✓', dag: '†', ddag: '‡', S: '§', P: '¶', copyright: '©',
}

const ESCAPED = new Set(['{', '}', '%', '$', '&', '#', '_', '|'])
const SPACES: Record<string, string> = { ',': ' ', ';': ' ', ':': ' ', ' ': ' ', quad: ' ', qquad: '  ', '!': '' }

const NARY: Record<string, string> = {
  sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮', bigcup: '⋃', bigcap: '⋂', bigvee: '⋁', bigwedge: '⋀',
  bigoplus: '⨁', bigotimes: '⨂', biguplus: '⨄',
}
const LIMIT_FUNCTIONS = new Set(['lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf', 'argmax', 'argmin', 'det', 'gcd', 'Pr'])
const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth', 'log', 'ln', 'lg', 'exp', 'dim', 'ker', 'deg', 'hom', 'arg', 'mod', 'Re', 'Im'])
const ACCENTS: Record<string, string> = {
  hat: '̂', widehat: '̂', tilde: '̃', widetilde: '̃', vec: '⃗', dot: '̇', ddot: '̈', check: '̌',
  acute: '́', grave: '̀', breve: '̆', bar: '̄', mathring: '̊', overrightarrow: '⃗',
}
const BLACKBOARD: Record<string, string> = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', H: 'ℍ', E: '𝔼', F: '𝔽', K: '𝕂', '1': '𝟙' }
const ENVIRONMENTS: Record<string, [string, string] | null> = {
  matrix: null, pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'], vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], smallmatrix: null,
}
const ARRAY_LIKE = new Set(['aligned', 'align', 'align*', 'alignat', 'gather', 'gather*', 'split', 'eqnarray', 'multline', 'equation', 'equation*', 'gathered'])

type Token = { k: 'cmd' | 'ch' | 'open' | 'close' | 'sup' | 'sub' | 'amp' | 'nl'; v: string }

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  for (let i = 0; i < source.length;) {
    const c = source[i]
    if (c === '\\') {
      const name = /^[A-Za-z]+/u.exec(source.slice(i + 1))?.[0]
      if (name) {
        tokens.push({ k: 'cmd', v: name })
        i += 1 + name.length
      } else if (source[i + 1] === '\\') { tokens.push({ k: 'nl', v: '\\\\' }); i += 2 } else if (i + 1 < source.length) {
        const next = String.fromCodePoint(source.codePointAt(i + 1)!)
        tokens.push({ k: 'cmd', v: next })
        i += 1 + next.length
      } else i += 1
    } else if (c === '{') { tokens.push({ k: 'open', v: c }); i += 1 } else if (c === '}') { tokens.push({ k: 'close', v: c }); i += 1 } else if (c === '^') { tokens.push({ k: 'sup', v: c }); i += 1 } else if (c === '_') { tokens.push({ k: 'sub', v: c }); i += 1 } else if (c === '&') { tokens.push({ k: 'amp', v: c }); i += 1 } else if (/\s/u.test(c)) i += 1
    else {
      const ch = String.fromCodePoint(source.codePointAt(i)!)
      tokens.push({ k: 'ch', v: ch })
      i += ch.length
    }
  }
  return tokens
}

class Parser {
  private pos = 0
  constructor(private readonly tokens: Token[]) {}

  private peek() { return this.tokens[this.pos] }

  /** Parses atoms until a closer; `stop` decides whether a token ends the sequence. */
  seq(stop: (token: Token) => boolean, style?: Style): Nodes {
    const out: Nodes = []
    while (this.pos < this.tokens.length) {
      const token = this.peek()
      if (stop(token)) break
      if (token.k === 'close') { this.pos += 1; continue }
      const atom = this.atomWithScripts(style)
      if (atom) out.push(...atom)
    }
    return out
  }

  private atomWithScripts(style?: Style): Nodes | null {
    const base = this.atom(style)
    if (!base) return null
    // Big operators and limit functions keep their scripts as limits.
    const first = base[0]
    let sub: Nodes | undefined
    let sup: Nodes | undefined
    for (;;) {
      const next = this.peek()
      if (next?.k === 'sub' && !sub) { this.pos += 1; sub = this.argument(style) } else if (next?.k === 'sup' && !sup) { this.pos += 1; sup = this.argument(style) } else if (next?.k === 'cmd' && (next.v === 'limits' || next.v === 'nolimits')) this.pos += 1 // `\sum\limits_{i=1}^{n}`: they only say where the limits stand.
      else break
    }
    if (base.length === 1 && first.t === 'nary') {
      first.sub = sub
      first.sup = sup
      first.e = this.naryBody(style)
      return base
    }
    if (base.length === 1 && first.t === 'limfn') {
      first.sub = sub
      first.sup = sup
      return base
    }
    if (!sub && !sup) return base
    return [{ t: 'script', base: base.length === 1 ? base : [{ t: 'group', e: base }], sub, sup }]
  }

  /** The operand of a big operator: the following atoms up to the next relation or sum sign. */
  private naryBody(style?: Style): Nodes {
    const body: Nodes = []
    let depth = 0
    while (this.pos < this.tokens.length) {
      const token = this.peek()
      if (token.k === 'close' || token.k === 'amp' || token.k === 'nl') break
      if (token.k === 'cmd' && (token.v === 'right' || token.v === 'end')) break
      if (token.k === 'ch' && depth === 0 && body.length && /[+\-=<>,;±∓≤≥≠≈]/u.test(token.v)) break
      if (token.k === 'cmd' && depth === 0 && body.length && ['leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'pm', 'mp', 'to', 'quad', 'qquad'].includes(token.v)) break
      if (token.k === 'ch' && token.v === '(') depth += 1
      if (token.k === 'ch' && token.v === ')') depth = Math.max(0, depth - 1)
      const atom = this.atomWithScripts(style)
      if (atom) body.push(...atom)
    }
    return body
  }

  /** `{...}` or one token. */
  private argument(style?: Style): Nodes {
    const token = this.peek()
    if (!token) return []
    if (token.k === 'open') {
      this.pos += 1
      const inner = this.seq((t) => t.k === 'close', style)
      if (this.peek()?.k === 'close') this.pos += 1
      return inner
    }
    // An unbraced argument is one token (`x^2_i` scripts belong to the outer atom).
    return this.atom(style) ?? []
  }

  private raw(): string {
    // Text of a braced group (for \text, \operatorname, \begin{name}).
    const token = this.peek()
    if (!token) return ''
    if (token.k !== 'open') { this.pos += 1; return token.v }
    this.pos += 1
    let depth = 1
    let text = ''
    while (this.pos < this.tokens.length) {
      const t = this.tokens[this.pos]
      this.pos += 1
      if (t.k === 'open') depth += 1
      else if (t.k === 'close') { depth -= 1; if (depth === 0) break } else if (t.k === 'cmd') text += SPACES[t.v] ?? (t.v.length === 1 ? t.v : GREEK[t.v] ?? SYMBOLS[t.v] ?? t.v)
      else text += t.v
    }
    return text
  }

  private delimiter(): string {
    const token = this.peek()
    if (!token) return ''
    this.pos += 1
    if (token.k === 'ch') return token.v === '.' ? '' : token.v
    if (token.k === 'cmd') {
      if (token.v === '{' || token.v === '}' || token.v === '|') return token.v
      return SYMBOLS[token.v] ?? ''
    }
    if (token.k === 'open') return '{'
    if (token.k === 'close') return '}'
    return ''
  }

  private atom(style?: Style): Nodes | null {
    const token = this.peek()
    if (!token) return null
    this.pos += 1
    switch (token.k) {
      case 'ch': return [{ t: 'ch', s: token.v, sty: style }]
      case 'open': {
        const inner = this.seq((t) => t.k === 'close', style)
        if (this.peek()?.k === 'close') this.pos += 1
        return [{ t: 'group', e: inner }]
      }
      case 'sup': case 'sub': return [{ t: 'ch', s: token.v, sty: 'nor' }]
      case 'amp': return null
      case 'nl': return [{ t: 'br' }]
      case 'cmd': return this.command(token.v, style)
      default: return null
    }
  }

  private command(name: string, style?: Style): Nodes | null {
    if (GREEK[name]) return [{ t: 'ch', s: GREEK[name], sty: style }]
    if (NARY[name]) return [{ t: 'nary', chr: NARY[name], e: [] }]
    if (LIMIT_FUNCTIONS.has(name) && name !== 'det' && name !== 'gcd' && name !== 'Pr') return [{ t: 'limfn', name }]
    if (FUNCTIONS.has(name) || name === 'det' || name === 'gcd' || name === 'Pr') return [{ t: 'ch', s: name, sty: 'p' }]
    if (SYMBOLS[name]) return [{ t: 'ch', s: SYMBOLS[name], sty: style === 'nor' ? 'nor' : undefined }]
    if (name in SPACES) return SPACES[name] ? [{ t: 'ch', s: SPACES[name], sty: 'nor' }] : null
    if (name.length === 1 && ESCAPED.has(name)) return [{ t: 'ch', s: name, sty: style }]
    switch (name) {
      case 'frac': case 'dfrac': case 'tfrac': case 'cfrac': {
        const n = this.argument(style)
        const d = this.argument(style)
        return [{ t: 'frac', n, d, bar: true }]
      }
      case 'binom': case 'dbinom': case 'tbinom': {
        const n = this.argument(style)
        const d = this.argument(style)
        return [{ t: 'delim', l: '(', r: ')', e: [{ t: 'frac', n, d, bar: false }] }]
      }
      case 'sqrt': {
        let deg: Nodes | undefined
        const next = this.peek()
        if (next?.k === 'ch' && next.v === '[') {
          this.pos += 1
          deg = this.seq((t) => t.k === 'ch' && t.v === ']', style)
          if (this.peek()?.k === 'ch') this.pos += 1
        }
        return [{ t: 'rad', deg, e: this.argument(style) }]
      }
      case 'left': {
        const l = this.delimiter()
        const e = this.seq((t) => t.k === 'cmd' && t.v === 'right', style)
        let r = ''
        if (this.peek()?.k === 'cmd' && this.peek().v === 'right') { this.pos += 1; r = this.delimiter() }
        return [{ t: 'delim', l, r, e }]
      }
      case 'right': return null
      case 'bigl': case 'bigr': case 'Bigl': case 'Bigr': case 'biggl': case 'biggr': case 'big': case 'Big': case 'bigg': case 'Bigg': case 'displaystyle': case 'textstyle': case 'scriptstyle': case 'limits': case 'nolimits': case 'mathbin': case 'mathrel': case 'mathop': case 'middle': case 'allowbreak': case 'strut': case 'nonumber': case 'notag':
        return null
      case 'text': case 'mbox': case 'textrm': case 'textnormal': case 'textsf': case 'textit': case 'textbf': case 'hbox': return [{ t: 'ch', s: this.raw(), sty: 'nor' }]
      case 'operatorname': case 'mathrm': case 'rm': case 'mathsf': case 'mathtt': case 'mathit': {
        const next = this.peek()
        if (name === 'operatorname' || next?.k !== 'open') return [{ t: 'ch', s: this.raw(), sty: 'p' }]
        return [{ t: 'group', e: this.argument('p') }]
      }
      case 'mathbf': case 'boldsymbol': case 'bm': case 'bf': return [{ t: 'group', e: this.argument('b') }]
      case 'mathbb': {
        const raw = this.raw()
        return [{ t: 'ch', s: [...raw].map((letter) => BLACKBOARD[letter] ?? letter).join('') }]
      }
      case 'mathcal': case 'mathscr': case 'mathfrak': case 'cal': return [{ t: 'group', e: this.argument(style) }]
      case 'overline': return [{ t: 'bar', e: this.argument(style), pos: 'top' }]
      case 'underline': return [{ t: 'bar', e: this.argument(style), pos: 'bot' }]
      case 'overbrace': case 'underbrace': case 'overset': case 'underset': case 'stackrel': case 'boxed': case 'cancel': case 'color': {
        if (name === 'color') { this.raw(); return null }
        if (name === 'overset' || name === 'underset' || name === 'stackrel') this.argument(style)
        return [{ t: 'group', e: this.argument(style) }]
      }
      // Takes room on the sheet, shows nothing: its content must not turn up in the formula.
      case 'phantom': case 'vphantom': case 'hphantom': this.argument(style); return name === 'vphantom' ? null : [{ t: 'ch', s: ' ', sty: 'nor' }]
      case 'textcolor': this.raw(); return [{ t: 'group', e: this.argument(style) }]
      case 'substack': return [{ t: 'group', e: this.argument(style) }]
      case 'bmod': return [{ t: 'ch', s: ' mod ', sty: 'nor' }]
      case 'pmod': return [{ t: 'ch', s: ' (mod ', sty: 'nor' }, ...this.argument(style), { t: 'ch', s: ')', sty: 'nor' }]
      case 'begin': return this.environment(style)
      case 'end': this.raw(); return null
      case 'not': {
        // The stroke belongs to the sign after it: `\not=` is ≠.
        const next = this.atom(style)
        const sign = next?.length === 1 && next[0].t === 'ch' ? next[0].s : ''
        return sign ? [{ t: 'ch', s: `${sign}̸`.normalize('NFC'), sty: style }] : next
      }
      default:
        if (ACCENTS[name]) return [{ t: 'acc', chr: ACCENTS[name], e: this.argument(style) }]
        // Unknown command: keep it visible as literal LaTeX instead of dropping it.
        return [{ t: 'ch', s: `\\${name}`, sty: 'nor' }]
    }
  }

  private environment(style?: Style): Nodes {
    const name = this.raw()
    if (name === 'array' || name === 'subarray') this.raw()
    const rows: Nodes[][] = [[]]
    let cell: Nodes = []
    const endCell = () => { rows[rows.length - 1].push(cell); cell = [] }
    while (this.pos < this.tokens.length) {
      const token = this.peek()
      if (token.k === 'cmd' && token.v === 'end') { this.pos += 1; this.raw(); break }
      if (token.k === 'amp') { this.pos += 1; endCell(); continue }
      if (token.k === 'nl') { this.pos += 1; endCell(); rows.push([]); continue }
      if (token.k === 'close') { this.pos += 1; continue }
      const atom = this.atomWithScripts(style)
      if (atom) cell.push(...atom)
    }
    endCell()
    const filled = rows.filter((row, index) => index < rows.length - 1 || row.some((c) => c.length))
    if (name === 'cases' || name === 'dcases' || name === 'rcases') {
      const eq: Nodes = [{ t: 'eqarr', rows: filled.map((row) => joinCells(row, true)) }]
      return name === 'rcases' ? [{ t: 'delim', l: '', r: '}', e: eq }] : [{ t: 'delim', l: '{', r: '', e: eq }]
    }
    if (ARRAY_LIKE.has(name)) return [{ t: 'eqarr', rows: filled.map((row) => joinCells(row, false)) }]
    const fence = ENVIRONMENTS[name]
    const matrix: N = { t: 'matrix', rows: filled.length ? filled : [[[]]] }
    return fence ? [{ t: 'delim', l: fence[0], r: fence[1], e: [matrix] }] : [matrix]
  }
}

const joinCells = (cells: Nodes[], gap: boolean): Nodes => cells.flatMap((cell, index) => (index && gap ? [{ t: 'br', cell: true } as N, ...cell] : cell))

// ── emitter ────────────────────────────────────────────────────────────────────────────────

const FONT = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math" w:eastAsia="Cambria Math" w:cs="Cambria Math"/></w:rPr>'

const run = (text: string, style?: Style) => {
  if (!text) return ''
  const props = style === 'p' ? '<m:rPr><m:sty m:val="p"/></m:rPr>'
    : style === 'b' ? '<m:rPr><m:sty m:val="b"/></m:rPr>'
      : style === 'bi' ? '<m:rPr><m:sty m:val="bi"/></m:rPr>'
        : style === 'nor' ? '<m:rPr><m:nor/></m:rPr>' : ''
  return `<m:r>${props}${FONT}<m:t xml:space="preserve">${esc(text)}</m:t></m:r>`
}

const wrapArg = (tag: string, nodes: Nodes | undefined) => `<m:${tag}>${emit(nodes ?? [])}</m:${tag}>`

function emit(nodes: Nodes): string {
  let out = ''
  let pending = ''
  let pendingStyle: Style | undefined
  const flush = () => { out += run(pending, pendingStyle); pending = '' }
  for (const node of nodes) {
    if (node.t === 'ch') {
      if (pending && node.sty !== pendingStyle) flush()
      pendingStyle = node.sty
      pending += node.s
      continue
    }
    flush()
    switch (node.t) {
      case 'group': out += emit(node.e); break
      case 'br': out += run(node.cell ? '\u2003' : '\u2003\u2003', 'nor'); break
      case 'frac': out += `<m:f>${node.bar ? '' : '<m:fPr><m:type m:val="noBar"/></m:fPr>'}${wrapArg('num', node.n)}${wrapArg('den', node.d)}</m:f>`; break
      case 'script': {
        const base = wrapArg('e', node.base)
        if (node.sub && node.sup) out += `<m:sSubSup>${base}${wrapArg('sub', node.sub)}${wrapArg('sup', node.sup)}</m:sSubSup>`
        else if (node.sub) out += `<m:sSub>${base}${wrapArg('sub', node.sub)}</m:sSub>`
        else out += `<m:sSup>${base}${wrapArg('sup', node.sup)}</m:sSup>`
        break
      }
      case 'rad': out += `<m:rad><m:radPr>${node.deg ? '' : '<m:degHide m:val="1"/>'}</m:radPr>${wrapArg('deg', node.deg)}${wrapArg('e', node.e)}</m:rad>`; break
      case 'delim': out += `<m:d><m:dPr><m:begChr m:val="${esc(node.l)}"/><m:endChr m:val="${esc(node.r)}"/></m:dPr>${wrapArg('e', node.e)}</m:d>`; break
      case 'nary': {
        const hidden = `${node.sub ? '' : '<m:subHide m:val="1"/>'}${node.sup ? '' : '<m:supHide m:val="1"/>'}`
        const limits = ['∑', '∏', '∐', '⋃', '⋂', '⋁', '⋀', '⨁', '⨂', '⨄'].includes(node.chr) ? 'undOvr' : 'subSup'
        out += `<m:nary><m:naryPr><m:chr m:val="${node.chr}"/><m:limLoc m:val="${limits}"/>${hidden}</m:naryPr>${wrapArg('sub', node.sub)}${wrapArg('sup', node.sup)}${wrapArg('e', node.e)}</m:nary>`
        break
      }
      case 'limfn': {
        const name = `<m:e>${run(node.name, 'p')}</m:e>`
        if (node.sub && node.sup) out += `<m:sSubSup>${name}${wrapArg('sub', node.sub)}${wrapArg('sup', node.sup)}</m:sSubSup>`
        else if (node.sub) out += `<m:limLow>${name}${wrapArg('lim', node.sub)}</m:limLow>`
        else if (node.sup) out += `<m:limUpp>${name}${wrapArg('lim', node.sup)}</m:limUpp>`
        else out += run(node.name, 'p')
        break
      }
      case 'matrix': {
        const columns = Math.max(1, ...node.rows.map((row) => row.length))
        const rows = node.rows.map((row) => `<m:mr>${Array.from({ length: columns }, (_, i) => wrapArg('e', row[i] ?? [])).join('')}</m:mr>`).join('')
        out += `<m:m><m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="${columns}"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr>${rows}</m:m>`
        break
      }
      case 'eqarr': out += `<m:eqArr>${node.rows.map((row) => wrapArg('e', row)).join('')}</m:eqArr>`; break
      case 'acc': out += `<m:acc><m:accPr><m:chr m:val="${node.chr}"/></m:accPr>${wrapArg('e', node.e)}</m:acc>`; break
      case 'bar': out += `<m:bar><m:barPr><m:pos m:val="${node.pos}"/></m:barPr>${wrapArg('e', node.e)}</m:bar>`; break
    }
  }
  flush()
  return out
}

/** The OMML content (runs and structures) of a LaTeX formula, without the `m:oMath` wrapper. */
export function latexToOmmlContent(latex: string): string {
  try {
    const parser = new Parser(tokenize(latex))
    const nodes = parser.seq(() => false)
    const xml = emit(nodes)
    if (xml) return xml
  } catch {
    // Falls through to the linear text.
  }
  return run(latex.trim(), 'nor')
}

/** An inline equation for a Word paragraph. */
export const latexToOmml = (latex: string) => `<m:oMath>${latexToOmmlContent(latex)}</m:oMath>`

/** A display equation: a paragraph-level `m:oMathPara` (put it inside a `w:p`). */
export const latexToOmmlPara = (latex: string) => `<m:oMathPara><m:oMath>${latexToOmmlContent(latex)}</m:oMath></m:oMathPara>`

/** A formula as plain text runs: what a PDF text box shows where the screen shows KaTeX. */
export type LinearMath = { text: string; script?: 'sup' | 'sub'; italic?: boolean }

type Script = 'sup' | 'sub' | undefined
/** A big operator on its own: what it works on follows it like any other factor. */
type Item = Exclude<N, { t: 'group' } | { t: 'nary' }> | { t: 'op'; chr: string; sub?: Nodes; sup?: Nodes }

/** The nodes in reading order: braces only group in the source, they are not shown. */
const itemsOf = (nodes: Nodes): Item[] => nodes.flatMap((node): Item[] => {
  if (node.t === 'group') return itemsOf(node.e)
  if (node.t === 'nary') return [{ t: 'op', chr: node.chr, sub: node.sub, sup: node.sup }, ...itemsOf(node.e)]
  return [node]
})

const isSpace = (item: Item | undefined) => item?.t === 'ch' && !item.s.trim()
/** `\sin`, `\operatorname{sgn}`: a word that needs room around it (`a sin x`, not `asinx`). */
const isName = (item: Item | undefined): boolean => item?.t === 'limfn' || (item?.t === 'ch' && item.sty === 'p' && item.s.length > 1)
  || (item?.t === 'script' && itemsOf(item.base).length === 1 && isName(itemsOf(item.base)[0]))
/** Characters a fraction or root written in one line would grow together with. */
const BINDS_BEFORE = /[\p{L}\p{N}\p{So})\]}|‖!%′'°∞∫∬∭∮∑∏∐⋃⋂⋁⋀⨁⨂⨄/:÷]$/u
const BINDS_AFTER = /^[\p{L}\p{N}(\[{|‖!%′'°∞√∛∜\\/:÷]/u
const NUMBER = /^\d+(?:[.,]\d+)?$/u

/** The first item after `from` that is no space binds to what stands before it. */
const bindsNext = (items: readonly Item[], from: number, after: string): boolean => {
  const next = items.slice(from).find((item) => !isSpace(item))
  if (!next) return BINDS_AFTER.test(after)
  if (next.t === 'ch') return BINDS_AFTER.test(next.s)
  if (next.t === 'script') return bindsNext(itemsOf(next.base), 0, '')
  return next.t !== 'br'
}

const plain = (pieces: readonly LinearMath[]) => pieces.map((piece) => piece.text).join('')
/** One pair of round brackets around everything: `(a+b)`, not `(a)(b)`. */
const isBracketed = (text: string) => {
  if (!text.startsWith('(') || !text.endsWith(')')) return false
  let depth = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1
    else if (text[i] === ')') { depth -= 1; if (!depth && i < text.length - 1) return false }
  }
  return depth === 0
}

/** Whether the item stays one value whatever is written beside it. */
const isAtom = (item: Item): boolean => (item.t === 'ch' ? [...item.s].length === 1 : item.t === 'acc' || item.t === 'matrix' || (item.t === 'delim' && Boolean(item.l) && Boolean(item.r)))
/** What stands under an exponent or index: a power, a fraction or a sum gets brackets, `cm²` and `x'²` do not. */
const baseNeedsBrackets = (items: Item[]) => {
  const shown = items.filter((item) => !isSpace(item))
  if (shown.length === 1) return !['ch', 'limfn', 'op', 'delim', 'acc', 'bar', 'matrix'].includes(shown[0].t)
  return shown.some((item) => item.t !== 'ch' || !/^[\p{L}\p{N}'′]+$/u.test(item.s))
}

/**
 * A LaTeX formula as readable linear text: `\frac{a+1}{2}` → (a+1)/2, `x^{2}` → x with a raised 2, `\sqrt{x}` → √x,
 * Greek letters and operators as Unicode, single Latin letters in italic like KaTeX. Never throws.
 *
 * One line has no fraction bar and no root over its content, so brackets say what belongs together wherever the text would
 * read as another value: `2x\frac{1}{3}` → 2x(1/3), `\sqrt{x}y` → √(x)y. `beside`: the text right before and after it.
 */
export function latexToLinear(latex: string, beside: { before?: string; after?: string } = {}): LinearMath[] {
  const join = (out: LinearMath[], pieces: readonly LinearMath[]) => {
    for (const { text, script, italic } of pieces) {
      if (!text) continue
      const last = out[out.length - 1]
      if (last && last.script === script && Boolean(last.italic) === Boolean(italic)) last.text += text
      else out.push({ text, ...(script ? { script } : {}), ...(italic ? { italic: true } : {}) })
    }
  }
  const bracketed = (pieces: LinearMath[], script: Script): LinearMath[] => (isBracketed(plain(pieces)) ? pieces : [{ text: '(', script }, ...pieces, { text: ')', script }])
  /** A numerator or denominator. */
  const part = (nodes: Nodes, script: Script): LinearMath[] => {
    const items = itemsOf(nodes)
    const pieces = write(items, script)
    const power = items.length === 1 && items[0].t === 'script' && !script && itemsOf(items[0].base).length === 1 && isAtom(itemsOf(items[0].base)[0])
    return (items.length === 1 && isAtom(items[0])) || power || NUMBER.test(plain(pieces)) ? pieces : bracketed(pieces, script)
  }
  /** Limits, indices and exponents. Raised and lowered text has no second level: there they are written out (`2^(n+1)`). */
  const scripts = (sub: Nodes | undefined, sup: Nodes | undefined, script: Script, binds: boolean): LinearMath[] => {
    if (!script) return [...write(itemsOf(sub ?? []), 'sub'), ...write(itemsOf(sup ?? []), 'sup')]
    const level = (sign: string, nodes: Nodes | undefined, last: boolean): LinearMath[] => {
      if (!nodes) return []
      const pieces = write(itemsOf(nodes), script)
      return [{ text: sign, script }, ...([...plain(pieces)].length === 1 && !(last && binds) ? pieces : bracketed(pieces, script))]
    }
    return [...level('_', sub, !sup), ...level('^', sup, true)]
  }

  function write(items: Item[], script: Script, before = '', after = ''): LinearMath[] {
    const out: LinearMath[] = []
    const add = (text: string, italic = false) => join(out, [{ text, script, italic }])
    items.forEach((item, index) => {
      const written = plain(out)
      const last = out[out.length - 1]
      const left = (written.trim() ? written : before).trimEnd().replace(/\p{M}+$/u, '')
      const bindsBefore = Boolean(last && last.script !== script) || BINDS_BEFORE.test(left) || isName(items.slice(0, index).filter((entry) => !isSpace(entry)).at(-1))
      const bindsAfter = bindsNext(items, index + 1, after)
      if (isName(item) && /[\p{L}\p{N})\]]$/u.test(written)) add(' ')
      switch (item.t) {
        case 'ch': {
          // Relations and binary + − ± × get spaces around them, as KaTeX shows them ("x = 1", not "x=1").
          const spaced = !script && (/^[=<>≤≥≠≈≡∼≅∝∈∉⊂⊃⊆⊇→←↔⇒⇐⇔↦]$/u.test(item.s) || (/^[+\-−±∓×·÷]$/u.test(item.s) && out.length > 0 && !/[(\[{\s]$/u.test(written)))
          if (spaced) add(` ${item.s === '-' ? '−' : item.s} `)
          else add(item.s, !script && /^[A-Za-z]$/u.test(item.s) && item.sty !== 'p' && item.sty !== 'nor')
          break
        }
        case 'br': add(item.cell ? ', ' : '; '); break
        case 'frac': {
          const pieces = [...part(item.n, script), { text: '/', script }, ...part(item.d, script)]
          // "2 1/3": two and a third, as it is written by hand.
          if (/\d$/u.test(left) && last?.script === script && !bindsAfter && /^\d+\/\d+$/u.test(plain(pieces))) {
            if (!/\s$/u.test(written)) add(' ')
            join(out, pieces)
          } else join(out, bindsBefore || bindsAfter ? bracketed(pieces, script) : pieces)
          break
        }
        case 'script': {
          const base = itemsOf(item.base)
          // An index in front of its letter (`2{}^{14}C`) must not land on what stands before it.
          if (!base.length && out.length && !/\s$/u.test(written)) add(' ')
          const pieces = write(base, script)
          join(out, baseNeedsBrackets(base) ? bracketed(pieces, script) : pieces)
          join(out, scripts(item.sub, item.sup, script, bindsAfter))
          break
        }
        case 'rad': {
          const inner = write(itemsOf(item.e), script)
          const degree = item.deg ? plain(write(itemsOf(item.deg), script)) : ''
          const sign = !degree || degree === '2' ? '√' : degree === '3' ? '∛' : degree === '4' ? '∜' : ''
          const short = !bindsAfter && ([...plain(inner)].length === 1 || NUMBER.test(plain(inner)))
          if (sign) {
            // `7^{7}\sqrt{2}`: the exponent would read as the degree of the root.
            if (last?.script === 'sup' && !script) add('⋅')
            add(sign)
            join(out, short ? inner : bracketed(inner, script))
          } else if (script) {
            join(out, bracketed([...([...plain(inner)].length === 1 ? inner : bracketed(inner, script)), { text: `^(1/${NUMBER.test(degree) || [...degree].length === 1 ? degree : `(${degree})`})`, script }], script))
          } else {
            // The raised degree would read as an exponent of what stands before it.
            if (bindsBefore) add('⋅')
            join(out, [...write(itemsOf(item.deg ?? []), 'sup'), { text: '√' }, ...(short ? inner : bracketed(inner, script))])
          }
          break
        }
        case 'delim': {
          const only = itemsOf(item.e)
          if (only.length === 1 && only[0].t === 'frac' && !only[0].bar) {
            // n over k has no fraction bar: C(n, k), never n/k.
            if (/\p{L}$/u.test(written)) add(' ')
            join(out, [{ text: 'C(', script }, ...write(itemsOf(only[0].n), script), { text: ', ', script }, ...write(itemsOf(only[0].d), script), { text: ')', script }])
          } else join(out, [{ text: item.l, script }, ...write(only, script), { text: item.r, script }])
          break
        }
        case 'op': add(item.chr); join(out, scripts(item.sub, item.sup, script, bindsAfter)); break
        case 'limfn': add(item.name); join(out, scripts(item.sub, item.sup, script, bindsAfter)); break
        case 'matrix': {
          const rows = item.rows.map((row) => row.map((cell) => write(itemsOf(cell), script)))
          // A decimal comma in a cell must not look like the next cell.
          const gap = { text: rows.some((row) => row.some((cell) => plain(cell).includes(','))) ? ' | ' : ', ', script }
          join(out, [{ text: '[', script }, ...rows.flatMap((row, r) => [...(r ? [{ text: '; ', script }] : []), ...row.flatMap((cell, c) => [...(c ? [gap] : []), ...cell])]), { text: ']', script }])
          break
        }
        case 'eqarr': join(out, item.rows.flatMap((row, r) => [...(r ? [{ text: '; ', script }] : []), ...write(itemsOf(row), script)])); break
        case 'acc': {
          const inner = write(itemsOf(item.e), script)
          join(out, [...([...plain(inner)].length === 1 ? inner.map(({ text }) => ({ text, script })) : bracketed(inner, script))])
          add(item.chr)
          break
        }
        case 'bar': {
          const inner = write(itemsOf(item.e), script)
          join(out, item.pos === 'top' ? inner.map((piece) => ({ ...piece, text: [...piece.text].map((char) => `${char}̅`).join('') })) : inner)
          break
        }
      }
      const next = items[index + 1]
      if (isName(item) && bindsAfter && next && !isSpace(next) && !(next.t === 'ch' && /^[(\[]/u.test(next.s)) && !(next.t === 'delim' && next.l === '(')) add(' ')
    })
    return out
  }
  try {
    const tokens = tokenize(latex)
    // `10$^{3}$`: the formula starts with the exponent of the text before it.
    if (tokens[0]?.k === 'sup' || tokens[0]?.k === 'sub') tokens.unshift({ k: 'open', v: '{' }, { k: 'close', v: '}' })
    const out = write(itemsOf(new Parser(tokens).seq(() => false)), undefined, beside.before, beside.after)
    if (out.length) return out
  } catch {
    // The source text below.
  }
  return [{ text: latex.trim() }]
}
