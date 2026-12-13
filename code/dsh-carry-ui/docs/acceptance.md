# Carry UI V6 最终验收指南

## 当前交付

V6 统一视觉精修；十种文本业务组件 + SVG；统一 dsh-carry-ui 围栏内原生 HTML；十一种 Web Components；独立深浅主题、紧凑纵向阅读。历史 JSON 只用于兼容读取。图表不在本期。

| 文件 | 用途 |
|---|---|
| lib/client.js / lib/index.js | 最新客户端和 Host 构建产物 |
| .cache/acceptance/preview.html | 离线真实构建预览，十四组 HTML 样例、17 个实际组件实例 |
| docs/model-guide.md | 实际 HTML 指南与每种组件示例 |
| docs/dsh-acceptance-prompt.md | 十一种固定 HTML 样例与连续提示组，供模型原样输出 |
| .cache/acceptance/v6-dark.png / v6-light.png | 最新实际构建的深浅主题截图（固定视口，底部可能未全部入镜） |
| .cache/acceptance/browser-report.json | 最新 Chrome 实际布局检查报告 |
| .work/text-component-visual-review-v5.html | 上一轮静态设计稿 |
| .work/visual-and-html-redesign-v5.md | 整体设计与协议依据 |

## 1. 项目验证状态

最终 verify 退出 0：28 文件格式检查、16 文件 Lint 无警告/错误、TypeScript、Host/Client 构建和 3 项集成测试通过。包含十一种真实 HTML 自定义元素、十一种正式提示词示例、历史新旧 JSON、一个围栏多个组件、主题、65 个分组、恶意 HTML/SVG、无效输入回退、SVG ID 隔离、重连生命周期。Result 项目名与状态、详情相邻且不重复。

原会话 session-1078f8b8-9acb-4e0a-b350-3e75a4538ea6 用 V6 只读内存回放通过：3 个历史围栏升级为 6 个真实元素（Overview 5组、Result 7项、Notice 4条），0 回退，连续 Notice 仅一个主题入口。未改会话或保存原文。

最新预览 client SHA-256：1a7ec9da1576cc9c8a9dbbfcab7e4a888b9cd4e5e266ae59fe1b21afd7db96ae。Chrome 真实构建自动检查 17 实例 × 4 宽度（280/360/560/1000px）× 2 主题，共 136 个呈现实例通过；连续 Notice 等宽、单入口、15px 正文、Overview 纵向排列、SVG 尺寸、无溢出及回退均通过。生成深浅截图并检查关键区域；最后一次收窄后复查修正 SVG 280px 溢出。实际 DSH 视觉仍待用户验收。构建保留已有的 Lucide use client 与打包提示，非阻断；未新增依赖。

## 2. 独立预览

直接打开项目 .cache/acceptance/preview.html，真实构建与 React 19.3.1 模拟 Fence Slot。切换主题和容器宽度，页面自动检查报告应与当前 build hash 匹配。此页不需要 DSH 或网络。另可查看静态 V5 审核稿。若改代码：

```powershell
.\scripts\pnpm.ps1 verify
.\scripts\pnpm.ps1 preview:build
```

## 3. DSH 验收

已有本地 link 和 bundle 声明，先关闭并重启 DSH（或按实际支持方式重载插件），不重复安装。Carry 后端此前已卸载，本轮未操作 Profile。实际运行版本以用户在 DSH 中看到的为准（项目开发基准实查 0.3.0-rc.1）。

先打开原会话，观察总览、结果、四条提示在新视觉体系中的效果。旧会话文本保持原样，只改变渲染方式。

再新建普通对话，直接发送“跟我讲讲这个项目”，无需手动发送模型指南。检查实际系统提示词包含 HTML 用法，模型按信息类型主动生成组件且使用真实 HTML。然后使用 docs/dsh-acceptance-prompt.md 单独固定样例验收；确保 Assistant 回复原样保留围栏及 HTML。

## 4. 视觉与内容验收清单

- [ ] Overview：先快速读到每个主要方面的实际结论；标题与内容纵向相邻，支持短属性、列表、段落分组；需要时向下看详情；不是分类标题加大段彩色正文。
- [ ] Result：真实状态计数正确、数字与状态名称分层，每个项目的名称、状态与说明在一起；不重复完整名单。
- [ ] Notice：按严重程度分配视觉权重，颜色/图标/标题帮助区分，普通信息保持轻量；同围栏连续提示等宽，只有一个主题入口。
- [ ] Answer：核心答案突出，关键条件紧邻。
- [ ] Profile：名称、用途、属性相邻，无无意义留白。
- [ ] Explain：相邻概念与关系明确；说明就近。
- [ ] Compare：所有候选及共同维度完整，保持纵向比较顺序。
- [ ] Diagnosis：确认程度、影响与处理方向可辨；证据及验证可见。
- [ ] Steps：连续编号，行动、目标和必要说明相邻。
- [ ] Evidence：支持/反证/缺口与来源可见。
- [ ] SVG：形状、标注、配色清楚，深浅主题可读。
- [ ] 粗体、列表、行内代码、链接保留 HTML 语义；同一围栏可呈现多个组件。
- [ ] 深浅主题同步，窄幅可换行，宽幅允许留白，无横向溢出；重要信息不默认折叠。
- [ ] 流式输出完成后渲染，未知/无效输入安全回退，历史回复正常显示，普通 Markdown 与 Mermaid/Diff 不受影响。

模型生成的长总览不能由程序自动摘要或删减；新引导要求每项短而有意义的结论、细节后续展开。若仍出现大段总览，记录实际围栏、截图及提示词，以区分内容组织与渲染问题。真实模型和 DSH 最终验收由用户完成。
