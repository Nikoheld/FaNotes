/**
 * The AI action set. Actions work on the selection, or on the whole note when nothing is selected.
 * Groups: rewrite (replace text), understand (answers), study (cards, quiz), organise (structure, links, marks).
 */

export type AiActionGroup = 'rewrite' | 'understand' | 'study' | 'organise' | 'custom'
/**
 * edit: replaces the text (reviewed as a diff). insert: adds text. answer: shown in the card only. cards: flashcards to pick.
 * marks: passages to highlight. construct: a geometry construction plan drawn as ink (lib/aiConstruct).
 */
export type AiActionKind = 'edit' | 'insert' | 'answer' | 'cards' | 'marks' | 'construct'
export type AiSource = 'note' | 'pdf' | 'ink'
export type AiActionIcon =
  | 'spell' | 'sparkles' | 'shorter' | 'longer' | 'tone' | 'simple' | 'translate'
  | 'explain' | 'solution' | 'summary' | 'question' | 'cards' | 'quiz' | 'structure' | 'links' | 'highlight' | 'transcribe' | 'construct' | 'custom'

export type AiActionOption = { key: 'tone' | 'language'; choices: ReadonlyArray<{ value: string; label: readonly [string, string]; prompt: string }>; fallback: string }

export type AiActionDef = {
  id: string
  group: AiActionGroup
  kind: AiActionKind
  icon: AiActionIcon
  title: readonly [string, string]
  hint: readonly [string, string]
  option?: AiActionOption
  /** The user types something first (a question). */
  needsInput?: boolean
  /** Which kinds of content it works on. Edits need a note that can be edited. */
  sources: readonly AiSource[]
  /** Needs the picture of handwriting instead of text. */
  needsImage?: boolean
  temperature: number
  /** The task sentence(s) for the model. */
  task: string
}

const TONES: AiActionOption = {
  key: 'tone',
  fallback: 'neutral',
  choices: [
    { value: 'formal', label: ['Formell', 'Formal'], prompt: 'formal and professional' },
    { value: 'friendly', label: ['Freundlich', 'Friendly'], prompt: 'warm, friendly and approachable' },
    { value: 'neutral', label: ['Sachlich', 'Neutral'], prompt: 'neutral, factual and objective' },
    { value: 'confident', label: ['Überzeugend', 'Confident'], prompt: 'confident and persuasive' },
    { value: 'casual', label: ['Locker', 'Casual'], prompt: 'relaxed and conversational' },
  ],
}

const LANGUAGES: AiActionOption = {
  key: 'language',
  fallback: 'en',
  choices: [
    { value: 'en', label: ['Englisch', 'English'], prompt: 'English' },
    { value: 'de', label: ['Deutsch', 'German'], prompt: 'German' },
    { value: 'fr', label: ['Französisch', 'French'], prompt: 'French' },
    { value: 'es', label: ['Spanisch', 'Spanish'], prompt: 'Spanish' },
    { value: 'it', label: ['Italienisch', 'Italian'], prompt: 'Italian' },
    { value: 'pt', label: ['Portugiesisch', 'Portuguese'], prompt: 'Portuguese' },
    { value: 'ja', label: ['Japanisch', 'Japanese'], prompt: 'Japanese' },
    { value: 'zh', label: ['Chinesisch', 'Chinese'], prompt: 'Simplified Chinese' },
  ],
}

const TEXT_SOURCES = ['note', 'pdf'] as const

