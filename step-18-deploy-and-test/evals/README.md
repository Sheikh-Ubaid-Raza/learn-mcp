# Evals

- `prompts.json`: 30 realistic sales-manager and staff prompts with expected tool, arguments and widget. All 29 model-visible tools are covered (plus one extra chart case). Seven read-only cases are marked `connector: true`.
- `retrieval.json`: inherited Step 8 retrieval question set checked by `npm run eval:retrieval` (test mode in CI, live against Neon with `--live`).
- `results-auto.md`: written by `npm run evals` after an automated choice-only + read-only MCP connector run against staging. Pending until the learner supplies `EVAL_MCP_TOKEN` (staging OAuth token) and an Anthropic API key; CI runs it on every push to `main` once those GitHub secrets exist. The run fails if the pass rate is below `EVAL_MIN_PASS_RATE` (default 1.0).
- `results-manual.md`: per-client pass/fail table for the manual pass in claude.ai or Claude Desktop and ChatGPT; widgets are checked here.
- `tool-overlap-review.md`: whole-toolset overlap review to update after real results.

Run `npm run evals -- --validate` to validate the prompt set without network calls or API credits.
