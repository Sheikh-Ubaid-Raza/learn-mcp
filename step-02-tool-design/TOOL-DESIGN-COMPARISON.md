# Tool Design Comparison: Bad vs. Good

Comparing [src/bad-tool-example.ts](src/bad-tool-example.ts) against the production notes toolset in [src/index.ts](src/index.ts).

| Dimension | Bad (`manage`) | Good (`list_notes`, `get_note`, `create_note`, `delete_note`) | Why it matters |
| --- | --- | --- | --- |
| **Tool naming** | `manage` | `list_notes`, `get_note`, `create_note`, `delete_note` | Clients like claude.ai search tool names & descriptions for user words ("note", "account"). `manage` is never matched reliably. |
| **Granularity** | One overloaded tool with `action: z.string()` | Four single-purpose tools | Separate tools let each operation have its own schema and safety annotations. |
| **Input schema** | Loose `action: z.string()`, `data?: z.string()` | Tight Zod 4 `z.object(...)` with `z.enum(...)`, `.min(1)`, `.max(...)`, defaults | Invalid values (e.g. `sort: "recent"` or empty `title`) are caught at validation time before the handler runs. |
| **Annotations** | None | `readOnlyHint: true` on reads; `destructiveHint: true` on `delete_note` | Hosts can auto-allow safe reads and prompt the user for confirmation before `delete_note`. |
| **Output shape** | Plain `"ok"` or `"ERR_BAD_CALL"` | `structuredContent` matching `outputSchema` + readable text summary | Code/widgets get typed JSON, while the model and user get a concise summary; note bodies are fenced as untrusted data. |
| **Error handling** | `"ERR_BAD_CALL"` (opaque) | `isError: true` with what failed and what to call next (`list_notes`) | The model can self-correct instead of telling the user the server is broken. |
| **State & storage** | Module-level `Map` | Cloudflare Workers KV (`env.NOTES`) | Multiple Worker isolates serve requests; in-memory `Map` loses notes between calls. |
