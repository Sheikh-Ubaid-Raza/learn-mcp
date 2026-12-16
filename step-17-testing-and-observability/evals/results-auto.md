# Automated eval results

Status: pending. Not run yet because `EVAL_MCP_TOKEN` (a staging OAuth access token from the learner's own client connection) is not available in this build session, and no test sign-in was created. No Claude API credits were spent.

After connecting the deployed server and adding `EVAL_MCP_TOKEN` and `ANTHROPIC_API_KEY` to the git-ignored `.dev.vars`, run `npm run evals`. The script reads `tools/list` from staging, runs the choice-only check for all 30 cases, runs the read-only MCP connector check for the 7 connector-marked cases, and replaces this file with the full results table.

Validate the prompt set without network calls: `npm run evals -- --validate`.
