# Carry UI 验收指南

## 当前基线与验收安排

V6 统一视觉精修及按需 carry-presentation Skill；十种文本业务组件 + SVG；统一 dsh-carry-ui 围栏内原生 HTML；十一种 Web Components；独立深浅主题、紧凑纵向阅读。历史 JSON 只用于兼容读取。图表不在本期。

| 文件 | 用途 |
|---|---|
| lib/client.js / lib/index.js | 最新客户端和 Host 构建产物 |
| .cache/acceptance/preview.html | 离线真实构建预览，十四组 HTML 样例、17 个实际组件实例 |
| skills/carry-presentation/SKILL.md | 正式信息提炼与表达方法 |
| skills/carry-presentation/references/examples.md | 改写案例 |
| skills/carry-presentation/references/carry-ui.md | 组件索引、通用 HTML 接口及独立组件文档入口 |
| docs/model-guide.md | 模型指南入口 |
| docs/dsh-acceptance-prompt.md | 十一种固定 HTML 样例与连续提示组，供模型原样输出 |
| .cache/acceptance/v6-dark.png / v6-light.png | 最新实际构建的深浅主题截图（固定视口，底部可能未全部入镜） |
| .cache/acceptance/browser-report.json | 最新 Chrome 实际布局检查报告 |
| .work/text-component-visual-review-v5.html | 上一轮静态设计稿 |
| .work/visual-and-html-redesign-v5.md | 整体设计与协议依据 |

## 1. V6 历史验证记录

以下结果属于 V6 基线，不作为后续独立呈现及灵活接口改动已通过验证的依据。后续实施后记录对应实际版本及验证结果。

本轮 verify 退出 0：30 文件格式检查、15 文件 Lint 无警告/错误、TypeScript、Host/Client 构建和 3 项集成测试通过。包括原生 Skill 目录/正文按需读取、无自定义 systemPrompt 注册、十一种真实 HTML 自定义元素、十一种正式 Skill 参考示例及表达案例、历史新旧 JSON、一个围栏多个组件、主题、65 个分组、恶意 HTML/SVG、无效输入回退、SVG ID 隔离、重连生命周期。Result 项目名与状态、详情相邻且不重复。

原会话 session-1078f8b8-9acb-4e0a-b350-3e75a4538ea6 用 V6 只读内存回放通过：3 个历史围栏升级为 6 个真实元素（Overview 5组、Result 7项、Notice 4条），0 回退，连续 Notice 仅一个主题入口。未改会话或保存原文。

最新预览 client SHA-256：1a7ec9da1576cc9c8a9dbbfcab7e4a888b9cd4e5e266ae59fe1b21afd7db96ae。Chrome 真实构建自动检查 17 实例 × 4 宽度（280/360/560/1000px）× 2 主题，共 136 个呈现实例通过；连续 Notice 等宽、单入口、15px 正文、Overview 纵向排列、SVG 尺寸、无溢出及回退均通过。生成深浅截图并检查关键区域；最后一次收窄后复查修正 SVG 280px 溢出。实际 DSH 视觉仍待用户验收。构建保留已有的 Lucide use client 与打包提示，非阻断；本轮仅将 Host 依赖 dsh-system-prompt 替换为 dsh-skill 0.3.0-rc.1，渲染器未改。

## 2. 独立预览

直接打开项目 .cache/acceptance/preview.html，真实构建与 React 19.3.1 模拟 Fence Slot。切换主题和容器宽度，页面自动检查报告应与当前 build hash 匹配。此页不需要 DSH 或网络。另可查看静态 V5 审核稿。若改代码：

```powershell
.\scripts\pnpm.ps1 verify
.\scripts\pnpm.ps1 preview:build
```

## 3. DSH 验收

已有本地 link 和 bundle 声明，先关闭并重启 DSH（或按实际支持方式重载插件），不重复安装。Carry 后端此前已卸载，本轮未操作 Profile。实际运行版本以用户在 DSH 中看到的为准（项目开发基准实查 0.3.0-rc.1）。

