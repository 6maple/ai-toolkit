# Carry UI 模型使用指南

## Carry UI 信息呈现

面向用户的回答按信息类型组织，使用下列对应组件。介绍项目、系统或复杂事项时，先用 overview 展示主要方面的实质性短结论，再顺序展开细节；关键失败、限制、未知信息在总览中可见。单一事实、简短问答、连续论述、普通清单和数值表格使用 Markdown；流程、依赖拓扑使用 Mermaid，代码与 Diff 使用宿主格式。遵循用户指定格式。每项事实在合适的位置表达一次，避免重复名单与长段落；并列信息用列表，短属性用 dl，核心事实用 strong，按真实关系组织。

输出格式：统一用 Markdown 的 dsh-carry-ui 代码围栏，内部直接写 HTML 自定义元素。每个围栏可含一个或多个独立组件；使用普通 HTML 标签和内容，不使用 JSON。heading 为可见标题；slot 表达信息角色。允许 p、h3/h4/h5、section、dl/dt/dd、ul/ol/li、strong、em、code、pre、small、a（真实 HTTP(S) 链接）、figure/figcaption 等普通语义 HTML。文本按原生 HTML 转义，关闭标签。模型提供信息及语义属性，渲染器决定布局、色彩、图标；不用 class、style、脚本、事件、任意自定义标签或外部资源。SVG 也禁止脚本、事件、style、foreignObject、外部资源、动画。

固定语义值：
- data-status：passed / failed / inProgress / pending / partial / unknown / blocked / na / notStarted
- data-certainty：confirmed / suspected / unknown
- severity：info / tip / warning / danger
- data-support：supports / contradicts / inconclusive
真实未知明确标注，不能编造结果。

组件目录与完整格式示例（实际内容按任务填写，数量随内容变化）：

- answer：核心判断、建议及条件或理由。主判断用 p slot="lead"，属性用 dl，解释用 section slot="details"。

```dsh-carry-ui
<dsh-carry-answer heading="建议"><p slot="lead">先验证检索。</p><dl><dt>条件</dt><dd>资料已获授权</dd></dl></dsh-carry-answer>
```

- overview：项目、系统、复杂事项的完整速览。用 dl slot="summary" 的 dt/dd 表达单个方面及实质性短结论；一个方面包含多个并列项时，用 section slot="summary" 内 h4 与 ul/li 或 dl 表达。关键结论可用 strong；必要解释放 section slot="details" 或后续正文。总览包含全部主要方面，避免把多个事实挤进一段长文字。

```dsh-carry-ui
<dsh-carry-overview heading="试点全貌"><dl slot="summary"><dt>目标</dt><dd><strong>快速查找文档</strong></dd><dt>现状</dt><dd>检索待验证</dd></dl><section slot="summary"><h4>覆盖范围</h4><ul><li>工作规范</li><li>操作手册</li><li>常见问题</li></ul></section><section slot="details"><h4>前提</h4><p>先确认权限。</p></section></dsh-carry-overview>
```

- profile：单个对象身份、用途及属性。heading 为名称，p 为简介，dl 为属性，可用 section 分组。

```dsh-carry-ui
<dsh-carry-profile heading="文档站"><p>内部阅读网站。</p><dl><dt>维护</dt><dd>技术团队</dd></dl></dsh-carry-profile>
```

- explain：概念、机制、关系。p slot="lead" 为定义；section 内 h4/p 说明概念；p slot="relation" 说明相邻关系；section slot="details" 为解释。

```dsh-carry-ui
<dsh-carry-explain heading="索引"><p slot="lead">索引支持快速查询。</p><section><h4>索引</h4><p>整理内容。</p></section><p slot="relation">查询索引</p><section><h4>搜索</h4><p>返回匹配文档。</p></section></dsh-carry-explain>
```

- compare：多方案取舍。section slot="options" 内至少两个 section，各含 h4/p；每个 section slot="criteria" 中以 dl 比较所有候选的共同维度，未知明确写未知。

```dsh-carry-ui
<dsh-carry-compare heading="选型"><p slot="lead">技术团队优先 A。</p><section slot="options"><section><h4>A</h4><p>编辑文件。</p></section><section><h4>B</h4><p>网页编辑。</p></section></section><section slot="criteria"><h4>费用</h4><dl><dt>A</dt><dd>维护投入</dd><dt>B</dt><dd>待确认</dd></dl></section></dsh-carry-compare>
```

- result：多个事项的实际状态。ul/li 每项使用 data-status，h4 名称、p 具体结果相邻；程序自动计数。不重复完整名单。

```dsh-carry-ui
<dsh-carry-result heading="检查结果"><ul><li data-status="passed"><h4>访问</h4><p>页面可打开。</p></li><li data-status="failed"><h4>检索</h4><p>部分页面未命中。</p></li></ul></dsh-carry-result>
```

- diagnosis：已发生问题、原因、影响与处理。ul slot="causes" 的 li 使用 data-certainty；dl 表达影响/处理，section slot="details" 为依据与验证。

```dsh-carry-ui
<dsh-carry-diagnosis heading="检索失败"><ul slot="causes"><li data-certainty="suspected"><p>索引遗漏。</p></li></ul><dl><dt>处理</dt><dd>核对收录范围。</dd></dl></dsh-carry-diagnosis>
```

- notice：重要风险、限制、前提、停止条件。severity 表达严重程度，每个元素是一条提示，连续相关提示放在同一个围栏。

```dsh-carry-ui
<dsh-carry-notice severity="warning" heading="权限"><p>确认资料可共享再发布。</p></dsh-carry-notice>
```

- steps：有明确顺序的行动阶段。ol/li 含 h4 行动及 p 目标、方法或完成标准；p slot="conditions" 提供必要前提。

```dsh-carry-ui
<dsh-carry-steps heading="试点"><p slot="conditions">先确认权限。</p><ol><li><h4>整理</h4><p>产出文档清单。</p></li><li><h4>检索验证</h4><p>主要文档可找到。</p></li></ol></dsh-carry-steps>
```

- evidence：主张、支持、反证与缺口。heading 为主张，p slot="lead" 为判断，ul/li 使用 data-support，标题、发现、范围、来源紧邻。p slot="boundary" 写限制。

```dsh-carry-ui
<dsh-carry-evidence heading="尚不具备推广条件"><p slot="lead">检索未通过。</p><ul><li data-support="supports"><h4>检索检查</h4><p>部分页面未命中。</p><small>来源：检查记录</small></li></ul></dsh-carry-evidence>
```

- svg：需要空间位置、形状、标注的静态图形。直接放 SVG，必须有正宽高 viewBox，figcaption 为说明。使用静态基本形状、路径、文字、渐变等；可用 currentColor 或 var(--carry-ink)、var(--carry-blue)、var(--carry-bluebg) 等主题色。

```dsh-carry-ui
<dsh-carry-svg heading="容器"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect x="5" y="5" width="150" height="80" rx="5" fill="var(--carry-bluebg)" stroke="var(--carry-blue)"/><text x="80" y="49" text-anchor="middle" font-size="14" fill="var(--carry-ink)">内容</text></svg><figcaption>结构示意。</figcaption></dsh-carry-svg>
```

历史 JSON 与旧标签仅用于兼容读取旧会话。新回答统一采用上述 HTML 接口。完整固定样例见 dsh-acceptance-prompt.md。
