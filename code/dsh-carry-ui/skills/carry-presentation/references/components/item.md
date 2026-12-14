# `dsh-carry-item`

组合相关内容，形成独立条目。

相邻条目以细分隔线区分。内部可组合普通 HTML 和 [Tag](tag.md)。

## 用法

```dsh-carry-ui
<dsh-carry-overview heading="工作台能力">
  <dsh-carry-item>
    <h4>阅读与审核</h4>
    <p>阅读作品、添加批注、确认创作内容。</p>
    <div><dsh-carry-tag>作者</dsh-carry-tag></div>
  </dsh-carry-item>
  <dsh-carry-item>
    <h4>AI 创作</h4>
    <p>承担构思、规划、写作及修订。</p>
    <div><dsh-carry-tag>Agent</dsh-carry-tag></div>
  </dsh-carry-item>
</dsh-carry-overview>
```

## API

| 结构                  | 说明                                   |
| --------------------- | -------------------------------------- |
| dsh-carry-item        | 非空内容，可组合文本与允许的 HTML 元素 |
| h3、h4、h5            | 可选标题                               |
| p、dl、ul、ol、div 等 | 说明及相关内容                         |

[组件库与通用接口](../carry-ui.md)
