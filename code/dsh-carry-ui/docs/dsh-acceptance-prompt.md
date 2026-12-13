# DSH 固定样例验收提示词

原样输出下面 11 个小标题和对应的 dsh-carry-ui Markdown 围栏，保留 HTML 标签、属性及内容。不要用额外围栏包裹整个回答，不调用工具。以下均为演示数据。

### 1. 核心答案

```dsh-carry-ui
<dsh-carry-answer heading="知识库选型">
  <p slot="lead"><strong>先采用静态文档站试点。</strong></p>
  <dl><dt>适用条件</dt><dd>技术团队维护</dd><dt>代价</dt><dd>非技术人员编辑门槛较高</dd></dl>
  <section slot="details"><h4>理由</h4><p>优先验证内容组织与检索效果。</p></section>
</dsh-carry-answer>
```

### 2. 信息总览

```dsh-carry-ui
<dsh-carry-overview heading="团队知识库试点">
  <dl slot="summary">
    <dt>目标</dt><dd><strong>主要文档容易查找。</strong></dd>
    <dt>人员</dt><dd>12 名成员；技术团队维护。</dd>
    <dt>现状</dt><dd>检索未通过，成员试用待验证。</dd>
  </dl>
  <section slot="summary"><h4>覆盖内容</h4><ul><li>工作规范</li><li>操作手册</li><li>常见问题</li></ul></section>
  <section slot="summary"><h4>组织方式</h4><dl><dt>分类</dt><dd>按任务</dd><dt>检索</dt><dd>标题与正文</dd></dl></section>
  <section slot="summary"><h4>共享边界</h4><p>仅限授权内部资料。</p></section>
  <section slot="details"><h4>关键前提</h4><p>解决检索问题，再开始成员试用。</p></section>
</dsh-carry-overview>
```

### 3. 对象概览

```dsh-carry-ui
<dsh-carry-profile heading="静态文档站">
  <p slot="lead">由版本库维护内容，生成内部阅读网站。</p>
  <dl><dt>用户</dt><dd>技术团队</dd><dt>编辑</dt><dd><code>Markdown</code> 文件</dd><dt>审核</dt><dd>合并前评审</dd><dt>发布</dt><dd>内部访问</dd></dl>
</dsh-carry-profile>
```

### 4. 概念与关系

```dsh-carry-ui
<dsh-carry-explain heading="索引与全文搜索">
  <p slot="lead">全文搜索依赖索引快速定位文档。</p>
  <section><h4>搜索索引</h4><p>整理文档内容，供查询。</p></section>
  <p slot="relation">从索引查询匹配内容</p>
  <section><h4>全文搜索</h4><p>返回匹配文档。</p></section>
  <section slot="details"><h4>为什么页面存在却搜不到？</h4><p>页面可访问不代表已被索引收录。</p></section>
</dsh-carry-explain>
```

### 5. 方案对比

```dsh-carry-ui
<dsh-carry-compare heading="三种试点方案">
  <p slot="lead">技术团队试点优先静态文档站。</p>
  <section slot="options">
    <section><h4>A · 静态站</h4><p>版本库维护；编辑门槛高。</p></section>
    <section><h4>B · 托管知识库</h4><p>浏览器编辑；费用待确认。</p></section>
    <section><h4>C · 自托管 Wiki</h4><p>部署自主；维护责任增加。</p></section>
  </section>
  <section slot="criteria"><h4>编辑方式</h4><dl><dt>A</dt><dd>版本库与文件</dd><dt>B / C</dt><dd>浏览器编辑</dd></dl></section>
  <section slot="criteria"><h4>成本</h4><dl><dt>A</dt><dd>维护投入</dd><dt>B</dt><dd>订阅费用待确认</dd><dt>C</dt><dd>主机及维护投入</dd></dl></section>
</dsh-carry-compare>
```

### 6. 结果概览

```dsh-carry-ui
<dsh-carry-result heading="尚未通过验收">
  <ul>
    <li data-status="passed"><h4>文档页面</h4><p>页面可访问。</p></li>
    <li data-status="passed"><h4>内容分类</h4><p>已完成分类。</p></li>
    <li data-status="passed"><h4>访问权限</h4></li>
    <li data-status="failed"><h4>全文检索</h4><p>部分已发布页面未出现在搜索结果中。</p></li>
    <li data-status="pending"><h4>成员试用</h4><p>待检索复验后开始。</p></li>
    <li data-status="notStarted"><h4>维护交接</h4></li>
  </ul>
  <p slot="conditions">检索通过后开展试用，再完成交接。</p>
</dsh-carry-result>
```