先打开原会话，观察总览、结果、四条提示在新视觉体系中的效果。旧会话文本保持原样，只改变渲染方式。

新建对话，确认 Skill 目录中可发现 carry-presentation，实际模型输入中不再含旧的常驻 Carry UI 完整说明。通过 DSH 的 Skill 调用入口选择 carry-presentation，或明确让模型加载该 Skill；检查主正文及按需参考能否取得。模型自然发现并调用另行验证。

使用相同模型、相同材料和问题，在独立新会话中对照三种回答：

1. 默认回答：不主动调用 Skill，检查记录确认是否被模型自行加载；若已加载，则不能当作未使用 Skill 的对照。可采用没有安装该 Skill 的相同环境作对照。
2. 调用 Skill，明确只使用普通 Markdown。
3. 调用 Skill，允许使用已启用的 Carry UI。

先对比 1 与 2 的表达质量：问题是否准确回答，读者能否快速获得整体及关键事实，关系与依赖是否说清，失败、未知、必要条件是否完整，细节是否就近且避免重复。再对比 2 与 3 的视觉阅读效果。选择项目介绍、复杂解释、多方案比较、进展诊断、简单问答等代表性任务，并覆盖生活、学习、文化等不同领域。检查模型能否根据实际信息自由取舍、组合或省略栏目，而不为了填充模板补造事实。不要把组件数量当作质量指标。记录实际模型、输入、Skill 加载情况和回答。真实模型对照仍待用户执行。

使用 docs/dsh-acceptance-prompt.md 单独固定样例验收渲染；确保 Assistant 回复原样保留围栏及 HTML。

## 4. 视觉与内容验收清单

- [ ] Overview：先快速读到每个主要方面的实际结论；标题与内容纵向相邻，支持短属性、列表、段落分组；需要时向下看详情；不是分类标题加大段彩色正文。
- [ ] Result：真实状态计数正确、数字与状态名称分层，每个项目的名称、状态与说明在一起；不重复完整名单。
- [ ] Notice：按严重程度分配视觉权重，颜色/图标/标题帮助区分，普通信息保持轻量；同围栏连续提示等宽，只有一个主题入口。
- [ ] Answer：核心答案突出，关键条件紧邻。
- [ ] Profile：名称、用途、属性相邻，无无意义留白。
- [ ] Explain：相邻概念与关系明确；说明就近。
- [ ] Compare：可比关系对齐，支持按候选行或列组织、按维度纵向展开以及普通说明；不同口径明确，推荐必须有实际依据。
- [ ] Diagnosis：确认程度、影响与处理方向可辨；仅明确的因果关系产生连接，未知和已排除因素独立，证据及验证可见。
- [ ] Steps：真实顺序可辨，行动、进入条件及成果按需相邻，简单行动无需强制成果栏目。
- [ ] Evidence：主张与相应依据、证明范围及来源可见；证据不足可直接说明，复杂内容不丢失或错配。
- [ ] SVG：使用内容区宽度，按 viewBox 等比缩放；形状、标注、配色清楚，深浅主题可读。
- [ ] 粗体、列表、原生表格、行内代码、链接保留 HTML 语义；同一围栏可呈现多个组件。安全内容不因缺少可选栏目而回退；非空正文和补充内容不丢失，未标记的事项不计入状态分布。
- [ ] 深浅主题同步，优先检查常规聊天宽度下的视觉层次和实际阅读效果；各业务组件外框与回复列等宽，宽窄变化时随之调整，内部标签和短属性自然排列，正文、表格及关系内容无横向溢出，重要信息不默认折叠。
- [ ] 流式输出完成后渲染，未知/无效输入安全回退，历史回复正常显示，普通 Markdown 与 Mermaid/Diff 不受影响。

模型生成的长总览不能由程序自动摘要或删减；新引导要求每项短而有意义的结论、细节后续展开。若仍出现大段总览，记录实际围栏、截图及提示词，以区分内容组织与渲染问题。真实模型和 DSH 最终验收由用户完成。
