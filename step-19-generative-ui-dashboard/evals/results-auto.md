# Automated eval results

Status: pending. Not run yet because no `EVAL_MCP_TOKEN` (a staging OAuth access token from the learner's own client connection) and no Anthropic API credits were available in this build session. No Claude API credits were spent and no test sign-in was created.

Run this against staging after connecting the deployed server:
- Add `ANTHROPIC_API_KEY` and `EVAL_MCP_TOKEN` (staging token) to the git-ignored `.dev.vars` or environment.
- Run `npm run evals` from `step-19-generative-ui-dashboard/`.
- The script reads `tools/list` from `https://learn-mcp-step-19-staging.ubaid-stockroom.workers.dev/mcp`, runs the 20 choice-only cases, runs the 15 read-only MCP connector cases, replaces this file with the full results table, and blocks if the pass rate falls below `EVAL_MIN_PASS_RATE` (default 1.0).

In CI, the `eval-staging` job runs the same command after the staging deploy and before the manually approved production deploy once the GitHub secrets/environments are configured.

Validate the prompt set without network calls or API credits: `npm run evals -- --validate`.

If you have no Anthropic API credits, complete the manual 20-prompt pass in claude.ai / Claude Desktop and ChatGPT (`evals/results-manual.md` plus `CROSS_CLIENT_TEST_PLAN.md`), state in `NOTES.md` that the manual pass replaces the automated run for that reason, and leave this file marked pending. Do not invent automated results.
