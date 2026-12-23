// Formulas of text boxes in the PDF and Word exports are one line of text (latexToLinear). That line must have the value of
// the formula: known cases with their exact text, and random formulas whose line is calculated again, once with an
// implied product binding like a division and once binding tighter (both are read, so both must give the right number).
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
let failed = 0
const test = async (name, run) => {
  try { await run(); console.log(`ok   ${name}`) } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).slice(0, 600)}`) }
}
const L = String.raw

try {
  const { latexToLinear, latexToOmml } = await vite.ssrLoadModule('/src/lib/noteExport/omml.ts')
  const { inlineRuns } = await vite.ssrLoadModule('/src/lib/noteExport/textLayout.ts')
  /** Raised text as ^{…}, lowered text as _{…}, every kind of space as a space. */
  const mark = (pieces) => pieces.map((piece) => (piece.script === 'sup' ? `^{${piece.text}}` : piece.script === 'sub' ? `_{${piece.text}}` : piece.text)).join('').replace(/\s/gu, ' ')
  const line = (latex, beside) => mark(latexToLinear(latex, beside))
  const cases = (list) => () => { for (const [latex, want] of list) assert.equal(line(latex), want, latex) }

  await test('the two formulas of the report', cases([
    [L`\int_0^1 x^2 dx = \frac{1}{3}`, '∫_{0}^{1}x^{2}dx = 1/3'],
    [L`= \frac{1}{3}`, ' = 1/3'],
  ]))
  await test('fractions: nested, beside other factors, mixed numbers', cases([
    [L`\frac{\frac{1}{2}}{3}`, '(1/2)/3'], [L`\frac{1}{\frac{2}{3}}`, '1/(2/3)'], [L`\frac{1}{1+\frac{1}{x}}`, '1/(1 + 1/x)'],
    [L`\frac{a}{b}\frac{c}{d}`, '(a/b)(c/d)'], [L`a\frac{1}{2}`, 'a(1/2)'], [L`\frac{1}{2}x`, '(1/2)x'],
    [L`2\frac{1}{3}`, '2 1/3'], [L`2\frac{1}{3}x`, '2(1/3)x'], [L`6:\frac{1}{2}`, '6:(1/2)'],
    [L`\frac{1}{(a+1)(b+2)}`, '1/((a + 1)(b + 2))'], [L`\frac{12}{25}`, '12/25'], [L`-\frac12`, '-1/2'],
    [L`\frac{-b \pm \sqrt{b^2-4ac}}{2a}`, '(-b ± √(b^{2} − 4ac))/(2a)'],
  ]))
  await test('roots, with and without a degree', cases([
    [L`\sqrt{x}`, '√x'], [L`\sqrt{x}y`, '√(x)y'], [L`\sqrt{16}=4`, '√16 = 4'], [L`\sqrt{a+b}`, '√(a + b)'], [L`\sqrt{\frac{a}{b}}`, '√(a/b)'],
    [L`\sqrt[3]{8}`, '∛8'], [L`2\sqrt[n]{x}`, '2⋅^{n}√x'], [L`x^{\sqrt[n]{y}}`, 'x^{(y^(1/n))}'], [L`\sqrt{x}^2`, '(√x)^{2}'], [L`x^3\sqrt{y}`, 'x^{3}⋅√y'],
  ]))
  await test('sums, integrals, products and lim with limits', cases([
    [L`\sum_{i=1}^{n} i^2`, '∑_{i=1}^{n}i^{2}'], [L`\sum\limits_{i=1}^{n} \frac{1}{i}`, '∑_{i=1}^{n}(1/i)'], [L`\sum_{\substack{i<n \\ i \ne 2}} i`, '∑_{i<n; i≠2}i'],
    [L`\prod_{k=0}^{m-1} 2k`, '∏_{k=0}^{m-1}2k'], [L`e^{\int_0^1 f}`, 'e^{∫_0^(1)f}'],
    [L`\lim_{x \to 0} \frac{\sin x}{x} = 1`, 'lim_{x→0} ((sin x)/x) = 1'],
  ]))
  await test('exponents and indices, also nested', cases([
    [L`x^{2^{3}}`, 'x^{2^3}'], [L`x^{2^{n+1}}`, 'x^{2^(n+1)}'], [L`x^{a_{ij}b}`, 'x^{a_(ij)b}'], [L`{x^2}^3`, '(x^{2})^{3}'], [L`{\frac{1}{2}}^2`, '(1/2)^{2}'],
    [L`\left(\frac{1}{2}\right)^2`, '(1/2)^{2}'], [L`2^{\frac{1}{2}}`, '2^{1/2}'], [L`x_i^2`, 'x_{i}^{2}'], [L`5\,\mathrm{cm}^2`, '5 cm^{2}'], [L`2{}^{14}C`, '2 ^{14}C'],
    [L`\frac{x^2 3}{4}`, '(x^{2}3)/4'],
  ]))
  await test('what has no fraction bar, is hidden or struck out', cases([
    [L`\binom{n}{k}`, 'C(n, k)'], [L`1\phantom{0}2`, '1 2'], [L`a \not= b`, 'a ≠ b'], [L`a\sin x`, 'a sin x'], [L`\sin\frac{x}{2}`, 'sin (x/2)'],
    [L`a=1 \\ b=2`, 'a = 1; b = 2'], [L`\begin{cases} x & x>0 \\ 1 & x<0 \end{cases}`, '{x, x > 0; 1, x < 0'], [L`\begin{pmatrix} 1,5 & 2 \end{pmatrix}`, '([1,5 | 2])'],
  ]))
  await test('text right beside a formula', () => {
    const text = (source) => mark(inlineRuns(source))
    assert.equal(text(L`Also $= \frac{1}{3}$ und`), 'Also  = 1/3 und')
    assert.equal(text(L`3$\frac{1}{2}$ Liter`), '3 1/2 Liter')
    assert.equal(text(L`$\frac{1}{2}$x`), '(1/2)x')
    assert.equal(text(L`10$^{-3}$ m`), '10^{-3} m')
    assert.equal(text(L`Wert $\frac{1}{2}$.`), 'Wert 1/2.')
    assert.equal(text(L`**fett** $x$ $\frac{a}{b}$`), 'fett x a/b')
  })
  await test('Word equations: limits after \\limits, hidden text, \\not', () => {
    const xml = latexToOmml(L`\sum\limits_{i=1}^{n} i`)
    assert.ok(/<m:nary>.*<m:sub>.*i=1.*<\/m:sub><m:sup>.*n.*<\/m:sup>/u.test(xml), xml)
    assert.ok(!/>0</u.test(latexToOmml(L`1\phantom{0}2`)))
    assert.ok(latexToOmml(L`a \not= b`).includes('≠'))
  })
  await test('broken input never throws and never comes out empty', () => {
    for (const source of [L`\frac{`, '{', '}', '^', '_', L`\sqrt[`, L`\left(`, L`\begin{cases}`, L`\not`, L`\unknown{x}`]) assert.ok(line(source).length > 0, source)
  })

  await test('3000 random formulas keep their value', () => {
    let seed = 20261223
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
    const pick = (list) => list[Math.floor(random() * list.length)]
    const variables = { a: 1.7, b: 2.3, x: 1.31, y: 0.83, n: 3 }
    /** `[latex, value, begins with a digit, ends with a digit]`. */
    const factor = (depth) => {
      const kind = depth <= 0 ? pick(['number', 'letter', 'letter']) : pick(['number', 'letter', 'frac', 'frac', 'sqrt', 'root', 'power', 'power', 'brackets', 'left'])
      if (kind === 'number') { const value = pick([2, 3, 12, 7]); return [String(value), value, true, true] }
      if (kind === 'letter') { const name = pick(Object.keys(variables)); return [name, variables[name], false, false] }
      const [latex, value] = sum(depth - 1)
      if (kind === 'frac') { const [below, divisor] = sum(depth - 1); return [`\\frac{${latex}}{${below}}`, value / divisor, false, false] }
      if (kind === 'sqrt') return [`\\sqrt{${latex}}`, Math.sqrt(value), false, false]
      if (kind === 'root') { const degree = pick([3, 4, 5]); return [`\\sqrt[${degree}]{${latex}}`, value ** (1 / degree), false, false] }
      if (kind === 'brackets') return [`(${latex})`, value, false, false]
      if (kind === 'left') return [`\\left(${latex}\\right)`, value, false, false]
      const [base, of, digit] = factor(depth - 1)
      const [exponent, by] = pick([() => sum(depth - 2), () => factor(0)])()
      return [`{${base}}^{${exponent}}`, of ** by, digit, false]
    }
    const product = (depth) => {
      let [latex, value, , digit] = factor(depth)
      for (let count = pick([0, 0, 1, 2]); count > 0; count -= 1) {
        const [next, times, starts, ends] = factor(depth)
        // Two numbers side by side are one number, and a number before a fraction can be a mixed one: with a dot.
        latex += digit && (starts || next.startsWith('\\frac')) ? ` \\cdot ${next}` : starts || random() < 0.2 ? ` \\cdot ${next}` : ` ${next}`
        value *= times
        digit = ends
      }
      return [latex, value]
    }
    const sum = (depth) => {
      let [latex, value] = product(depth)
      if (random() < 0.4) { const [next, plus] = product(depth); latex += ` + ${next}`; value += plus }
      return [latex, value]
    }
    const calculate = (source, tight) => {
      const text = source.replace(/\s+/gu, '').replace(/−/gu, '-')
      let at = 0
      const need = (char) => { if (text[at] !== char) throw new Error(`"${char}" expected at ${at} of ${text}`); at += 1 }
      const starts = () => /[\d(\p{L}√∛∜]/u.test(text[at] ?? '')
      const addition = () => { let value = division(); while (text[at] === '+') { at += 1; value += division() } return value }
      const division = () => {
        let value = implied()
        for (;;) {
          if (text[at] === '/') { at += 1; value /= implied() } else if (text[at] === '⋅') { at += 1; value *= implied() } else if (!tight && starts()) value *= power()
          else if (text[at] === '^' && text[at + 1] === '{') value *= power()
          else return value
        }
      }
      const implied = () => { let value = power(); while (tight && (starts() || /^\^\{\d\}√/u.test(text.slice(at)))) value *= power(); return value }
      const power = () => {
        // A raised number in front of a root is its degree.
        const degree = /^\^\{(\d)\}√/u.exec(text.slice(at))
        if (degree) { at += degree[0].length; return raised(atom() ** (1 / Number(degree[1]))) }
        return raised(atom())
      }
      const raised = (value) => {
        if (text[at] !== '^' || /^\^\{\d\}√/u.test(text.slice(at))) return value
        at += 1
        if (text[at] === '{') { need('{'); const by = addition(); need('}'); return value ** by }
        return value ** atom()
      }
      const atom = () => {
        const char = text[at]
        if (char === '(') { at += 1; const value = addition(); need(')'); return value }
        const root = '√∛∜'.indexOf(char)
        if (char && root >= 0) { at += 1; return atom() ** (1 / (root + 2)) }
        const digits = /^\d+/u.exec(text.slice(at))?.[0]
        if (digits) { at += digits.length; return Number(digits) }
        if (char in variables) { at += 1; return variables[char] }
        throw new Error(`"${char}" at ${at} of ${text}`)
      }
      const value = addition()
      if (at !== text.length) throw new Error(`rest "${text.slice(at)}" of ${text}`)
      return value
    }
    let compared = 0
    for (let round = 0; round < 3000; round += 1) {
      const [latex, value] = sum(pick([1, 2, 2, 3]))
      if (!Number.isFinite(value) || value > 1e12) continue
      const out = line(latex)
      for (const tight of [false, true]) {
        const read = calculate(out, tight)
        assert.ok(Math.abs(read - value) <= 1e-6 * Math.max(1, Math.abs(value)), `${latex}\n     came out as ${out}: ${read} instead of ${value}`)
      }
      compared += 1
    }
    assert.ok(compared > 2000, `${compared} compared`)
  })
} finally {
  await vite.close()
}
console.log(failed ? `${failed} failed` : 'formula line: all passed')
process.exit(failed ? 1 : 0)
