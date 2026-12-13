# 背景与目标

> 职责：记录 dsh-carry-ui 的问题背景、产品目的、已确定范围、非目标和完成标准。

## 1. 背景

ChatGPT 的 Generated UI 展示方式说明：模型可以在回答中生成结构化 UI 内容，并将其渲染为真实的交互界面。希望在 DeepSeek Harness Desktop 中实现类似的体验，让模型能够在对话里生成由插件提供的 UI 组件。

DSH 已提供 Markdown Fence 的扩展接口。插件可以按代码块语言注册 HOC Layer，替换该 Fence 默认的代码展示。因此，生成式 UI 可以放在独立语言的 Fence 中，由插件接管。

普通 Markdown 的 raw HTML 仍由 DSH 自己处理。dsh-carry-ui 只接管语言为 `dsh-carry-ui` 的 Fence，不需要开启普通 Markdown 的 HTML 渲染能力，也不需要修改 Markdown Parser。

## 2. 项目目的

构建一个可在 DSH Desktop 使用的独立 GenUI 插件：

1. 模型输出约定好的 HTML 风格自定义元素标签。
2. 插件通过 `conversation.chat.markdown.fence` 接管指定 Fence。
3. 浏览器原生 HTML Parser 解析内容。
4. 已注册的 Custom Elements 自动升级为 Web Components。
5. Web Component 通过 Shadow DOM 管理自己的 DOM 和样式。
6. 组件内部使用 React、shadcn/ui 和 Tailwind CSS 实现 UI。
7. 组件通过 CustomEvent 把用户操作传给插件，再由插件关联当前 Session。

项目希望建立一套可独立复用的 Web Component UI 组件方式。第一阶段先验证运行方式，不以组件数量或功能丰富度作为目标。

## 3. 已确定的设计决定

| 决定 | 内容 |
|---|---|
| 项目名称 | `dsh-carry-ui` |
| 项目位置 | `ai-toolkit/code/dsh-carry-ui` |
| Fence 语言 | `dsh-carry-ui` |
| DSH 接入 | 自己注册 Fence HOC Layer |
| UI 格式 | HTML 风格自定义元素标签 |
| 组件标准 | 原生 Custom Elements |
| 样式和 DOM 边界 | Shadow DOM |
| 组件 UI 实现 | React + shadcn/ui + Tailwind CSS |
| 交互方式 | CustomEvent |
| 测试范围 | 一个测试组件，验证完整链路 |

不使用 DSH GenUI。项目不开发自己的 XML Parser、AST Renderer 或通用 UI 描述协议。

## 4. 第一阶段范围

第一阶段只做一个测试组件：

`<dsh-carry-probe>`

它用于验证：

- Fence Layer 能否拿到语言、正文和 streaming 状态。
- 插件能否替换原始代码块。
- 浏览器能否识别并升级自定义元素。
- Web Component 能否创建 Shadow DOM。
- Shadow DOM 内能否运行 React Root。
- shadcn/ui 与 Tailwind 样式能否正常工作。
- Light DOM 子内容和组件属性能否正确传入。
- CustomEvent 能否从组件传递到插件，并关联当前 Session。

## 5. 非目标

当前阶段不做：

- 完整 GenUI 组件库。
- 通用 JSON Schema UI Renderer。
- 自定义 HTML / XML AST 解析器。
- 任意模型脚本执行环境或 iframe 沙箱。
- DSH 核心 Markdown Parser 修改。
- 大规模业务组件、图表或表单组件。
- 与 DSH Session 业务逻辑耦合的组件内部 API。

JavaScript 与 DSH 页面处于同一个 WebView Window 环境，是 Web Components 的运行方式。项目只提供由自身维护的 UI 组件，模型输出组件标签、属性和内容；该边界作为工程注意事项记录即可。

## 6. 完成标准

当下面的链路在目标 DSH Desktop 中可重复运行，即达到第一阶段目标：

```text
模型输出 dsh-carry-ui Fence
  → DSH HOC Fence Slot 命中
  → 插件拿到 code / streaming
  → 完成后挂载 HTML
  → dsh-carry-probe 自动升级
  → Shadow DOM 正常创建
  → React + shadcn + Tailwind 正常渲染
  → 用户点击组件
  → CustomEvent 到达插件
  → 事件关联正确的 Session
```

自动化测试、静态检查和 Desktop 实际运行结果分别记录，不用单项检查代替完整链路验收。
