import { build } from 'esbuild';

const result = await build({
  entryPoints: ['src/main.mjs'],
  outfile: 'local-shell-mcp.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['sharp'],
  banner: {
    js: "import { createRequire as __localShellCreateRequire } from 'node:module'; const require = __localShellCreateRequire(import.meta.url);",
  },
  legalComments: 'inline',
  sourcemap: false,
  metafile: true,
  logLevel: 'warning',
});

const output = result.metafile?.outputs['local-shell-mcp.mjs'];
console.log(JSON.stringify({ outfile: 'local-shell-mcp.mjs', bytes: output?.bytes ?? null }));
