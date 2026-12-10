# Step 00: Readiness Check — Notes

## Objective
Verify the seven foundational skills (Git & GitHub, terminal, reading TypeScript, HTTP & JSON, SQL basics, keeping secrets safe, and working with an AI coding agent) and confirm local environment setup before building Step 01.

**Done when:** All tool versions meet requirements (`node >= 24.22.1`, `npm`, `git`, `wrangler`), the readiness checks are recorded, and `NOTES.md` is committed, tagged `step-00-done`, and pushed to my fork.

## Tool Versions Checked
- **Node.js:** `v26.15.0`
- **npm:** `12.2.3`
- **Git:** `git version 2.45.2.windows.1`
- **Wrangler:** `4.172.1`
- **Git remotes:**
  - `origin`: `https://github.com/Sheikh-Ubaid-Raza/learn-mcp.git`
  - `upstream`: `https://github.com/panaversity/learn-mcp.git`

## Readiness Checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | | |
| 2. The terminal | | |
| 3. Reading TypeScript | | |
| 4. HTTP, JSON and APIs | | |
| 5. SQL basics | | |
| 6. Keeping secrets safe | | |
| 7. Working with Claude / AI agent | | |

## What I Did & Learned
- I forked `panaversity/learn-mcp` to `Sheikh-Ubaid-Raza/learn-mcp`, cloned it locally with GitHub Desktop, and verified my `origin` and `upstream` remotes.
- I updated Node.js from `v24.11.0` to `v26.15.0` (with npm `12.2.3`) so the MCP Inspector requirement (`>= 24.22.1`) is met, and I installed and logged into Wrangler (`4.172.1`).
- I learned the bootcamp's structure and rules: we build Stockroom's remote MCP server incrementally on Cloudflare Workers (`createMcpHandler`, MCP SDK v2, Zod 4, Streamable HTTP at `/mcp`), keep secrets out of git, never edit bootcamp-owned files, and handle all commits, tags, and pushes myself in GitHub Desktop.
- I have not filled in the 7 self-checks in this file yet; I am focusing on learning step by step as I build.

## Reflection
- **Learned:** How the bootcamp works end-to-end—each step builds on a copy of the last in its own folder, uses standard MCP APIs so it works in both Claude and ChatGPT, and keeps human review in GitHub Desktop.
- **Hard:** My initial Node.js version (`v24.11.0`) was below the `24.22.1` minimum needed by the MCP Inspector, and Wrangler was not installed yet; I updated Node.js and set up Wrangler before moving on.
- **Next on my own:** Start Step 01 (`step-01-hello-world`), build and deploy my first minimal remote MCP server on Cloudflare Workers, and test it in Claude and ChatGPT.
