# `dsh-carry-steps`

具有明确顺序的行动或过程。

## 用法

```dsh-carry-ui
<dsh-carry-steps heading="检索修复顺序">
  <ol>
    <li>
      <h4>定位</h4>
      <p>核对索引记录。</p>
    </li>
    <li>
      <h4>修复并复验</h4>
      <p>重新收录受影响页面。</p>
      <p slot="outcome">原查询能返回相关页面。</p>
    </li>
  </ol>
</dsh-carry-steps>
```

## API

| 结构 / 属性                 | 说明                     |
| --------------------------- | ------------------------ |
| 直属 ol，内含 li            | 自动呈现阶段序号及顺序。 |
| li 内的 h4、p 等            | 行动名称与说明。         |
| li 内的 p slot="conditions" | 进入条件。               |
| li 内的 p slot="outcome"    | 阶段成果或完成依据。     |
| 根下 p slot="conditions"    | 共同前提。               |

[组件库与通用接口](../carry-ui.md)
