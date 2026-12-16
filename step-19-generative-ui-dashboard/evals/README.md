# Evals

- `prompts.json`: 20 realistic sales-manager and staff prompts with the expected tool, arguments and widget, including the Step 19 composed dashboard intents (`compose_dashboard`, `get_dashboard_kpis`). Fifteen read-only cases are marked `connector: true`.
- `retrieval.json`: inherited Step 8 retrieval question set checked by `npm run eval:retrieval` (test mode in CI, live against Neon with `--live`).
- `results-auto.md`: written by `npm run evals` after an automated choice-only + read-only MCP connector run against staging. Pending until the learner supplies `EVAL_MCP_TOKEN` (staging OAuth token) and an Anthropic API key; CI runs it on every push to `main` once those GitHub secrets exist. The run fails if the pass rate is below `EVAL_MIN_PASS_RATE` (default 1.0).
- `results-manual.md`: per-client pass/fail table for the manual 20-prompt pass in claude.ai or Claude Desktop and ChatGPT; widgets are checked here.
- `tool-overlap-review.md`: whole-toolset overlap review to update after real results.

Run `npm run evals -- --validate` to validate the prompt set without network calls or API credits.

## Manual pass in Claude and ChatGPT

1. Connect the deployed `learn-mcp-step-19` server in claude.ai (or Claude Desktop) and in ChatGPT as a custom MCP server, signed in to the same company.
2. Open `evals/prompts.json` beside `evals/results-manual.md`, but do not paste expected tools or widget names into the chat.
3. Send each of the 20 prompts in a fresh thread and record the first-pass result: which tool was called, whether its arguments fit the request, and which widget rendered.
4. Repeat in the other client.
5. After fixing any tool, skill or widget description, rerun the affected prompts and record the final result in the table and in `NOTES.md`.

A complete manual pass replaces the automated run only if the learner has no Claude API credits; state the reason in `NOTES.md`.
