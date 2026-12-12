# Writing mode ("Schreiben") — design

Status: design, 2026-11-15. Owner: the writing-mode branch (`feature/writing-mode`).

A page-based editor for stories (short stories to 300+ page novels), in German and English, on desktop, web and Android, synced with the existing FaNotes sync. Not a canvas: real pages, like a word processor, with tools for fiction writers.

## 1. Decisions

| Question | Decision | Why |
|---|---|---|
| Layout engine | **Own layout engine** (paragraph → lines → pages) in TypeScript, rendering positioned lines in the DOM; input through a hidden, IME-capable text sink. | Live pagination, widows/orphans, headers/footers, drop caps and two-page spreads need full control over line breaking. The same layout drives PDF export, so the export equals the screen. `contenteditable`/CodeMirror/ProseMirror flow text continuously and cannot split a paragraph across pages. |
| Android | **Same engine in a WebView** inside the native app (`WritingActivity`), with a Kotlin bridge to the vault, sync and stylus/keyboard. | One implementation of layout, autocorrect and export, identical page breaks on every device. A second native engine would take months and would paginate differently. |
| Storage | A project is a folder `Name.story/` in the vault: `story.json` (manifest), `scenes/<id>.json` (one file per scene), `bible/` (characters, places, timeline, notes), `snapshots/`. | Sync uploads only the scenes that changed; a 300-page novel is ~100 small files instead of one 2 MB file. Each file goes through the existing sync guards. |
| Paragraph-level sync | Every paragraph has a stable id, an order key and a version vector `{device: n}`. Two devices that edited the same scene are merged paragraph by paragraph in the sync engine (desktop/web `engine.ts`, Android `SyncEngine.kt`); paragraphs changed on both sides are both kept, marked for review. Deleted paragraphs leave a tombstone. | No conflict copy for the common case (different paragraphs), never a silent loss when both changed the same paragraph. |
| Deliberate cuts | The editor tells the sync engine when the user cut a scene on purpose (`markShrunk`), so the server's shrink guard does not treat a large edit as a failed load. Anything else stays guarded. | A writer deletes pages; a failed load must still never replace a scene. |
| Server | **No server change.** All new data is ordinary encrypted vault files. | The sync server never sees plaintext; nothing to deploy, nothing to roll back. An online grammar service is not used. |
| Autocorrect | Offline, bundled: Hunspell dictionaries already in FaNotes (`nspell`, `dictionary-de`, `dictionary-en`, `dictionary-en-gb`) for spelling and suggestions; a new rule engine for typography, grammar, punctuation and style in DE (incl. de-CH `ss`, « ») and EN; trigram language detection per paragraph; personal dictionary per project and global; thesaurus from OpenThesaurus (DE, LGPL) and WordNet (EN), loaded on demand. | Works offline, private, same on all platforms. |
| Fonts | Bundled OFL fonts (Literata, EB Garamond, Source Serif 4, Courier Prime, Inter) as TTF for layout and PDF embedding. | The same metrics everywhere; PDF export embeds exactly what is on screen. |
| PDF | `pdf-lib` + `@pdf-lib/fontkit` (MIT) writing each laid-out line at its position, fonts subset-embedded. | Export matches the on-screen pages, on every platform, without a print dialog. |
| DOCX / EPUB | Written with `jszip` (already a dependency): OOXML with styles, sections, headers/footers, page fields, footnotes, comments; EPUB 3 with one XHTML per chapter, nav and CSS. Import of DOCX (styles, emphasis, footnotes, breaks), Markdown and text. | No new heavy dependency; full control over styles. |
| Hyphenation | `hyphen` (ISC) with TeX patterns for de / de-CH / en-US / en-GB, used for justified text. | German justified prose needs hyphenation. |

## 2. Document model

