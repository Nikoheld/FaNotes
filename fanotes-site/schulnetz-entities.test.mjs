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
