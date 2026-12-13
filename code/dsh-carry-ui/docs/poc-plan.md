# PoC 实施计划

> 职责：定义 dsh-carry-ui 第一阶段的最小验证对象、实施顺序和可观察验收标准。

## 1. PoC 目标

只实现一个组件 `dsh-carry-probe`，用于确认从 DSH Markdown Fence 到原生 Web Component 的完整方式。

PoC 不以组件数量、复杂 UI 或业务功能为目标。完成标准是技术链路在目标 DSH Desktop 中成立。

## 2. 测试组件

组件标签：

`<dsh-carry-probe>`

建议测试内容：

````markdown
```dsh-carry-ui
<dsh-carry-probe title="dsh-carry-ui is working">
  Hello from DeepSeek Harness.
</dsh-carry-probe>
```
````

组件需要展示：

- `title` 属性。
- Light DOM 子内容。
- 一个 shadcn/ui Button。
- Shadow DOM 内部 Tailwind 样式。
- 按钮触发的 CustomEvent。

点击事件协议：

```typescript
{
  version: 1,
  component: 'dsh-carry-probe',
  action: 'probe-click',
  payload: { requestId: 'unique-click-id' },
}
```

事件名称：`dsh-carry-action`。

Probe 卡片直接显示事件测试状态：未测试、等待 Fence Layer 确认、确认成功或 3 秒超时。成功时显示 Cordis 事件名、Session ID 和 requestId，便于在 DSH 界面内完成验证。

## 3. 实施阶段

### P0：目标运行时确认 <完成>

- 已确认实际 DSH Desktop 为 `0.2.2-rc.5`，配套 Node 24.21.0 / pnpm 11.28.5。
- 已核对目标 tag 的 Fence HOC Slot props、session scope 和 streaming fallback。
- 已确认 ModuleLoader 共享 `react`、`react-dom/client` 等 PLATFORM_MODULES。
- 已将 React / ReactDOM 固定为 18.2.0，并在 client bundle 中 externalize。

### P1：工程骨架 <已实现>

- 已建立独立 pnpm 工程、TypeScript strict、Vite+ 检查配置和 tsdown Host/Client 构建。
- 已使用 shadcn CLI 生成 Base Nova Button。
- 已建立 Tailwind CSS v4 Shadow CSS，并将产物嵌入 DSH client bundle。
- 依赖和构建输出均位于项目目录内。

### P2：Web Component Runtime <已实现并通过 jsdom>

- 注册 `dsh-carry-probe` 并创建 Shadow Root。
- 注入 Tailwind 编译 CSS。
- 在 Shadow Root 内创建 React 18 Root。
- 使用 shadcn Base Nova Button 渲染测试界面。
- 支持 title 属性、Light DOM slot、主题同步、断开卸载和重新连接。

### P3：Fence Slot 接入 <已实现并通过 jsdom>

- 注册 `key: 'dsh-carry-ui'` 的 session HOC Layer。
- `streaming === true` 时返回原始 `children`。
- 完成后用 DOMPurify 只允许 `dsh-carry-probe` 和 `title` 属性，再由 HTML Parser 挂载。
- 测试已确认浏览器自动升级自定义元素，且脚本、事件属性、未授权标签被清理。

### P4：事件链路已实现；Desktop 实机验收待做

- 已监听 composed `dsh-carry-action`。
- 已将事件转为 Cordis `dsh-carry/action`，附带当前 `sessionId`。
- jsdom 集成测试已验证事件穿过 Shadow DOM 并回传正确 Session。
- DSH Desktop 插件加载、真实模型输出、主题视觉和热重载尚未进行。

## 4. 验收清单

| 测试项 | 预期结果 |
|---|---|
| 插件加载 | DSH Desktop 正常加载插件 |
| Slot 注册 | 只注册 `dsh-carry-ui` 语言层 |
| 普通 Markdown | 不受影响 |
| 其他语言 Fence | 继续显示原始代码块 |
| Streaming | 输出过程中显示原始代码块 |
| Settled Fence | 完成后渲染 Web Component |
| Custom Element | `customElements.get('dsh-carry-probe')` 存在 |
| Shadow DOM | 组件拥有自己的 Shadow Root |
| 属性 | `title` 正确显示 |
| Light DOM | 子内容通过 slot 显示 |
| Tailwind | 样式在 Shadow Root 内生效 |
| shadcn/ui | Button 正常显示和交互 |
| 样式隔离 | DSH 全局 CSS 不破坏组件，组件 CSS 不污染 DSH |
| CustomEvent | 点击后事件抵达 Fence Layer |
| Session | 事件交给正确的 Session 回调 |
| 卸载 | React Root 和事件监听器清理 |
| 重载 | Custom Element 不重复注册报错 |

## 5. 已确认的实施前提

- 目标 Desktop 为 DSH 0.2.2-rc.5，Node 24.21.0 / pnpm 11.28.5。
- React / ReactDOM 18.2.0 通过 ModuleLoader 共享模块表 externalize。
- Tailwind v4 CSS 已编译并嵌入 client bundle，运行时注入 Shadow Root。
- Fence Slot 为 session-scoped HOC；标准 props 提供 `sessionId`。
- 该 Slot 由 Chat 的 Markdown Fence 渲染流程调用；目标 Desktop 中 reasoning 等内容的实际覆盖范围仍待实机确认。

## 6. PoC 完成后的决策

PoC 完成后再决定：

- 是否采用一个 Custom Element 一个 React Root。
- 是否增加更多 Web Component。
- 是否需要通用组件属性 schema。
- 是否需要更多主题或 Portal 支持。

第一阶段不提前建设这些能力。
