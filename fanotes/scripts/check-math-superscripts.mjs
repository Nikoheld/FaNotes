// Superscript digits are exponents, not part of a variable name or a longer number.
import assert from 'node:assert/strict'
import { inspectMathInputSyntax } from '../src/lib/mathSolverInput.ts'

const normalized = (input) => inspectMathInputSyntax(input).normalizedInput
assert.equal(normalized('x² = 4'), 'x^(2)=4')
assert.equal(normalized('2³'), '2^(3)')
assert.equal(normalized('10⁻²'), '10^(-2)')
assert.equal(normalized('x¹⁰'), 'x^(10)')
assert.deepEqual(inspectMathInputSyntax('x²-4').variables, ['x'])
assert.equal(normalized('x^2'), 'x^2')
console.log('check-math-superscripts ok')