```
story.json   { format: "fanotes-story-v1", id, title, author, language ("de" | "de-CH" | "en-US" | "en-GB"),
               page: { size: "A4"|"A5"|"Letter"|"pocket"|"manuscript"|custom, margins, mirror, header, footer,
                       pageNumbers, firstPageDifferent, startNumber },
               styles: { body, firstParagraph, heading1..3, chapterTitle, quote, dialogue, sceneBreak, poem, … },
               binder: [{ id, kind: "part"|"chapter"|"scene"|"folder", title, children, status, label, synopsis,
                          goal, include }],
               goals: { project, deadline, session, daily }, settings, dictionary: [words] }
scenes/<id>.json { format: "fanotes-story-scene-v1", id, paragraphs: [
                   { id, key /* order */, v: {device: n}, style, lang?, align?, runs: [{ text, marks }],
                     footnotes?, comments?, deleted? }] }
bible/characters/<id>.json, bible/places/<id>.json, bible/events/<id>.json   (one file per entry: no sync conflicts between entries; archived, never deleted)
progress/<writerId>.json          (per device; goals and streak sum over all devices)
snapshots/<sceneId>/<UTCstamp>-<writer>.json   (immutable, synced, so a version taken on the laptop is on the tablet)
```

Marks: bold, italic, underline, strike, small caps, superscript, subscript, font, size, colour, highlight, link, footnote ref, comment range, language. Paragraph styles are named and editable per project; direct formatting is allowed but styles come first.

## 3. Layout and editing

- Text is measured with canvas `measureText` on the bundled fonts (cached per font/size/word). Line breaking: greedy with hyphenation for left-aligned text, Knuth–Plass-lite (best of a few breakpoints) for justified text. Pages take lines until the content box is full; widows/orphans (2 lines), keep-with-next for headings, chapter starts on a new (optionally right-hand) page, drop caps take N lines.
- Soft wraps and the caret: the spaces between two lines hang at the end of the first line (never drawn, ignored by alignment and justification, like those at the end of a paragraph or before a Shift+Enter break), so each side of a wrap has an offset of its own: the caret before the spaces ends the first line, the one after them starts the next. A wrap without a space (after a hyphen, inside a long word) has one offset for both; End, a click right of the line and Up/Down into a line end then set the selection's `upstream` flag, which draws the caret at the end of its line until the selection changes. Spaces typed after a Shift+Enter are kept (indentation), the caret never leaves the content box, and the characters of a drop cap have caret positions of their own.
- Incremental: a paragraph is re-laid out only when its text, style or the page width changes; pagination re-flows from the first changed page and stops when page starts line up again. Only pages near the viewport are in the DOM.
- Views: print layout (pages), draft (continuous, no page chrome), two-page spread, zoom 50–300 %, focus mode (one paragraph or sentence lit, the rest dimmed), typewriter scrolling.
- Input: a hidden `textarea` receives keys, IME composition, dictation and pasting; selection and caret are drawn by the engine; mouse/touch/stylus hit-testing maps to (paragraph, offset). Undo/redo is transactional (typing coalesced per word, formatting and structure as one step), per scene, kept for the session.
- Find & replace across the project with case, whole word, regex and style filters; replace all as one undo step.
- Counts: words, characters (with/without spaces), pages, paragraphs, reading time (DE 230 wpm, EN 250 wpm), per scene/chapter/project and selection.

## 4. Writing assistance

- **Typing autocorrect** (per language, can be undone with one Ctrl+Z / Backspace): quotes „…“ ‚…‘ (de), «…» ‹…› (de-CH, configurable), “…” ‘…’ (en); apostrophes ’; ` - ` → ` – ` (de) / `—` (en, configurable); `...` → `…`; capital after sentence end; two initial capitals; `ß` → `ss` for de-CH; personal replacement list.
- **Spelling**: Hunspell with the project dictionary (character names, invented words) and the user's global dictionary; suggestions ranked by edit distance and frequency; ignore once/always, add to dictionary.
- **Grammar and punctuation rules** (each with id, language, category, message in both languages, examples that are unit tests): DE das/dass, seit/seid, wider/wieder (context), comma before subordinate clauses (dass, weil, obwohl, damit, nachdem, …) and before "aber/sondern/doch", noun capitalisation after articles and prepositions, nominalised verbs ("das Laufen"), "z. B."/"d. h." spacing, doubled words, missing/extra spaces, quote punctuation; EN a/an, its/it's, your/you're, their/there/they're (context), could of → could have, i → I, then/than, comma splice hint, doubled words.
- **Style hints** (off by default per category, never auto-applied): repeated words within a window, filler words, long sentences, adverb density, passive voice (EN), readability (Flesch–Amstad for DE, Flesch for EN), dialogue tag variety.
- Language: per project, overridable per paragraph and per selection; automatic detection per paragraph when "Automatisch" is chosen.
- Shown as quiet underlines (spelling red, grammar blue, style dotted), details in a side panel; nothing interrupts typing.

