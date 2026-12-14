# dsh-carry-ui

为 DSH 助手回复提供十种文本业务 Web Components、静态 SVG，以及可组合的 Tag、Item 和原生折叠元素，改善复杂信息的阅读效率。

## 当前状态

V6 视觉精修已实施：15px 正文、纵向总览与多种原生信息分组、突出状态数字、连续提示等宽、每围栏一个主题入口。保留浏览器原生 HTML / Custom Elements / Shadow DOM 及历史 JSON 兼容。工程检查和 Chrome 136 个呈现实例检查通过，已生成深浅主题截图，等待 DSH 实机验收。

- [背景、目标与产品设计](docs/background-and-goals.md)
- [最终验收指南](docs/acceptance.md)
- [模型使用指南](docs/model-guide.md)
- [固定样例验收提示词](docs/dsh-acceptance-prompt.md)
- [当前架构](docs/architecture.md)
- [工程规范](docs/engineering.md)

## 使用方式

DSH 启用插件后，Host 通过原生 Skill 服务提供 [`carry-presentation`](skills/carry-presentation/SKILL.md)。模型或用户按需调用，默认只发现技能目录中的名称及描述，不再常驻注入完整 System Prompt。Skill 指导信息表达，并通过 [组件库索引](skills/carry-presentation/references/carry-ui.md) 查阅各组件的 HTML 接口。模型输出统一的 dsh-carry-ui 围栏，内部直接写 HTML：

````markdown
```dsh-carry-ui
<dsh-carry-overview heading="项目全貌">
  <dl slot="summary">
    <dt>目标</dt><dd><strong>快速掌握主要信息</strong></dd>
    <dt>状态</dt><dd>实际验收待完成</dd>
  </dl>
</dsh-carry-overview>
```
````

同一围栏允许多个独立组件。支持安全的原生段落、列表、属性列表、粗体、行内代码、链接和静态 SVG；文本组件内可组合 Tag、Item 及原生 details/summary。组件使用少量语义属性，布局、色彩和图标由插件决定。历史 JSON 仅由兼容入口读取；不作为新模型协议。

## 工程验证

实查本机 DSH 安装包 0.3.0-rc.1，Cordis 4.2.0、React 19.3.1。用户报告的 0.3.1-rc1 未从已知安装路径核实。项目内运行：

```powershell
.\scripts\pnpm.ps1 verify
.\scripts\pnpm.ps1 preview:build
```

产物 lib/index.js、lib/client.js。最新真实构建预览为 .cache/acceptance/preview.html。React 由宿主共享模块提供。

## DSH 加载

使用已有本地链接与 bundle 声明，重新加载或重启 DSH 后进行验收。当前不自动修改 Profile、不操作真实模型。没有专用 Chart、旧 Probe 或业务事件回传。最终视觉及模型自然选用由用户验收。
