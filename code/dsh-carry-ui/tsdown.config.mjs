import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "tsdown";

const cssVirtualId = "\0dsh-carry-ui:shadow-css";

const shadowCssPlugin = {
  name: "dsh-carry-ui-shadow-css",
  resolveId(source) {
    return source === "virtual:shadow-css" ? cssVirtualId : null;
  },
  async load(id) {
    if (id !== cssVirtualId) return null;
    const css = await readFile(resolve(".cache/shadow.css"), "utf8");
    return `export default ${JSON.stringify(css)};`;
  },
  renderChunk(code, chunk) {
    if (!chunk.isEntry) return null;
    return (
      `window.__ModuleLoader__.load({id:"dsh-carry-ui",factory:(require)=>{\n` +
      "const module={exports:{}};const exports=module.exports;\n" +
      code +
      "\nreturn module.exports;\n}});\n"
    );
  },
};

export default defineConfig({
  entry: { client: "src/client/index.tsx" },
  outDir: "lib",
  clean: false,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  fixedExtension: false,
  dts: false,
  sourcemap: false,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  deps: {
    neverBundle: ["react", "react/jsx-runtime", "react-dom", "react-dom/client"],
  },
  outputOptions: {
    entryFileNames: "client.js",
    codeSplitting: false,
  },
  plugins: [shadowCssPlugin],
});