## 5. Story tools

Binder (parts, chapters, scenes, folders; drag to reorder; status, labels, include-in-export), corkboard (index cards with synopsis and label colours), outline (table with POV, status, words, goal), character and place sheets (fields + free text + image, linked to scenes), timeline (story-time events linked to scenes), notes linked to scenes, project/session/daily goals with streak calendar, snapshots per scene with side-by-side compare and restore, split view (manuscript + a note, character sheet or second scene), themes paper / sepia / dark / high contrast.

## 6. Export and import

PDF (from the layout; selectable page format; bookmarks per chapter; fonts embedded), DOCX (Word styles, section per chapter, headers/footers, page number fields, footnotes, comments), EPUB 3 (chapters, nav, cover, metadata, CSS), Markdown, plain text, manuscript format (Courier Prime 12 pt, double spaced, header "Name / Title / page"). Import DOCX, Markdown, text into a new project or a scene. Tests compare exported PDF page breaks with the on-screen layout and round-trip DOCX/Markdown.

## 7. FaNotes integration

A `.story` folder shows as one document in the tree, library and recent list, opens in writing mode, and can be created from "Neu → Geschichte". Full-text search indexes scenes (doc-search units per scene with the scene as the hit). Conflict page previews scene versions as text. Autosave after every pause (≤ 1 s) and on blur/close; a crash keeps the last typed text in a local journal that is replayed on open.

## 8. Quality bar and verification

- Unit tests: model, merge (version vectors, tombstones), layout (line breaks, page breaks, widows/orphans, drop caps), every autocorrect/grammar rule with DE and EN cases, language detection, export writers (DOCX XML, EPUB structure, PDF text positions), import.
- UI tests (Playwright on the web build and the Electron build): typing, IME, selection, undo, styles, pagination while typing, find/replace, binder drag, export downloads.
- Sync tests: two devices editing different and same paragraphs of one scene, offline cuts, deliberate shrink, failed load, stale device; Android `SyncEngineTest` mirrors.
- Performance: a generated 320-page novel (95k words): open-to-first-page, full layout, keystroke-to-paint p50/p95 at the start, middle and end, scroll frame times; budget p95 keystroke < 16 ms, full layout < 1.5 s. Numbers go into this file.

## 9. Milestones

1. Core: model, storage, layout engine, page editor (desktop and web), styles, views, find/replace, counts, undo.
2. Writing assistance: autocorrect, spelling, grammar/style rules, language detection, dictionaries, thesaurus.
3. Story tools: binder, corkboard, outline, bible, timeline, goals, focus, snapshots, split view.
4. Export and import with fidelity tests.
5. Sync and integration: scene merge in both engines, deliberate cuts, tree/library/search/conflict preview.
6. Android: WebView host, vault/sync bridge, touch/stylus/keyboard.
7. Performance proof, full test pass, beta for testers (desktop GitHub pre-release; Android APK/AAB for Play internal testing).

## 10. Status

### Milestone 1 (core) — 2026-11-15
Done: model and storage (`src/writing/model`, `storage.ts`), layout engine (`layout/`), editing commands, undo and saving (`editor/`), page editor UI (`ui/`), desktop channels `fanotes:story-read|write|list|create` (only inside `.story` folders), browser-vault storage, tree entry and "Neue Geschichte", crash journal.
Features: page/spread/draft views, zoom 50–300 %, paper/sepia/night, focus mode, paragraph styles (12 built in, editable), fonts, sizes, B/I/U/S, super/subscript, small caps, colour, highlight, alignment, first-line indent, drop caps, bullet lists, hyphenation (de, en-US, en-GB), widows/orphans, keep-with-next, chapter starts (optionally right-hand), manual page breaks, new scene/chapter at the caret, headers/footers with fields, footnotes at the page bottom, comments, find & replace (case, whole word, regex), word/character counts and reading time, binder with rename, page setup.
Not yet: endnotes (planned as an export option), numbered lists, table of contents, style editor for new styles (only the built-in ones), binder drag and drop (milestone 3).

