/**
 * Vite turns `import text from "./file.md?raw"` into the file's text, so the
 * skill's SKILL.md and its reference file stay real Markdown files in the repo
 * (reviewable in GitHub Desktop) while being bundled into the Worker.
 */
declare module "*?raw" {
  const content: string;
  export default content;
}
