# `details` / `summary`

提供可展开和收起的内容区域。

采用原生 HTML 折叠元素。默认折叠，点击标题可展开或收起。

## 用法

```dsh-carry-ui
<dsh-carry-answer heading="检索检查通过">
  <p slot="lead">修复后原查询能返回相关页面。</p>
  <details>
    <summary>检查日志</summary>
    <pre>index: refreshed
query: matched</pre>
  </details>
</dsh-carry-answer>
```

## API

| 结构 / 属性      | 说明                                  |
| ---------------- | ------------------------------------- |
| details          | 折叠内容容器                          |
| summary          | 首个直接子元素，提供非空标题          |
| open             | 可选布尔属性，存在时初始展开          |
| summary 后的内容 | 普通 HTML、Tag、Item 或其他允许的内容 |

## 初始展开

设置 `open` 时初始展开，用户仍可收起。

```dsh-carry-ui
<dsh-carry-answer heading="检查结果">
  <p>页面访问正常。</p>
  <details open>
    <summary>检查记录</summary>
    <p>访问页面返回成功响应。</p>
  </details>
</dsh-carry-answer>
```

[组件库与通用接口](../carry-ui.md)
