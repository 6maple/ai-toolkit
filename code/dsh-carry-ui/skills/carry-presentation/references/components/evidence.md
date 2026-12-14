# `dsh-carry-evidence`

主张、支持依据、反证及证据缺口。

## 用法

```dsh-carry-ui
<dsh-carry-evidence heading="检索检查">
  <section slot="claim">
    <h4>页面已被索引</h4>
    <p slot="lead">尚不能确认。</p>
    <ul>
      <li data-support="inconclusive">
        <h4>页面访问检查</h4>
        <p>页面可以打开。</p>
        <p slot="boundary">不能证明已经被索引。</p>
        <small>来源：试点检查记录（示例）</small>
      </li>
    </ul>
  </section>
</dsh-carry-evidence>
```

## API

| 结构 / 属性                     | 说明                                                            |
| ------------------------------- | --------------------------------------------------------------- |
| heading 或 section slot="claim" | 主张；多个主张可分别用 section，内含 h4 命名主张。              |
| p slot="lead"                   | 当前判断。                                                      |
| li[data-support]                | 证据条目，h4 为名称，p 为发现，可包含 blockquote、small、a 等。 |
| p slot="boundary"               | 证明范围；可放于对应 li 或主张内。                              |

claim 内的 data-support 相对于该主张；根 ul 的 data-support 相对于当前判断。证据条目在标题之后只有连续的普通 p，且紧随其后为 p slot="boundary" 时，发现与证明范围可并排呈现。

### `data-support` 取值

| 属性值         | 含义           |
| -------------- | -------------- |
| `supports`     | 支持判断或主张 |
| `contradicts`  | 反证           |
| `inconclusive` | 证据不足       |

[组件库与通用接口](../carry-ui.md)
