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
