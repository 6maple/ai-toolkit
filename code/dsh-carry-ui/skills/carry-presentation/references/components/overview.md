# `dsh-carry-overview`

呈现复杂事项的整体概况及主要方面。

## 用法

```dsh-carry-ui
<dsh-carry-overview heading="知识库试点">
  <dl slot="highlights">
    <dt>阶段</dt>
    <dd>试点</dd>
  </dl>
  <dl slot="summary">
    <dt>内容</dt>
    <dd>文档已整理</dd>
    <dt>检索</dt>
    <dd>部分页面无法搜到</dd>
  </dl>
  <section slot="summary">
    <h4>待处理</h4>
    <ul>
      <li>核对索引记录</li>
    </ul>
  </section>
</dsh-carry-overview>
```

## API

| 结构 / 属性                  | 说明                                                           |
| ---------------------------- | -------------------------------------------------------------- |
| 直属 p slot="lead"           | 整体判断。                                                     |
| 直属 dl slot="highlights"    | 关键属性区，dt 为名称，dd 为简短值；短值突出显示。             |
| 直属 dl 或 dl slot="summary" | 主要方面，dt 为方面名称，dd 为结论；分项呈现。                 |
| 直属 section slot="summary"  | 分组概览，h4 为组名，内部使用 p、ul、dl 等；相邻短分组可并排。 |
| section slot="details"       | 详细说明。                                                     |

[组件库与通用接口](../carry-ui.md)
