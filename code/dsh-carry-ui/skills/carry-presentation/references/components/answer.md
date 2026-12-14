# `dsh-carry-answer`

核心判断、建议及其理由与条件。

## 用法

```dsh-carry-ui
<dsh-carry-answer heading="检查建议">
  <p slot="lead">先核对索引记录。</p>
  <dl>
    <dt>前提</dt>
    <dd>确认页面可以访问</dd>
  </dl>
</dsh-carry-answer>
```

## API

| 结构 / 属性                            | 说明                           |
| -------------------------------------- | ------------------------------ |
| 直属 p slot="lead"                     | 核心判断，以较大字号突出显示。 |
| p、ul、dl、section                     | 理由及说明。                   |
| p slot="conditions" 或 slot="boundary" | 适用条件或限制。               |
| section slot="details"                 | 详细说明。                     |

[组件库与通用接口](../carry-ui.md)
