import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/index.mts" },
  outDir: "lib",
  clean: true,
  format: "esm",
  platform: "node",
  fixedExtension: false,
  dts: false,
  sourcemap: false,
});
