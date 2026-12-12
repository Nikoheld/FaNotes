// The synthetic ~600-page German novel of the writing-mode benchmarks (check-writing-mode-perf-electron.mjs,
// check-writing-pagination-stable-electron.mjs), written as a `.story` folder.
import fs from 'node:fs'
import path from 'node:path'

// ── The synthetic novel ─────────────────────────────────────────────────────
// Real German sentences, so the spelling and grammar checks underline about as much as in a real
// manuscript (not every word). Deterministic: the same book on every run and machine.
const SENTENCES = [
  'Der Regen hatte am frühen Morgen aufgehört, und über den Dächern lag ein heller Dunst.',
  'Sie stand lange am Fenster und sah den Leuten zu, die mit ihren Schirmen über den Platz eilten.',
  'Niemand im Haus wusste, wann der alte Herr zurückkommen würde.',
  'Auf dem Tisch lagen noch die Briefe, die er nie geöffnet hatte.',
  'Er nahm den Mantel vom Haken, zögerte einen Augenblick und ging dann doch hinaus.',
  'Die Strasse führte an der Mühle vorbei bis hinunter zum See.',
  'Im Garten blühten die letzten Rosen, obwohl es schon Oktober war.',
  'Sie erinnerte sich an den Sommer, in dem sie zum ersten Mal allein gereist war.',
  'Das Licht in der Küche flackerte, als ob jemand an der Leitung gerüttelt hätte.',
  'Er wartete, bis die Schritte auf der Treppe verklungen waren.',
  'Hinter dem Hügel begann der Wald, dunkel und still.',
  'Seine Hände zitterten, aber seine Stimme blieb ruhig.',
  'Die Kinder spielten im Hof, und ihr Lachen drang bis in die Stube.',
  'Am Abend kam der Wind auf und trieb die Blätter vor sich her.',
  'Sie hatte das Gefühl, dass sich etwas verändert hatte, ohne sagen zu können, was es war.',
  'Der Zug fuhr pünktlich ab, doch er sass nicht darin.',
  'In der Ferne hörte man die Glocken der Kirche.',
  'Es roch nach frischem Brot und nach Holz, das im Ofen brannte.',
  'Ihre Mutter hatte immer gesagt, dass man Geheimnisse nicht lange bewahren kann.',
  'Er legte das Buch beiseite und löschte das Licht.',
  'Die Nacht war kalt, und der Mond stand hoch über den Feldern.',
  'Niemand sprach ein Wort, bis der Wagen vor dem Tor hielt.',
  'Sie zählte die Tage bis zu seiner Rückkehr und hörte irgendwann damit auf.',
  'Auf der Brücke blieb er stehen und sah dem Wasser nach.',
  'Das Haus am Ende der Strasse stand seit Jahren leer.',
  'Sie fand den Schlüssel unter einem Stein neben der Tür.',
  'Er hatte sich vorgenommen, ihr alles zu erzählen, aber dann fehlte ihm der Mut.',
  'Der Arzt kam erst gegen Mittag und blieb nicht lange.',
  'Über dem Dorf zogen schwere Wolken auf.',
  'Sie lachte, doch in ihren Augen lag etwas Trauriges.',
]
const DIALOGUE = [
  '„Kommst du morgen wieder?“, fragte sie leise.',
  '„Ich weiss es nicht“, sagte er und wandte sich ab.',
  '„Hast du die Briefe gelesen?“',
  '„Wir hätten früher gehen sollen“, meinte der Vater.',
  '„Sei still und hör zu.“',
  '„Das ist nicht deine Schuld“, antwortete sie nach einer Weile.',
]
const EMPHASIS = ['niemals', 'genau dort', 'heute', 'alles', 'ein einziges Mal']

let random = () => 0
const pick = (list) => list[Math.floor(random() * list.length)]
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
// Order keys `b` + two base-62 digits: up to 3844 paragraphs per scene, in order.
const orderKey = (index) => `b${DIGITS[Math.floor(index / 62)]}${DIGITS[index % 62]}`
const id = (prefix, n) => `${prefix}${String(n).padStart(8, '0')}`

export const makeNovel = ({ chapters = 32, scenesPerChapter = 3, targetWords = 161_000 } = {}) => {
  // The same seed for every run, so every run types into the same book.
  let seed = 0x2f6b1a
  random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  const wordsPerScene = targetWords / (chapters * scenesPerChapter)
  const binder = []
  const scenes = []
  let paragraphCount = 0
  let words = 0
  for (let chapter = 1; chapter <= chapters; chapter += 1) {
    const children = []
    for (let sceneIndex = 1; sceneIndex <= scenesPerChapter; sceneIndex += 1) {
      const sceneId = id('scene', chapter * 10 + sceneIndex)
      const paragraphs = []
      let sceneWords = 0
      const push = (style, runs) => {
        paragraphCount += 1
        paragraphs.push({ id: id('para', paragraphCount), key: orderKey(paragraphs.length), v: { bench0001: 1 }, style, runs })
        sceneWords += runs.map((run) => run.text).join('').split(/\s+/u).filter(Boolean).length
      }
      if (sceneIndex > 1 && random() < 0.5) push('heading', [{ text: `${pick(['Am Morgen', 'Später', 'In der Stadt', 'Am See', 'Die Nacht'])} ${sceneIndex}` }])
      let first = true
      while (sceneWords < wordsPerScene) {
        if (!first && random() < 0.18) { push('dialogue', [{ text: pick(DIALOGUE) }]); continue }
        const sentences = Array.from({ length: 3 + Math.floor(random() * 6) }, () => pick(SENTENCES))
        const text = sentences.join(' ')
        let runs = [{ text }]
        if (random() < 0.25) {
          // An emphasised phrase in the middle of the paragraph.
          const at = text.indexOf(' ', Math.floor(text.length / 2))
          const word = pick(EMPHASIS)
          runs = [{ text: text.slice(0, at + 1) }, { text: word, m: random() < 0.8 ? { i: true } : { b: true } }, { text: ` ${text.slice(at + 1)}` }]
        }
        push(first ? 'first' : 'body', runs)
        first = false
      }
      words += sceneWords
      scenes.push({ format: 'fanotes-story-scene-v1', id: sceneId, paragraphs })
      children.push({ id: sceneId, kind: 'scene', title: `Szene ${sceneIndex}`, status: 'draft' })
    }
    binder.push({ id: id('chapter', chapter), kind: 'chapter', title: `Kapitel ${chapter}`, children })
  }
  const now = new Date('2026-12-01T10:00:00Z').toISOString()
  const manifest = {
    format: 'fanotes-story-v1', id: 'story00000001', title: 'Roman', author: 'Benchmark', language: 'de',
    page: { size: 'A5' }, styles: {}, binder, goals: {}, dictionary: [], createdAt: now, updatedAt: now,
  }
  return { manifest, scenes, words, paragraphs: paragraphCount }
}

/** Writes the novel as `<vault>/<name>.story` and returns it. */
export const writeNovel = (vault, name = 'Roman') => {
  const novel = makeNovel()
  const storyDir = path.join(vault, `${name}.story`)
  fs.mkdirSync(path.join(storyDir, 'scenes'), { recursive: true })
  fs.writeFileSync(path.join(storyDir, 'story.json'), `${JSON.stringify(novel.manifest)}\n`)
  for (const scene of novel.scenes) fs.writeFileSync(path.join(storyDir, 'scenes', `${scene.id}.json`), `${JSON.stringify(scene)}\n`)
  return novel
}
