import { readFile } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'lightningcss';
import { defineConfig } from 'tsdown';

const cssPrefix = '\0carry-style:';
const componentDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  entry: { client: './src/client/index.mjs' },
  outDir: 'lib',
  clean: false,
  format: 'cjs',
  platform: 'browser',
  fixedExtension: false,
  dts: false,
  sourcemap: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  deps: {
    neverBundle: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
  },
  outputOptions: { entryFileNames: 'client.js', codeSplitting: false },
  plugins: [{
    name: 'carry-dsh-css-modules',
    async resolveId(source, importer) {
      if (!source.endsWith('.module.css')) return null;
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      return resolved && cssPrefix + relative(componentDir, resolved.id).split(sep).join('/') + '.js';
    },
    async load(id) {
      if (!id.startsWith(cssPrefix)) return null;
      const file = resolve(componentDir, id.slice(cssPrefix.length, -3));
      this.addWatchFile(file);
      const output = transform({
        filename: basename(file),
        code: await readFile(file),
        cssModules: { pattern: '[hash]_[local]' },
      });
      const classes = Object.fromEntries(Object.keys(output.exports ?? {}).sort().map(key => [key, output.exports[key].name]));
      return { code: 'export default ' + JSON.stringify(classes) + ';\nexport const cssText = '
        + JSON.stringify(output.code.toString()) + ';' };
    },
    renderChunk(code, chunk) {
      if (!chunk.isEntry) return null;
      return 'window.__ModuleLoader__.load({id:"dsh-plugin-carry",factory:(require)=>{\n'
        + 'const module={exports:{}};const exports=module.exports;\n' + code
        + '\nreturn module.exports;\n}});\n';
    },
  }],
});
