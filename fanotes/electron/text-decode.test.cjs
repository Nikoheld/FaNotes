'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { decodeImportedText } = require('./text-decode.cjs')

test('UTF-8, UTF-16 with a BOM and Windows-1252 decode', () => {
  assert.equal(decodeImportedText(Buffer.from('﻿Grüße', 'utf8')), 'Grüße')
  assert.equal(decodeImportedText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Hi ä', 'utf16le')])), 'Hi ä')
  assert.equal(decodeImportedText(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('Hi ä', 'utf16le').swap16()])), 'Hi ä')
  assert.equal(decodeImportedText(Buffer.from([0x4d, 0xfc, 0x6c])), 'Mül')
})

test('a truncated UTF-16BE file with an odd byte count decodes instead of throwing', () => {
  const full = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('Hallo', 'utf16le').swap16()])
  assert.equal(decodeImportedText(full.subarray(0, full.length - 1)), 'Hall')
  assert.equal(decodeImportedText(Buffer.from([0xfe, 0xff, 0x00])), '')
})
