// HTML entities in scraped Schulnetz pages. Synthetic markup only.
import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeHtmlEntities, parseKontoauszug, parseStartMessages, parseTeacherAbsences } from './schulnetz-logic.mjs'

test('decodeHtmlEntities handles named, decimal and hex entities in one pass', () => {
  assert.equal(decodeHtmlEntities('Pr&uuml;fung &amp; M&#228;rz &#x4F;k'), 'Prüfung & März Ok')
  assert.equal(decodeHtmlEntities('&amp;uuml;'), '&uuml;')
  assert.equal(decodeHtmlEntities('a&nbsp;b&#160;c'), 'a b c')
  assert.equal(decodeHtmlEntities('&bogus; &#0; &#1114112; &#xD800; &'), '&bogus; &#0; &#1114112; &#xD800; &')
})

test('statement rows and start messages show decoded text, not entities', () => {
  const konto = '<table><tr><td>03.11.2026<td>Kopierkarte f&uuml;r &quot;Zeichnen&quot;<td>-5.00<td>12.40</table>'
  assert.deepEqual(parseKontoauszug(konto), [{ date: '03.11.2026', label: 'Kopierkarte für "Zeichnen"', amount: '-5.00', balance: '12.40' }])
  const start = '<div class="mitteilung">Schulschluss &auml;ndert sich &ndash; siehe Aula &amp; Sekretariat</div>'
  assert.deepEqual(parseStartMessages(start), ['Schulschluss ändert sich – siehe Aula & Sekretariat'])
  const card = '<a href="index.php?pageid=1">x</a><div>Abwesende Lehrpersonen: Frau M&uuml;ller<br>Herr G&#246;tz<br>---</div>'
  assert.deepEqual(parseTeacherAbsences(card).absent, ['Frau Müller', 'Herr Götz'])
})

test('the read-only allow-list rejects encoded action names and repeated page ids', async () => {
  const { schulnetzCallAllowed } = await import('./schulnetz-logic.mjs')
  const base = 'https://www.schulnetz-ag.ch/aksa/index.php'
  assert.equal(schulnetzCallAllowed('GET', `${base}?pageid=21311&id=abc&transid=def`), true)
  assert.equal(schulnetzCallAllowed('GET', `${base}?pageid=21311&act%69on=confirm`), false)
  assert.equal(schulnetzCallAllowed('GET', `${base}?pageid=21311&%41ction=confirm`), false)
  assert.equal(schulnetzCallAllowed('GET', `${base}?pageid=21311&pageid=2%33118`), false)
  assert.equal(schulnetzCallAllowed('GET', `${base}?pageid=21311&pageid=1`), false)
})

test('scheduler fields decode numeric and umlaut entities too', async () => {
  const { parseSchedulerXml } = await import('./schulnetz-logic.mjs')
  const xml = '<data><event id="7"><start_date>2026-11-10 08:15</start_date><end_date>2026-11-10 09:00</end_date><text>K&#252;nste &amp;amp; Gestaltung &amp; M&#xE4;rchen</text><fachkuerzel>KUG</fachkuerzel></event></data>'
  assert.equal(parseSchedulerXml(xml)[0].text, 'Künste &amp; Gestaltung & Märchen')
})
