import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'wxt';

function replaceRemWithPx(css: string): string {
  return css.replace(
    /(?<![\w-])(-?(?:\d+\.?\d*|\.\d+))rem\b/g,
    (_match, raw: string) => {
      const px = Number.parseFloat(raw) * 16;
      return `${Number.isInteger(px) ? px : Number(px.toFixed(3))}px`;
    },
  );
}

function contentRemToPxPlugin(): Plugin {
  return {
    name: 'content-rem-to-px',
    enforce: 'post',
    transform(code, id) {
      if (id.includes('content.css')) {
        return { code: replaceRemWithPx(code), map: null };
      }
      return null;
    },
    generateBundle(_options, bundle) {
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (
          asset.type === 'asset' &&
          fileName.endsWith('.css') &&
          fileName.includes('content-scripts/')
        ) {
          const source =
            typeof asset.source === 'string'
              ? asset.source
              : new TextDecoder().decode(asset.source);
          asset.source = replaceRemWithPx(source);
        }
      }
    },
  };
}

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss(), contentRemToPxPlugin()],
  }),
  manifest: {
    name: 'Gemini Prompt Bar',
    description:
      'Gemini 网页端快捷提示词栏：按会话切换分组，支持复制、追加、模板替换与发送前自动改写开关',
    permissions: ['storage'],
    host_permissions: ['http://127.0.0.1:38475/*'],
    action: {
      default_title: '打开 Gemini Prompt Bar 设置',
    },
  },
});