export const AI_ACTIONS: readonly AiActionDef[] = [
  // Rewrite
  { id: 'fix', group: 'rewrite', kind: 'edit', icon: 'spell', title: ['Rechtschreibung & Grammatik', 'Fix spelling & grammar'], hint: ['Tippfehler und Zeichensetzung, sonst nichts', 'Typos and punctuation, nothing else'], sources: TEXT_SOURCES, temperature: 0.1,
    task: 'Fix spelling, grammar, punctuation and obvious typos only. Keep Swiss spelling (ss, never ß), wording, style, terminology, names, numbers, formulas, code and meaning.' },
  { id: 'clarity', group: 'rewrite', kind: 'edit', icon: 'sparkles', title: ['Klarer formulieren', 'Improve clarity'], hint: ['Besserer Lesefluss, gleicher Ton', 'Better flow, same voice'], sources: TEXT_SOURCES, temperature: 0.3,
    task: "Rewrite for clarity and flow: remove filler, untangle awkward sentences and tighten wording. Keep the meaning, roughly the same length and the author's voice." },
  { id: 'shorter', group: 'rewrite', kind: 'edit', icon: 'shorter', title: ['Kürzer', 'Shorter'], hint: ['Etwa halb so lang, alle Kernaussagen bleiben', 'About half as long, all key points kept'], sources: TEXT_SOURCES, temperature: 0.2,
    task: 'Cut the text to about half its length: remove examples, repetition and filler, keep every key fact, number and name. Keep headings and lists where they still make sense. The result must be clearly shorter, not just reworded.' },
  { id: 'longer', group: 'rewrite', kind: 'edit', icon: 'longer', title: ['Ausführlicher', 'Longer'], hint: ['Etwas mehr Erklärung, nichts Erfundenes', 'A bit more detail, nothing invented'], sources: TEXT_SOURCES, temperature: 0.4,
    task: 'Expand the text to about 1.5 times its length (never more than double): spell out what is only hinted at with connecting sentences and short explanations. Add no facts, numbers or names that you are not sure about.' },
  { id: 'tone', group: 'rewrite', kind: 'edit', icon: 'tone', title: ['Ton ändern', 'Change tone'], hint: ['Formell, freundlich, sachlich …', 'Formal, friendly, neutral …'], sources: TEXT_SOURCES, option: TONES, temperature: 0.4,
    task: 'Rewrite the text in a {option} tone. Keep the content, facts and structure the same.' },
  { id: 'simplify', group: 'rewrite', kind: 'edit', icon: 'simple', title: ['Einfach erklärt', 'Explain simply'], hint: ['Kurze Sätze, Alltagssprache', 'Short sentences, plain words'], sources: TEXT_SOURCES, temperature: 0.3,
    task: 'Rewrite the text in plain language for a beginner: short sentences, everyday words, and a brief explanation in the same sentence for each technical term. Keep the meaning and the structure; add no new facts.' },
  { id: 'translate', group: 'rewrite', kind: 'edit', icon: 'translate', title: ['Übersetzen', 'Translate'], hint: ['In eine andere Sprache, Format bleibt', 'Into another language, formatting kept'], sources: TEXT_SOURCES, option: LANGUAGES, temperature: 0.1,
    task: 'Translate the text into {option}. Keep names, code, formulas, URLs and link targets unchanged. Translate link labels and headings, not the Markdown around them.' },
  // Understand
  { id: 'explain', group: 'understand', kind: 'answer', icon: 'explain', title: ['Erklären', 'Explain'], hint: ['Kern zuerst, dann Beispiel', 'Core idea first, then an example'], sources: ['note', 'pdf', 'ink'], temperature: 0.3,
    task: 'Explain the material to a student. Start with the core idea in one sentence, then add details or a short example if they help. If the material is a question, answer it first. If it is a task, explain what it asks and which idea leads to the solution, without working it out in full. Do not correct or rewrite the material. At most 150 words.' },
  { id: 'solve', group: 'understand', kind: 'answer', icon: 'solution', title: ['Lösung geben', 'Give solution'], hint: ['Schritt für Schritt bis zum Resultat', 'Step by step to the result'], sources: ['note', 'pdf', 'ink'], temperature: 0.1,
    task: 'Solve every task or question in the material and show the way to the result. Number the steps; each step says in one short sentence what is done and why, followed by its calculation in LaTeX on a line of its own ($$...$$). Check the result, then end with the result in bold on the last line. If something needed is missing or unreadable, name it instead of guessing. If the material contains no task, say so in one sentence.' },
  { id: 'summarize', group: 'understand', kind: 'insert', icon: 'summary', title: ['Zusammenfassen', 'Summarize'], hint: ['Kurz und mit allen Kernpunkten', 'Short, with every key point'], sources: ['note', 'pdf', 'ink'], temperature: 0.2,
    task: 'Summarize the material in its own language in 3 to 6 short bullet points, fewer for short material (one sentence for a very short one). Cover every key point; add nothing that is not in the material and do not comment on it.' },
  { id: 'ask', group: 'understand', kind: 'answer', icon: 'question', title: ['Fragen', 'Ask'], hint: ['Eine Frage zu Auswahl oder Notiz', 'A question about the selection or note'], needsInput: true, sources: ['note', 'pdf', 'ink'], temperature: 0.2,
    task: "Answer the user's question about the material. Use the material first; if the answer is not in it, say so briefly and then answer from general knowledge, marked as such. Be concise." },
  // Study
  { id: 'flashcards', group: 'study', kind: 'cards', icon: 'cards', title: ['Karteikarten', 'Flashcards'], hint: ['Fragen mit Antworten, du wählst aus', 'Question and answer cards you pick from'], sources: ['note', 'ink'], temperature: 0.3,
    task: 'Create 3 to 12 flashcards from the material, one per important fact or concept, fewer if the material has little. Each question must make sense on its own (never refer to "the note" or "the text"); each answer is one or two sentences. Use only facts from the material, no duplicates. Reply with JSON only: {"cards":[{"q":"question","a":"answer"}]}.' },
  { id: 'quiz', group: 'study', kind: 'insert', icon: 'quiz', title: ['Quiz', 'Quiz'], hint: ['Multiple-Choice zum Üben', 'Multiple choice to practise'], sources: ['note'], temperature: 0.4,
    task: 'Write 3 to 6 multiple-choice questions that test understanding of the material. Each has 4 options with exactly one correct answer. Use only facts from the material, in its language, no duplicate questions. Reply with JSON only: {"questions":[{"question":"…","options":["…","…","…","…"],"answer":0,"explanation":"one short sentence"}]} where "answer" is the 0-based index of the correct option.' },
  // The model only plans; lib/aiConstruct computes and draws (the task text is its own system prompt there).
  { id: 'construct', group: 'study', kind: 'construct', icon: 'construct', title: ['Konstruieren', 'Construct'], hint: ['Geometrie mit Zirkel und Lineal als Tinte', 'Compass-and-ruler geometry as ink'], sources: ['note', 'ink'], temperature: 0.1,
    task: 'Construct the geometry task as a construction plan.' },
  // Organise
  { id: 'structure', group: 'organise', kind: 'edit', icon: 'structure', title: ['Markdown strukturieren', 'Structure as Markdown'], hint: ['Überschriften, Listen, Absätze', 'Headings, lists, paragraphs'], sources: ['note'], temperature: 0.1,
    task: 'Improve the Markdown structure: add headings (## and ###) where sections begin, split overly long paragraphs, turn enumerations into lists, fix heading levels. Add headings only where the text has clearly separate sections; short texts get none. Copy the text word for word and change only headings, line breaks and list markers: every sentence of the input must appear in the output.' },
  { id: 'links', group: 'organise', kind: 'edit', icon: 'links', title: ['Intelligent verlinken', 'Smart links'], hint: ['Erwähnungen mit vorhandenen Notizen verbinden', 'Link mentions to existing notes'], sources: ['note'], temperature: 0.1,
    task: 'Link mentions of the notes listed under KNOWN NOTES using wikilinks: [[Note name]], or [[Note name|shown text]] when the text uses another form. Use exactly the names from the list, link only the first mention in each section, link sparingly, and never link inside code, headings or existing links. Change nothing else.' },
  { id: 'important', group: 'organise', kind: 'marks', icon: 'highlight', title: ['Wichtiges markieren', 'Highlight key points'], hint: ['Zentrale Stellen mit dem Textmarker', 'Key passages with the highlighter'], sources: ['note', 'pdf'], temperature: 0.1,
    task: 'Pick the most important passages (at most 12) that a student should highlight. Each quote must be copied verbatim, character for character, from a single line of the material; do not rewrite or shorten inside a quote. Reply with JSON only: {"marks":[{"quote":"verbatim passage"}]}.' },
  { id: 'transcribe', group: 'organise', kind: 'insert', icon: 'transcribe', title: ['Handschrift abtippen', 'Transcribe handwriting'], hint: ['Als Text in die Notiz einfügen', 'Insert as text into the note'], sources: ['ink'], needsImage: true, temperature: 0.1,
    task: 'Transcribe the handwriting in the image exactly as written into Markdown. Keep line breaks and lists, write formulas in LaTeX ($...$), and write [unclear] for words you cannot read. Do not correct, explain or add anything.' },
]

