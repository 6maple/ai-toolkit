# gemini-web-extension 协作约束

面向 `https://gemini.google.com/*`（含 Chrome/Edge PWA 窗口）的 WXT MV3 扩展，内容脚本挂载于 Shadow DOM，UI 组件库为 shadcn `base-nova`（`@base-ui/react`，禁止引入 Radix UI）。

## UI 组件与主题

- 下拉、弹层、复选、开关、标签页、确认弹窗等带弹层或系统外观的控件，使用 `src/components/ui/` 中的 `@base-ui/react` 封装组件或自定义浮层；标准表单按钮复用 `src/components/ui/button.tsx`，快捷栏胶囊与列表项可用 Tailwind 样式化 `<button type="button">`。
- 开发、重构或审阅做减法时，均禁止将上述控件退化为原生 HTML/浏览器控件（如 `<select>`、裸 `<input type="checkbox">`、`window.confirm`）；确需例外时，先说明视觉与交互影响并请用户确认。
- 缺失控件按 `components.json`（`base-nova`）补进 `src/components/ui/`；供 `gemini.content` 使用的组件，颜色类须保留 `var(--gpb-*, var(--*))` 双端变量回退（参照 `select.tsx`）。
- 图标按钮短提示可用 `aria-label`（按需配 `title`）；快捷项内容预览等富内容提示使用自定义浮层，不得退化为原生 `title`。
- 亮/暗主题分端维护：页内快捷栏跟随 Gemini 页面主题（`detectGeminiTheme` -> `.gpb-root[data-theme]`），新增页内样式须同时配齐亮/暗 `--gpb-*` 变量；Options 页跟随 `prefers-color-scheme`（`options.css` 语义变量）。

## Shadow DOM 红线

- `createShadowRootUi` 保持 `mode: 'open'`，以维持 `@base-ui/react` 焦点管理与点外部关闭。
- 内容脚本内所有 `@base-ui/react` 浮层 Portal 必须显式传 `container` 挂载到 ShadowRoot 内 `.gpb-root` 容器，禁止默认挂到宿主 `document.body`。
- `src/styles/content.css` 保留 `:host` 的 `!important` 布局声明（防被 WXT 的 `all: initial !important` 覆盖）与 `@source "../components/ui"`；注释中禁止出现 `@property` 或 `@font-face` 字样（避开 WXT CSS 拆分正则）。
- 横向滚动容器（`overflow-x: auto`）内的悬停气泡须渲染在滚动容器外的兄弟层，与 `@base-ui/react` 弹层均基于 `.gpb-root`（`position: relative`）使用 `position: absolute` 定位，既防滚动裁切，又避开 WXT ShadowRoot + Gemini 祖先 `transform` 导致的 `position: fixed` 坐标漂移。

## Gemini DOM、状态与权限

- 修改 Gemini 选择器、挂载点、发送钮或编辑器适配前，先基于真实页面 DOM（由用户提供或经浏览器实查取得）核对结构，禁止凭记忆猜测；无法取得真实 DOM 时先向用户索取。
- 快捷栏挂载在最外层圆角输入框胶囊外部正下方（`append: 'after'`，免责声明上方），禁止挂入输入框内部；`ensureMounted` 保持同步并发锁（`isMounting`）并清理重复 `<gemini-prompt-bar>` 节点。
- 写入 Gemini 富文本编辑器（`src/lib/gemini-dom.ts`）：`append`、`pre-send` 纯前后缀、以及编辑器含 `@连接器` 芯片时的单 `{{input}}` 包裹，必须走边界插入（`prependTextToEditor` / `appendTextToEditor`）跳过并保留芯片；仅无芯片模板或多占位符模板才允许 `replaceEditorText`，且经 `execCommand('insertText')` 链触发 Quill/Angular 变更监听。
- 仅在当前分组存在开启的 `pre-send` 项时拦截发送，并保持全部前置守卫：跳过空输入且无附件、禁用态发送钮、停止生成钮、输入法组合态（`isComposing` / `keyCode === 229`）、`Shift+Enter`（及组合修饰键）与已打开的 `@` 补全菜单。
- 存储写边界：`config` 仅由 Options 页写入；内容脚本只读写每会话独立键 `conv:<conversationKey>`，禁止将多会话合并为单一全局映射键。
- `wxt.config.ts` 保持最小权限 `["storage"]` 并保留无 `default_popup` 的 `action` 配置，配合 `background.ts` 的 `action.onClicked` 与 `options/index.html` 的 `manifest.open_in_tab=true`，使点击扩展图标直达独立标签页设置页。

## 改动后验证

1. 在 `code/gemini-web-extension/` 运行 `pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。
2. 检查构建产物：`.output/chrome-mv3/manifest.json` 仅含 `["storage"]` 权限且存在 `action` 与 `options_ui.open_in_tab: true`；`.output/chrome-mv3/content-scripts/gemini.css` 无 CSS `rem` 长度单位残留（匹配 `(?<![\w-])\d*\.?\d+rem\b` 为 0）。
3. 涉及样式、弹层、挂载或编辑器写入的改动，在汇报中按本次改动面列出需用户到 Chrome 刷新扩展实测的具体交互态（如挂载位置与亮/暗主题、展开下拉、悬停预览、写入或发送拦截）。
