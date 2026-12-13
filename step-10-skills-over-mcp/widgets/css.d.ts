// esbuild loads .css files with the "text" loader, so an import is a string.
declare module "*.css" {
  const css: string;
  export default css;
}
