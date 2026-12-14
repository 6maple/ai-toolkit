# `dsh-carry-diagnosis`

问题及原因的确定程度、影响、处理和验证。

## 用法

```dsh-carry-ui
<dsh-carry-diagnosis heading="检索失败">
  <ul slot="causes">
    <li data-certainty="confirmed">
      <h4>索引缺少相关页面</h4>
      <ul slot="causes">
        <li data-certainty="suspected">
          <h4>收录范围配置遗漏</h4>
          <p>检查收录配置。</p>
        </li>
      </ul>
    </li>
  </ul>
</dsh-carry-diagnosis>
```

## API

| 结构 / 属性              | 说明                                                         |
| ------------------------ | ------------------------------------------------------------ |
| heading 或 p slot="lead" | 问题现象。                                                   |
| li[data-certainty]       | 原因及确认程度；h4、p、dl 等承载名称、解释、依据、处理方法。 |
| ul slot="causes"         | 原因列表。li 内直属包含同角色 ul 时，子 li 为上游原因。      |
| section slot="excluded"  | 已排除因素。                                                 |
| section slot="details"   | 其他说明及验证。                                             |

明确的 causes 链中，confirmed、suspected 生成相应上游关系标记；unknown 不生成因果连接。普通列表不表示因果层次。

### `data-certainty` 取值

| 属性值      | 含义             |
| ----------- | ---------------- |
| `confirmed` | 已确认原因       |
| `suspected` | 可能原因，未证实 |
| `unknown`   | 原因尚未确定     |

[组件库与通用接口](../carry-ui.md)