### 7. 问题诊断

```dsh-carry-ui
<dsh-carry-diagnosis heading="部分页面无法搜索">
  <ul slot="causes"><li data-certainty="suspected"><p>页面未被索引收录。</p></li></ul>
  <dl><dt>影响</dt><dd>成员可能遗漏相关文档。</dd><dt>处理</dt><dd>核对索引收录与更新范围。</dd></dl>
  <section slot="details"><h4>依据与验证</h4><p>页面访问正常，暂无索引记录；用原查询复验。</p></section>
</dsh-carry-diagnosis>
```

### 8. 注意事项

```dsh-carry-ui
<dsh-carry-notice severity="warning" heading="资料共享限制">
  <p>客户资料必须先确认共享权限。</p>
</dsh-carry-notice>
```

### 9. 行动步骤

```dsh-carry-ui
<dsh-carry-steps heading="完成试点">
  <p slot="conditions">先确认权限；检索通过后开展试用。</p>
  <ol>
    <li><h4>确认资料范围</h4><p>产出可共享清单。</p></li>
    <li><h4>整理文档</h4><p>形成分类与页面。</p></li>
    <li><h4>验证检索</h4><p>主要文档可找到。</p></li>
    <li><h4>开展成员试用</h4><p>收集查找反馈。</p></li>
    <li><h4>完成维护交接</h4><p>明确维护责任。</p></li>
  </ol>
</dsh-carry-steps>
```

### 10. 证据概览

```dsh-carry-ui
<dsh-carry-evidence heading="试点尚不具备推广条件">
  <p slot="lead">检索未通过，且缺少成员实际试用结果。</p>
  <p slot="boundary">尚无实际查找效率数据。</p>
  <ul>
    <li data-support="supports"><h4>检索失败记录</h4><p>部分页面无法搜索到。</p><small>来源：示例检索检查记录</small></li>
    <li data-support="inconclusive"><h4>页面访问正常</h4><p>只能证明页面可访问，不能证明使用效率。</p><small>来源：示例访问检查记录</small></li>
  </ul>
</dsh-carry-evidence>
```

### 11. 自由图形

```dsh-carry-ui
<dsh-carry-svg heading="CSS 盒模型">
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 220">
    <title>盒模型四层</title>
    <rect x="5" y="5" width="330" height="210" rx="5" fill="var(--carry-slatebg)" stroke="var(--carry-slate)" stroke-dasharray="4 3"/>
    <text x="170" y="25" text-anchor="middle" font-size="13" fill="var(--carry-slate)">外边距 margin</text>
    <rect x="25" y="35" width="290" height="162" rx="4" fill="var(--carry-amberbg)" stroke="var(--carry-amber)"/>
    <text x="170" y="54" text-anchor="middle" font-size="13" fill="var(--carry-amber)">边框 border</text>
    <rect x="45" y="65" width="250" height="114" rx="3" fill="var(--carry-tealbg)" stroke="var(--carry-teal)"/>
    <text x="170" y="84" text-anchor="middle" font-size="13" fill="var(--carry-teal)">内边距 padding</text>
    <rect x="65" y="95" width="210" height="64" rx="3" fill="var(--carry-bluebg)" stroke="var(--carry-blue)"/>
    <text x="170" y="130" text-anchor="middle" font-size="15" fill="var(--carry-blue)">内容 content</text>
  </svg>
  <figcaption>示意图，不代表实际比例。</figcaption>
</dsh-carry-svg>
```

### 连续提示的宽度与主题入口

```dsh-carry-ui
<dsh-carry-notice severity="warning" heading="资料共享限制"><p>发布前确认资料共享权限。</p></dsh-carry-notice>
<dsh-carry-notice severity="info" heading="试点范围"><p>仅限内部文档。</p></dsh-carry-notice>
<dsh-carry-notice severity="tip" heading="整理建议"><p>优先高频资料，先验证搜索效果，再邀请成员试用。</p></dsh-carry-notice>
```
