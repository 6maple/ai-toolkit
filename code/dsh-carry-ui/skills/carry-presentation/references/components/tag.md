# `dsh-carry-tag`

呈现简短的行内标签，支持多种样式。

多个标签自然换行。默认中性色。

## 用法

```dsh-carry-ui
<dsh-carry-profile heading="工程结构">
  <dl>
    <dt>技术栈</dt>
    <dd>
      <dsh-carry-tag>Electron 45</dsh-carry-tag>
      <dsh-carry-tag>React 19</dsh-carry-tag>
      <dsh-carry-tag>TypeScript</dsh-carry-tag>
      <dsh-carry-tag>Tailwind CSS 4</dsh-carry-tag>
    </dd>
  </dl>
</dsh-carry-profile>
```

## API

| 属性 / 内容 | 类型 / 取值                                              | 说明                                             |
| ----------- | -------------------------------------------------------- | ------------------------------------------------ |
| variant     | neutral（默认）、outline、info、success、warning、danger | 标签样式；普通分类使用中性色，状态色对应实际状态 |
| 内容        | 非空文本                                                 | 标签文字                                         |

## 样式变体

用 `variant` 指定样式。

```dsh-carry-ui
<dsh-carry-profile heading="标签样式">
  <p>
    <dsh-carry-tag>默认</dsh-carry-tag>
    <dsh-carry-tag variant="outline">描边</dsh-carry-tag>
    <dsh-carry-tag variant="info">信息</dsh-carry-tag>
    <dsh-carry-tag variant="success">通过</dsh-carry-tag>
    <dsh-carry-tag variant="warning">待确认</dsh-carry-tag>
    <dsh-carry-tag variant="danger">失败</dsh-carry-tag>
  </p>
</dsh-carry-profile>
```

[组件库与通用接口](../carry-ui.md)