Measured (web build in headless Chromium on the shared server; real fonts):
- 608-page A5 novel (184 000 words, 32 chapters): opens in 1.0–1.2 s.
- Typing in it (event timing, key to next paint, after warm-up): p50 16–40 ms, p95 40–56 ms at the start, middle and end, on a shared server (load 5–12) in headless Chromium with software rendering. Per keystroke the engine re-lays out one paragraph (about 1 ms) and, incrementally, one page (0.1 ms); the rest is the browser painting.
- Node, fixed-width measurer: 674 pages laid out from scratch in about 260 ms; one keystroke 1.9 ms including flow and layout (1 page re-paginated). 120 random edits re-paginated incrementally give exactly the pages of a full pass.

Tests: `node scripts/check-writing.mjs` (43: keys, runs, repair, merge convergence, tombstones, flow, line breaking, hyphenation, lists, drop caps, caret geometry, soft-wrap line ends for every alignment (End, Home, clicks, Up/Down), Shift+Enter indentation, pagination rules, footnotes, cache, editing commands, undo grouping, saving); `node scripts/check-writing-desktop.mjs` (real Electron under Xvfb: channels refuse paths outside `.story`, files on disk, tree entry, reopen, footnote and comment); browser end-to-end on the web build (15 checks incl. the 608-page latency run).

### Milestone 2 (writing assistance) — 2026-11-15

