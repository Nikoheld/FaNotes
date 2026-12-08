// Website session helpers: page decoding and redirect handling. Synthetic responses only.
import assert from 'node:assert/strict'
import test from 'node:test'
import { establishWebSession, responseText } from './schulnetz-web.mjs'

const response = (bytes, contentType) => new Response(bytes, { headers: contentType ? { 'content-type': contentType } : {} })

test('responseText decodes the declared charset instead of always reading UTF-8', async () => {
  const latin1 = Buffer.from('Prüfung Zürich', 'latin1')
  assert.equal(await responseText(response(latin1, 'text/html; charset=ISO-8859-1')), 'Prüfung Zürich')
  assert.equal(await responseText(response(latin1, 'text/html; charset="windows-1252"')), 'Prüfung Zürich')
  assert.equal(await responseText(response(Buffer.from('Prüfung', 'utf8'), 'text/html; charset=UTF-8')), 'Prüfung')
  assert.equal(await responseText(response(Buffer.from('Prüfung', 'utf8'), 'text/html')), 'Prüfung')
  assert.equal(await responseText(response(Buffer.from('Prüfung', 'utf8'), 'text/html; charset=x-unknown-9')), 'Prüfung')
  assert.equal(await responseText({ headers: new Headers(), text: async () => 'plain' }), 'plain')
})

test('a redirect to a location that is not a URL asks for an interactive sign-in instead of throwing', async () => {
  const fetchImpl = async () => new Response('', { status: 302, headers: { location: 'https://[bad' } })
  const result = await establishWebSession('https://www.schulnetz-ag.ch/aksa', {}, fetchImpl)
  assert.deepEqual(result, { needsInteraction: true, error: 'redirect' })
})
