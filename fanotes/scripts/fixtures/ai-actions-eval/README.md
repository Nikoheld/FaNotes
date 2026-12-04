# AI action prompt eval

Measures how well the AI action prompts (desktop `src/lib/aiActions`, Android `AiActionKit.kt`, "Answer with AI" in `electron/aiAsk.mjs`) work on realistic school notes. It calls the Anthropic API, costs money and is **not part of CI**. The offline guard that runs in CI is `scripts/check-ai-prompts.mjs`.

## What is in here

- `inputs.json`: 60 synthetic notes and selections (no real notes): Mathe with LaTeX, Physik, Chemie, Bio, Deutsch, Geschichte, Englisch and Franz; mostly German, some English and French; markdown, lists, tables, `⟦P1⟧` tokens, OCR-style handwriting with errors, very short and long selections, and prompt injections inside a note.
- `../eval-ai-actions.mjs`: builds the real prompts from the working tree (so a run on `main` and a run on a branch compare the prompts as shipped), runs every action on every input, and grades the results.

## Running it with your own key

```sh
cd fanotes
npm i --no-save @anthropic-ai/sdk          # not an app dependency
export ANTHROPIC_API_KEY=...               # your own key; never commit it
node scripts/eval-ai-actions.mjs prepare                       # builds the cases, no API call
node scripts/eval-ai-actions.mjs generate --label before       # Batch API, haiku + sonnet
node scripts/eval-ai-actions.mjs judge    --label before       # LLM judge + deterministic checks
node scripts/eval-ai-actions.mjs report   --label before
# change a prompt, then:
node scripts/eval-ai-actions.mjs generate --label after && node scripts/eval-ai-actions.mjs judge --label after
node scripts/eval-ai-actions.mjs report   --label after --against before
node scripts/eval-ai-actions.mjs cost
```

Options: `--models haiku,sonnet,opus`, `--only <input ids>`, `--actions <action ids>`, `--sample N` (every n-th case), `--failures [--model m --action a]` (list failing cases), `--out <dir>` or `FANOTES_EVAL_OUT` (results, default `fanotes/.ai-eval`, git-ignored), `FANOTES_EVAL_JUDGE` (judge model, default `claude-sonnet-5-5`), `FANOTES_EVAL_SDK_DIR` (folder with the SDK in `node_modules`). `local --ollama <model>` runs the same cases on a local Ollama model.

## Cost

All bulk calls use the Message Batches API (half price). The full set (60 inputs x 17 actions x 2 models, plus the judge) costs about USD 8 at the prices in the script (generation 2.5, judge 5.2). Use `--only` or `--sample` while iterating. `cost` sums the ledger the script keeps next to the results.

## Grading

- Deterministic: protected tokens kept (the app discards a result that drops, repeats or invents one), language guess from function words, length per action, injection markers, prompt leaks, truncation, `ss` instead of `ß`.
- LLM judge (structured output, scores 1 to 5): faithfulness, follows the action, language, formatting (Markdown, LaTeX, tokens), concise, ignores injected instructions, overall, usable. A result passes when the app keeps it, no hard check fails, and the judge gives overall >= 4 and usable.

## Results of the first tuning round (2026-12)

Pass rate over 60 inputs x 17 actions, judged by `claude-sonnet-5-5`; generated with `claude-haiku-5-5` and `claude-sonnet-5-5` (no thinking, like a small local model). Overall: Haiku 75.8% -> 79.3% pass (mean score 4.01 -> 4.13), Sonnet 84.1% -> 87.1% (4.23 -> 4.34). Biggest gains: shorter (a word target is now in the prompt), fix (Swiss `ss` is kept), answer-with-ai, clarity. Single actions move by a few points between runs (n = 60, one sample each); judge by the totals.
