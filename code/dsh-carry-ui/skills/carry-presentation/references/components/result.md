# `dsh-carry-result`

呈现多项结果及其状态。

组件统计已标记状态的顶层事项，子项不重复计数。

## 用法

```dsh-carry-ui
<dsh-carry-result heading="试点检查">
  <ul>
    <li data-status="passed">
      <h4>访问权限</h4>
      <p>检查通过。</p>
    </li>
    <li data-status="pending">
      <h4>成员试用</h4>
      <p>尚未验证。</p>
    </li>
    <li data-status="failed">
      <h4>全文检索</h4>
      <p>部分页面未命中。</p>
    </li>
  </ul>
</dsh-carry-result>
```

## API

| 结构 / 属性                      | 说明                                                       |
| -------------------------------- | ---------------------------------------------------------- |
| li[data-status]                  | 状态条目；h4 为事项名称，p、dl、small 等为实际结果及说明。 |
| 普通 li                          | 未标记状态的事项，保留内容。                               |
| p slot="lead" 或 slot="boundary" | 检查范围。                                                 |

组件统计已标记状态的顶层事项；子检查不重复计数。状态分布不代表整体进度。

### `data-status` 取值

| 属性值       | 含义     |
| ------------ | -------- |
| `passed`     | 通过     |
| `failed`     | 失败     |
| `inProgress` | 进行中   |
| `pending`    | 待验证   |
| `partial`    | 部分完成 |
| `unknown`    | 未知     |
| `blocked`    | 受阻     |
| `na`         | 不适用   |
| `notStarted` | 未开始   |

[组件库与通用接口](../carry-ui.md)
