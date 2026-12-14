# `dsh-carry-explain`

概念、机制及相邻概念之间的关系。

## 用法

```dsh-carry-ui
<dsh-carry-explain heading="资料发布与检索">
  <section>
    <h4>发布</h4>
    <p>生成可访问的页面。</p>
  </section>
  <p slot="relation">检索还依赖索引更新。</p>
  <section>
    <h4>检索</h4>
    <p>通过索引查找页面。</p>
  </section>
</dsh-carry-explain>
```

## API

| 结构 / 属性                            | 说明                       |
| -------------------------------------- | -------------------------- |
| p slot="lead"                          | 定义或主要结论。           |
| 直属 section，内含 h4、p 等            | 概念或机制分组，分别呈现。 |
| p slot="relation"                      | 相邻概念间的关系说明。     |
| p slot="boundary" 或 slot="conditions" | 边界及条件。               |
| section slot="details"                 | 详细说明，不作为概念分组。 |

[组件库与通用接口](../carry-ui.md)
