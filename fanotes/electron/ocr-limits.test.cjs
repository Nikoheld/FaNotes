'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const { ocrKeepAliveMs, ocrThreadCount } = require('./ocr-limits.cjs')

// The three formulas main.cjs used before they were shared, copied as they were.
const oldInkOcrThreads = (cores, limit, requested) => {
  const logicalCores = Math.max(1, cores)
  const configured = Number(limit)
  const automatic = Math.max(1, Math.min(4, Math.floor(logicalCores / 2)))
  const maximum = Number.isSafeInteger(configured) && configured >= 1 ? configured : automatic
  const asked = Number.isSafeInteger(requested) ? requested : maximum
  return Math.max(1, Math.min(4, logicalCores, maximum, asked))
}
const oldEnhancedMathThreads = (cores, limit) => {
  const logicalCores = Math.max(1, cores)
  const configured = Number(limit)
  const automatic = Math.max(1, Math.min(4, Math.floor(logicalCores / 2)))
  return Number.isSafeInteger(configured) && configured >= 1 ? Math.min(configured, logicalCores, 4) : automatic
}
const oldKeepAlive = (value) => {
  const configured = Number(value)
  return Number.isSafeInteger(configured) && configured >= 0 && configured <= 600 ? Math.max(1, configured * 1_000) : 120_000
}

const CORES = [0, 1, 2, 3, 4, 6, 8, 16, 64]
const LIMITS = [0, 1, 2, 3, 4, 8, 100, -1, 2.5, NaN, 'x', '3', null, undefined]
const REQUESTS = [undefined, null, 0, -3, 1, 2, 3, 9, 1.5, '2']

test('the shared thread count equals the old inline formula for every input', () => {
  for (const cores of CORES) for (const limit of LIMITS) for (const requested of REQUESTS) {
    assert.equal(ocrThreadCount({ cores, configuredLimit: limit, requested }), oldInkOcrThreads(cores, limit, requested), `${cores}/${limit}/${requested}`)
  }
})

test('without a request it equals the formula the formula recognizer used', () => {
  for (const cores of CORES) for (const limit of LIMITS) {
    assert.equal(ocrThreadCount({ cores, configuredLimit: limit }), oldEnhancedMathThreads(cores, limit), `${cores}/${limit}`)
  }
})

test('the thread count stays between 1 and 4', () => {
  assert.equal(ocrThreadCount({ cores: 64, configuredLimit: 32, requested: 32 }), 4)
  assert.equal(ocrThreadCount({ cores: 1, configuredLimit: 4 }), 1)
  assert.equal(ocrThreadCount({ cores: Number.NaN }), 1)
  assert.equal(ocrThreadCount(), 1)
})

test('the keep-alive time equals the old rule', () => {
  for (const value of [0, 1, 30, 120, 600, 601, -1, 1.5, NaN, 'x', '45', null, undefined]) {
    assert.equal(ocrKeepAliveMs(value), oldKeepAlive(value), String(value))
  }
})