export const GROUP_ORDER: readonly AiActionGroup[] = ['rewrite', 'understand', 'study', 'organise', 'custom']
export const GROUP_TITLES: Record<AiActionGroup, readonly [string, string]> = {
  rewrite: ['Umschreiben', 'Rewrite'],
  understand: ['Verstehen', 'Understand'],
  study: ['Lernen', 'Study'],
  organise: ['Ordnen', 'Organise'],
  custom: ['Eigene', 'Custom'],
}

/** The three actions offered up front, in this order. Every other action is behind "More". */
export const FRONT_ACTIONS = ['ask', 'explain', 'solve'] as const
export const isFrontAction = (id: string) => (FRONT_ACTIONS as readonly string[]).includes(id)

export const actionById = (id: string): AiActionDef | undefined => AI_ACTIONS.find((action) => action.id === id)

/** `drawing`: a drawing board is open that can take a construction (lib/aiConstruct/bridge.ts). */
export type AvailabilityContext = { source: AiSource; editable: boolean; hasText: boolean; drawing?: boolean }

/** Whether an action can run here. Edits and inserts need a note that can be edited; in PDFs they show the answer only. */
export const isAvailable = (def: AiActionDef, context: AvailabilityContext): boolean => {
  if (!def.sources.includes(context.source)) return false
  if (def.kind === 'construct') return context.drawing === true && context.editable
  if (def.needsImage && context.source !== 'ink') return false
  if (def.id === 'important') return context.source === 'pdf' || context.editable
  if (!context.editable && (def.kind === 'cards' || def.id === 'structure' || def.id === 'links' || def.id === 'quiz')) return false
  return true
}

/** What the card does with the result in this context. Read-only contexts show edits as plain answers with a copy button. */
export const effectiveKind = (def: AiActionDef, context: AvailabilityContext): AiActionKind => {
  if (def.kind === 'construct') return 'construct'
  if (def.kind === 'marks') return 'marks'
  if (context.source === 'pdf' && def.kind !== 'answer') return 'answer'
  if (!context.editable && (def.kind === 'edit' || def.kind === 'insert')) return 'answer'
  if (context.source === 'ink' && def.kind === 'edit') return 'answer'
  return def.kind
}

export const optionLabel = (def: AiActionDef, value: string | undefined, english: boolean): string => {
  const choice = def.option?.choices.find((entry) => entry.value === (value ?? def.option?.fallback))
  return choice ? choice.label[english ? 1 : 0] : ''
}
