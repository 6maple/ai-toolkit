# `dsh-carry-profile`

单个对象的身份、简介与属性。

## 用法

```dsh-carry-ui
<dsh-carry-profile heading="内部知识库">
  <p>供授权成员查阅资料。</p>
  <dl>
    <dt>范围</dt>
    <dd>工作规范、操作手册</dd>
    <dt>维护</dt>
    <dd>技术团队</dd>
  </dl>
</dsh-carry-profile>
```

## API

| 结构 / 属性                  | 说明                                             |
| ---------------------------- | ------------------------------------------------ |
| heading                      | 对象名称。                                       |
| 普通 p 或 p slot="lead"      | 简介。                                           |
| 直属 dl slot="highlights"    | 关键属性，dt 为名称，dd 为简短值；短值突出显示。 |
| dl                           | 属性对。                                         |
| section 内使用 h4、dl、p、ul | 属性分组。                                       |

[组件库与通用接口](../carry-ui.md)
