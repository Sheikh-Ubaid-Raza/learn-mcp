/**
 * Deliberately badly designed tool example (NOT registered on the live server).
 * Kept in a separate file for Step 02's before/after comparison.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer, memoryNotes: Map<string, string>) {
  // Problems:
  // 1. Vague name ("manage") that doesn't match user words like "note" or "account".
  // 2. No description, no title, no annotations (delete looks identical to list).
  // 3. Loose schema: free-text action & untyped payload string.
  // 4. Keeps state in module-level memory (lost across Worker isolates).
  // 5. Returns opaque error strings instead of recoverable guidance.
  server.registerTool(
    "manage",
    {
      inputSchema: z.object({
        action: z.string(),
        data: z.string().optional(),
      }),
    },
    async ({ action, data }) => {
      if (action === "add" && data) {
        const id = String(memoryNotes.size + 1);
        memoryNotes.set(id, data);
        return { content: [{ type: "text", text: "ok" }] };
      }
      if (action === "del" && data) {
        memoryNotes.delete(data);
        return { content: [{ type: "text", text: "ok" }] };
      }
      return { content: [{ type: "text", text: "ERR_BAD_CALL" }] };
    },
  );
}