Offline, German and English, per paragraph (a paragraph's own language wins; otherwise it is detected from stopwords, umlauts and endings, and falls back to the story language).

- **Autocorrect while typing** (each correction is its own undo step; Backspace right after it gives back what was typed): typographic quotes per language („…“ ‚…‘, «…» ‹…› for Swiss German, “…” ‘…’, British ‘…’ “…”), apostrophes (it’s, geht’s), ellipsis, dashes from ` - ` and `--` (en dash with spaces; em dash closed up in US English), sentence capitals (not after abbreviations, ordinals, ellipses), `DIe` → `Die`, `i` → `I`, Swiss `ß` → `ss`, unambiguous typos through the app's spelling lexicon (`decideAutocorrect`), the writer's own replacements. Words in the story dictionary are never touched.
- **Checks** with underlines (red spelling, blue grammar/punctuation/typography, purple style), computed only for paragraphs on visible pages and cached per paragraph: spelling with suggestions; German das/dass, seit/seid, wider/wieder, als/wie after comparatives, nominalised verbs (`beim lesen`), lower-case nouns after articles, commas before subordinate clauses and `sondern`, `z. B.`, genitive apostrophe, unclosed quotes; English a/an (with sound exceptions), its/it’s, your/you’re, their/there, could of, then/than, `i`; both: straight quotes, `...`, spaced hyphen, double spaces, space before/missing after punctuation, repeated words (German `die die` after a comma is allowed), lower-case sentence starts.
- **Style hints** (off by default): filler words, nearby repetitions, long sentences, English passive; readability (Flesch–Amstad / Flesch) per scene.
- **UI**: click an underlined word (or right-click, or Shift+F7 for any word) for a pop-up with the explanation, suggestions, "add to story dictionary", "ignore", "turn this rule off", and synonyms (OpenThesaurus, LGPL, 48 160 German groups; WordNet 3.1, 53 060 English groups; loaded on first use). F7 opens the "Prüfen" panel: switches per check and per autocorrect feature, paragraph language, all findings of the current scene with one-click fixes, the story dictionary and ignored findings (both stored in `story.json`, so they sync).

Tests: `node scripts/check-writing-assist.mjs` (11 groups, ~150 assertions: every rule with sentences it must flag and sentences it must leave alone, autocorrect sequences typed character by character in four languages, checker cache/dictionary/ignore, thesaurus inflections); browser end-to-end on the web build (11 checks: autocorrect, Backspace undo, underlines, pop-up, dictionary, applying a comma, synonyms, panel, English paragraph); the M1 suites still pass (26 unit, 11 desktop, 15 browser; typing p95 in the 608-page novel 24–32 ms with the checker on).

### Milestone 3 (story tools) — 2026-11-15

- **Binder**: drag and drop (before/after/inside, with kind and cycle checks), a menu per node (rename, status, label colour, exclude from manuscript, move to trash). The trash is a binder folder: trashed scenes leave the manuscript and exports but their files stay and they can be dragged back. Excluded scenes stay out of the page view so the screen always equals the export; opening one explains how to include it again.
- **Areas** (toolbar): Manuskript, Pinnwand (index cards per chapter: title, synopsis, status, POV, words; drag to reorder), Übersicht (outline table with synopsis, POV, status, words, chapter and scene goals with progress), Figuren and Orte (sheets with role, aliases, colour, free fields, notes, and "appears in": scenes that name the entry, have it as POV or link it), Zeitleiste (events in story time with "when", linked scenes, characters and places, reorder), Ziele (project goal and deadline with words per day needed, today on all devices, this session, streak and longest streak, 16-week calendar).
- **Scene tab** in the inspector: title, synopsis, status, label, POV, characters and places, word goal, include in manuscript, linked FaNotes notes (search the vault), and versions.
- **Versions (snapshots)**: saved by hand, and automatically before a restore and before "Replace all"; side-by-side comparison with word-level changes; restoring is an ordinary, undoable edit of the scene (paragraph ids kept, newer paragraphs become tombstones), so it merges with other devices.
- **Split view**: a scene, a bible entry or a linked note next to the manuscript. **Typewriter mode** keeps the current line at a fixed height. **High-contrast** page theme. Bible names count as correctly spelled.

Tests: `node scripts/check-writing-tools.mjs` (7: binder moves/refusals, trash survives reload, link sanitizing, bible round trip and hostile input, mentions as whole words, progress per device and day, streaks, deadline maths, calendar, snapshot stamps, paragraph/word diff, restore merged with a concurrent edit from another device); browser end-to-end (14: binder drag reorders the manuscript, corkboard ↔ outline, character sheet finds both scenes, timeline, goals, version → edit → compare → restore → undo, split view, trash, everything still there after reload). Earlier suites unchanged: 26 unit, 11 assistance, 11 desktop, 15 + 11 browser; typing p95 in the 608-page novel 32–40 ms.

### Milestone 4 (export and import) — 2026-11-15

`src/writing/export/` and `src/writing/import/`; `exportStory(project, format, options)` and `importStory(bytes, fileName)`, plus `ExportDialog` / `ImportDialog` (not wired into the editor yet). Excluded nodes and the trash are left out of every export.

- **PDF** drawn from `layoutManuscript` piece by piece (pdf-lib, subset-embedded bundled fonts, kerning as TJ adjustments): headers/footers, footnotes, drop caps, lists, marks, colours, highlights, links, blank pages for right-hand chapters, mirror margins, bookmarks for parts/chapters/scenes, page labels, metadata. Endnotes per chapter or per book through the new export-only layout option `LayoutOptions.endnotes` (`layout/endnotes.ts`); unset, the layout is unchanged.
- **DOCX**: `FN<id>` paragraph styles, a section per chapter (odd page when chapters start right), PAGE/NUMPAGES/STYLEREF fields, even/first headers, footnotes or endnotes, comments, drop-cap frames, lists, `w:lang`, hyphenation.
- **EPUB 3**: XHTML per part/chapter, nav + NCX, CSS from the styles, linked footnotes/endnotes, optional fonts. **Markdown/text** with front matter, headings, emphasis, `[^n]`.
- **Import** DOCX (FaNotes styles round-trip; "Heading n"/"Überschrift n"/outline levels, footnotes, endnotes, comments, links, page breaks, scene markers), Markdown, text (chapter headings, hard-wrapped prose, Windows-1252).

Tests: `node scripts/check-writing-export.mjs` (12; the PDF is read back piece by piece: runs of spaces keep their length, hanging spaces are not drawn). 639-page novel (132 000 words, Node, fontkit measurer): layout 0.3–0.5 s, PDF 1.1–1.6 s, 1.6 MB, peak RSS ~260–360 MB on the shared server.

### Milestone 5 (sync and integration) — 2026-11-15

- **Sync, desktop/web** (`src/lib/sync/engine.ts` + `src/writing/syncMerge.ts`): when both sides changed a story file, `scenes/<id>.json` is merged paragraph by paragraph (`mergeScenes`; footnotes/comments by id, deterministic) and `story.json` with `mergeManifests` (newer `updatedAt` gives titles, attributes, page, goals, styles; styles only the older side has stay; binder union by node id, an older-only node stays after its older sibling; dictionary/ignored unioned; unknown fields kept). The merge is written locally and uploaded in the same cycle; no whole-file conflict copy. Bible entries (`bible/<kind>/<id>.json`, `bible/notes/<id>.md`): the newer `updatedAt` (else mtime) keeps the path, the other version is a conflict copy on every device. `progress/**`, `snapshots/**` and damaged files keep the general rules (both versions kept).
- **Guards**: every scene upload is checked against the server's copy (cached per session, else one download): a scene that lost paragraphs without tombstones is merged back before upload. A severe shrink is uploaded with the clear flag only when every server paragraph is still there as a tombstone (a cut) or, for `story.json`, the same story at least as new; otherwise the existing guard applies. A remote empty or damaged story file never replaces a valid local one.
- **Open story**: while the writing mode has a story open, App's `isSyncPathBusy` holds remote changes to its files; they are merged when it closes (live merge into the open editor is not wired yet).
- **Web**: story files (Markdown included) are stored as assets; the writing mode's saves stamp `storyAssetTimes`, so an edit of the same length is uploaded.
- **Android** (`android/core/.../sync/StorySync.kt`, `SyncEngine.kt`): the same merges and guards; checked on the shared fixtures `scripts/fixtures/writing-sync/cases.json` (`StorySyncTest`) and in `SyncEngineTest`.
- **Search**: one doc-search unit per scene (chapter and scene title, synopsis, live paragraphs; trash left out) and per bible entry; hits carry `sceneId`; App calls `requestStoryReveal` (`src/writing/reveal.ts`) before opening the story.
- **Conflict page**: scenes, `story.json` and bible sheets preview as text (`storyPreview`), titled "Story · scene/outline/…".

Tests: `node scripts/check-writing-sync.mjs` (13 groups; `--write` regenerates the fixtures).

### Milestone 6 (Android tablet) — 2026-11-15

The Android app opens `Name.story` folders (shown as one document with a book icon) in `WritingActivity`: a WebView that loads the same writing mode as desktop and web from the APK's assets (`writing.html`, built by `scripts/build-android-writing.mjs`; the release job builds it before Gradle). Story files go through `window.FaNotesAndroid` (`StoryBridge`) with the desktop's path rules (`StoryFiles` in `android/core`: JSON/Markdown only, inside `.story`, three folders deep, 16 MiB, no absolute paths, unit tested). Exports are written next to the story in the vault. Touch: a swipe scrolls, a tap places the caret and opens the on-screen keyboard; the Android back button saves before closing. While a story is open its folder is held busy for sync (merged on the next open); closing triggers a sync.

Verified: Kotlin `StoryFilesTest`, `StorySync*` and census tests, `:app:compileDebugKotlin`; the stand-alone page in Chromium at tablet size with touch input and a fake bridge (8 checks: create, tap → keyboard focus, typing, autosave through the bridge, swipe scrolls without selecting, back saves then closes, reopen). Not yet run on a physical tablet or emulator.

### Milestone 7 (verification and shipping) — 2026-11-15

- Performance (superseded by the benchmark below, 2026-12-12): 608-page A5 novel (184 000 words) opens in about 3.5 s on the loaded shared server; typing p95 24–48 ms at start and end with checking on; full layout in Node 0.3–1.1 s, one keystroke re-paginates one page; PDF export of a 639-page novel 1.1–1.6 s.
- CI: `.github/workflows/writing-mode.yml` runs the type check, all writing checks (unit, assistance, story tools, export/import, sync), sync and document search, and the Kotlin story/sync tests on pull requests.
- Fixes found by the Rust port (PR #1141): stale footnote layout after an incremental edit, Object.prototype names as style ids, text cut inside an emoji.

### Typing performance: benchmark and numbers — 2026-12-12

**Method.** `npm run check:writing-perf` (`scripts/check-writing-mode-perf-electron.mjs`) generates a German novel of 608 A5 pages (164 278 words, 32 chapters × 3 scenes, headings, dialogue, some emphasis; the same book every run), puts it in a temp vault next to a note, opens it from the file tree of the real desktop app (Electron under Xvfb, temp profile, default settings) and types with real key events through the DevTools protocol at ~11 keys/s:
- *input → paint* per key: from the keydown's `timeStamp` to the end of the frame that shows the edit (rAF + a message posted from it, armed after the editor's handler and React's render). It includes the wait for the next vsync (on average half a frame at 60 Hz), so a perfect editor still shows ~8–17 ms here. *work* leaves that wait out: the key's JS (handler + render) plus that frame's own style/layout/paint.
- Scenarios: typing at the start (first paragraph), middle (chapter 16 from the binder) and end (Ctrl+End), Enter (a new paragraph, then a word), Backspace (63 keys), typing deep in the book (85 %, wheel-scrolled, clicked), pasting a paragraph (a `paste` event with a DataTransfer; the renderer may not write the system clipboard). p50/p95/p99, Event Timing (interactions ≥ 16 ms), long tasks; open time (click → first page painted); a synthesized wheel scroll over ~25 pages (frame intervals, dropped frames).
- Afterwards the story is closed and the scene files are checked: every typed sentence, paste and new paragraph is on disk, the sentence deleted with Backspace is gone, no generated paragraph is lost.
- Options: `--runs N` (median of runs), `--throttle X` (Chromium CPU throttling, for comparable numbers on a loaded machine), `--reduce-motion`, `--profile DIR` / `--trace DIR` (CPU profile / Chromium trace per scenario), `--json FILE`, `--baseline FILE --max-ratio R`.

**Numbers** (p50 / p95 / p99 in ms, input → paint; median of 3 runs). GitHub `ubuntu-24.04` runner (4 CPUs, idle), main before this change (run 48899240562) and after it (run 48900225108):

| scenario | main | after |
|---|---|---|
| typing, start | 7.5 / 12.1 / 16.1 | 7.3 / 11.0 / 14.1 |
| typing, middle | 7.4 / 11.7 / 18.3 | 7.0 / 11.9 / 19.5 |
| typing, end | 7.1 / 14.8 / 19.8 | 6.8 / 11.0 / 16.9 |
| typing, deep in the book | 8.0 / 12.2 / 19.1 | 7.0 / 10.5 / 17.7 |
| Enter | 19.8 / 26.0 / 27.4 | 15.1 / 20.9 / 21.4 |
| Backspace | 7.3 / 11.5 / 15.6 | 6.9 / 10.3 / 16.0 |
| paste a paragraph | 10.5 / 12.4 / 12.5 | 8.9 / 11.6 / 12.3 |
| open | 1049 ms | 876 ms |
| scroll | 60 fps, 0 dropped | 60 fps, 0 dropped |

The shared development server (8 CPUs, load average 4.5–10.5 during the runs; main and this branch alternated run by run), without and with a fixed CPU throttle ×4:

| scenario | main ×1 | after ×1 | main ×4 | after ×4 |
|---|---|---|---|---|
| typing, start | 11.9 / 28.2 / 39.7 | 12.5 / 29.4 / 44.1 | 44.7 / 75.0 / 94.9 | 39.3 / 63.4 / 83.0 |
| typing, middle | 10.7 / 28.1 / 37.8 | 12.2 / 26.0 / 35.2 | 43.1 / 71.9 / 97.3 | 35.3 / 68.0 / 76.2 |
| typing, end | 11.9 / 26.3 / 39.3 | 11.4 / 24.0 / 29.6 | 40.0 / 72.3 / 99.8 | 32.4 / 65.6 / 82.1 |
| typing, deep | 12.3 / 32.6 / 43.1 | 14.8 / 29.0 / 32.1 | 46.6 / 78.6 / 89.6 | 35.6 / 66.2 / 97.7 |
| Enter | 25.0 / 52.6 / 58.9 | 21.4 / 38.2 / 45.0 | 72.3 / 110.9 / 119.2 | 50.3 / 76.6 / 97.2 |
| Backspace | 12.0 / 28.8 / 34.7 | 10.8 / 27.0 / 33.2 | 41.9 / 73.4 / 93.3 | 35.0 / 73.3 / 90.8 |
| paste | 14.1 / 27.3 / 27.6 | 12.7 / 32.3 / 32.6 | 51.1 / 94.2 / 97.5 | 42.8 / 74.2 / 77.4 |

Against the budget (p95 < 16 ms): typing, Backspace and paste meet it on an idle 4-CPU machine (p95 10–12 ms, main-thread work p95 7–8 ms); Enter does not yet (p95 21 ms: a new paragraph moves every following line on the pages in view, and the caret scroll forces a layout). On the loaded shared server nothing meets it, before or after: there p95 is dominated by CPU contention (the earlier 24–48 ms on this server were the same effect).

**What was slow and what changed** (profiles and traces from the benchmark):
- Per keystroke, `layoutManuscript` looked at all ~2 450 blocks (cache lookups, footnote numbering, cache pruning, change scans): ~2 ms of a one-paragraph edit. Blocks before and after the edited range are now reused by identity (`paginate.ts`; footnote references in the edited range, edited footnote bodies, other styles/language/measurer/hyphenators and endnotes take the full path).
- Enter, paste and joining paragraphs re-paginated from the edit to the end of the book (up to 17 ms at its start in Node); pages after the edit are now reused with shifted block indices once a page starts where it did before. Adding or removing a paragraph rebuilt the whole flow with new block objects; now only the edited scene's blocks are rebuilt (`withScene` → `spliceScene`), and `buildFlow` keeps unchanged blocks when it rebuilds (undo/redo, sync merges, binder edits).
- With "reduce motion" on, every word whose position changed started a 0.001 ms CSS transition (~15 per key, plus style work every frame); the manuscript pages take no transitions now (`motion.css`).
- Found by the benchmark: in a vault without notes, the startup scan creates "Erste Notiz" and opens it a few seconds after start; its editor took the focus from an open story and swallowed the typing. The note editor gets no focus while a story is open (`App.tsx`).
- Tried without effect (kept out): `contain: strict` per page, a compositing layer per page, `touch-action: auto` on the pages. What remains per keystroke is Blink's style/layout/paint/layerize of the changed lines (each word is an absolutely positioned span), ~4–8 ms on these machines.

**CI**: `.github/workflows/writing-mode-perf.yml` runs the benchmark 3 times on pull requests that touch the writing mode and fails when a scenario's median p95, the open time or the scroll frame p95 is above twice the runner baseline in `scripts/fixtures/writing-perf-baseline.json` (the "after" column above). The 16 ms budget itself is not enforced there: shared runners vary too much. After a deliberate change in speed, update the baseline from the workflow's `writing-perf` artifact. The baseline only fits an idle runner: on the loaded shared server the typing p95 is 2–3× higher, so run the benchmark there without `--baseline` and compare against main measured in the same session.

### Live merge while a story is open (desktop and web)
While a story is open, sync may write its scenes (`scenes/*.json`) and `story.json` only when the editor has nothing unsaved and is not saving (`src/writing/liveSync.ts`, asked by `isSyncPathBusy` in `App.tsx`). After sync wrote them, the editor reads them and merges them into the open document paragraph by paragraph (`WritingController.absorb`). Unsaved edits are stamped against the version they were made from first, so they win over older text and paragraphs that only the other device has are not taken for deletions. Every save also reads the file on disk and merges it when it is not what this editor last wrote, so a version that arrived in between is never written over. The bible, progress, snapshots and the recovery journal of the open story still wait until it is closed. 
On Android the same rules apply, but sync is native and cannot ask the WebView synchronously, so the editor pushes its state: `src/writing/androidLive.ts` calls `FaNotesAndroid.storyBusy(dirty || saving)` on every change, and `OpenStoryGate` (`android/core`) holds the open story's scenes and `story.json` only while that is true. Until the first report, after a page reload, or when a report fails, they count as busy; every other file of the story waits until close. The Kotlin engine re-checks busy right before it writes (after the download, as the TypeScript engine does). After sync wrote live files, `WritingActivity` calls `window.fanotesStoryWritten([...])` on the main thread, which runs the same read-and-`absorb` path as on desktop.
