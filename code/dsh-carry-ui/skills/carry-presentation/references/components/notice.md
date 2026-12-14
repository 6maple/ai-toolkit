# `dsh-carry-notice`

重要提醒、前提、限制或风险。

## 用法

```dsh-carry-ui
<dsh-carry-notice severity="warning" heading="试用条件">
  <p>检索复验通过后再邀请成员试用。</p>
</dsh-carry-notice>
```

## API

| 结构 / 属性      | 说明                                      |
| ---------------- | ----------------------------------------- |
| 根属性 severity  | 提示等级；可省略，默认 info。取值见下表。 |
| p 或其他通用内容 | 提示正文。                                |

### `severity` 取值

| 属性值    | 含义 |
| --------- | ---- |
| `info`    | 提示 |
| `tip`     | 建议 |
| `warning` | 注意 |
| `danger`  | 风险 |

[组件库与通用接口](../carry-ui.md)
