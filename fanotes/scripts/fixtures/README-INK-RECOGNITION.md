# Ink recognition check fixtures

`ink-recognition-cases.json` holds the cases `scripts/check-ink-recognition.mjs` runs through the
full desktop pipeline (WASM grouping/rendering/decoding plus the native `fanotes-ocr` sidecar).

- `iam-ondb-a01-001z-01`: the public IAM On-Line example line `a01-001z-01.xml`
  (`By Trevor Williams. A move`), the same pen trace as `iam-online-a01-001z-01.json`.
- `scads-test-NN`: lines from the ScaDS.AI German Line/Word Handwriting dataset
  (CC BY 4.0, DOI 10.5281/zenodo.18301532), writer-disjoint from training, with each scanned line
  traced into pen strokes. Coordinates are normalized per line and lightly simplified.

The cases are only used by the recognition check and are not shipped in FaNotes packages. A larger
private evaluation set (BRUSH, IAM and ScaDS test splits) is produced by
`scripts/ink-model/make_cases.py` and pointed at with `FANOTES_INK_CASES`.

## Evaluation harness (`npm run eval:ink-recognition`)

`scripts/eval-ink-recognition.mjs` bundles the app's `recognizeInk` (src/lib/inkRecognition.ts)
with esbuild and runs it in Node against the native `fanotes-ocr` sidecar, the same path the
Electron app takes (and the Android recognition host, which runs the same module in a WebView). It
reports CER, WER, exact lines, line-count accuracy, search top-1 hit rate (every true word of four
or more letters is a query over all transcripts) and latency / model runs per line, per category,
and fails when a category falls below `ink-eval-thresholds.json` (CI: `.github/workflows/ink-recognition.yml`).

Test set (`ink-eval-set.json`, generated at run time, nothing large is committed): German text written
by the desktop text-to-handwriting engine in school print and joined script with umlauts and ß,
mixed case, numbers, inline maths (`=`, `+`, `×`, `÷`, exponents), 2-D maths and Greek (`math-2d`,
mostly outside the model alphabet), multi-line paragraphs, slant / wavy / drifting baselines / sizes,
dots and umlaut marks written last, reversed stroke order and split strokes, plus the personal
vocabulary (`personal-before` is the same ink without the vocabulary). Category `real` is the IAM /
ScaDS fixtures above, grouped into lines like the app does. Synthetic ink comes from one script
style, so it measures pipeline robustness, not writer generalisation.

```sh
npm run eval:ink-recognition                                  # report + threshold gate
FANOTES_INK_EVAL_ONLY=math,numbers FANOTES_INK_EVAL_VERBOSE=1 npm run eval:ink-recognition
FANOTES_INK_EVAL_DUMP=/tmp/lines npm run eval:ink-recognition # model line images as PGM
```

After a change to `crates/fanotes-recog`, rebuild the wasm with `node scripts/build-rust-wasm.mjs
fanotes-recog-wasm` (rustup toolchain from rust-toolchain.toml, wasm-bindgen-cli at the Cargo.lock
version) and commit `src/lib/recogWasm/*`.

## Whole pages (`npm run bench:recognition`)

`scripts/bench-recognition.mjs` measures pages the way a notebook looks: several writers, German with umlauts, English, both
mixed, formulas, crossed-out words, slanted, small and large writing, a heading over small text, two columns, a word list,
writing beside a drawing, tight lines and traced lines. `scripts/lib/recognition-bench-pages.mjs` composes them from single
letters of real writers (`recognition-bench-ink.json`, from UJI Pen Characters v2, CC BY 4.0, DOI 10.24432/C5FG8S, built by
`scripts/build-recognition-bench-ink.mjs`) and from the ScaDS lines above.

- `tune` is for changing the engine. `held` has other writers, other sentences and other traced lines: measure it, never read
  its errors to choose a rule or a threshold.
- The report has CER, WER, lines grouped exactly, model runs and model columns per line, time per line, the longest block of
  the event loop and memory. Runs and columns do not depend on the load of the machine; compare times only between runs taken
  in turn (`--source <other checkout>/fanotes` measures another build with the same pages).
- `--check` compares with `recognition-bench-limits.json` (CI). Lower the limits when recognition improves.

`npm run check:ink-line-repair` checks the lines themselves on these pages without the model, in seconds.

## How a line is read

1. `crates/fanotes-recog` groups the strokes into lines; `src/lib/inkLineRepair.ts` then compares each line with the ink beside
   it: merged lines are split, pieces joined, drawings kept out, crossed-out words not read, columns put in order. No ink is
   changed; strokes that are not read simply have no text.
2. The line is drawn once and read once by the model. It is read again, drawn differently, only where the first reading is
   unsure: `UNSURE_LONG_WORD`, `UNSURE_LINE`, `UNSURE_WORD` and `MAYBE_CAPITAL` in `src/lib/inkRecognition.ts`. Before these
   limits every line was read about five times, and most of the extra readings never changed the text.
3. The correction rules in `src/lib/inkWidthChoice.ts` work on that reading. A rule that swaps a letter must leave a word alone
   that the dictionary already knows.
