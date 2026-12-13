/** Project checks. shadcn-generated files stay under CLI ownership. */
import { defineConfig } from "vite-plus";

const generated = ["src/client/components/ui/**", "src/client/lib/utils.ts"];

export default defineConfig({
  fmt: {
    ignorePatterns: [...generated, ".work/**", "docs/**"],
  },
  lint: {
    ignorePatterns: [...generated, ".work/**", "docs/**"],
  },
});
