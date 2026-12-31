# Gemini Prompt Bar (`code/gemini-web-extension`)

面向 Gemini 网页端（`https://gemini.google.com/*`，同时支持 Chrome/Edge PWA 独立窗口）的纯前端快捷提示词栏浏览器扩展。

## 功能概览

- **输入框下方单排快捷栏**：左侧按当前页面/会话独立切换分组，右侧单排平铺横滚快捷项，悬停预览完整内容，点击齿轮或浏览器插件图标进入完整设置页。
- **4 类快捷项（图标区分）**：
  1. **复制（`copy`）**：复制到剪贴板，不改输入框。
  2. **追加（`append`）**：在输入框末尾边界追加文本（保留已有 `@连接器` 芯片）。
  3. **模板替换（`template`）**：用 `{{input}}` 包裹当前输入框内容并替换（若含芯片则做边界前后包裹）。
  4. **发送前开关（`pre-send`）**：点击在开/关切换并高亮显示；开启时于捕获阶段拦截发送按钮 `click` / `Enter`（自动跳过空输入、停止生成按钮、中文输入法组合态与 `@` 补全弹窗），自动改写后继续发送。
- **统一快捷项库 + 多对多分组**：所有快捷项集中管理，同一快捷项可同时放进多个分组并分别排序；支持 JSON 导出与导入备份。
- **最小权限**：仅申请 `storage`，纯本地 `chrome.storage.local` 存储，不连接任何外部服务。

## 开发与构建

```bash
cd code/gemini-web-extension
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

构建产物位于 `.output/chrome-mv3/`。

## 在 Chrome / Edge 加载

1. 打开 `chrome://extensions/`（或 `edge://extensions/`），开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择 `code/gemini-web-extension/.output/chrome-mv3`。
3. 点击浏览器工具栏扩展图标（或 Gemini 快捷栏右侧齿轮）打开设置页定制快捷项与分组。
4. 打开 `https://gemini.google.com/`（或通过 Chrome 安装的 Gemini PWA 窗口）即可使用。
