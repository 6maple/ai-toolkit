# Carry UI 组件库

本组件库提供十一种业务组件及可在文本组件内组合的基础呈现元素。布局、色彩、图标和排版由 Carry UI 负责。

选择组件后，查阅对应文档。各组件文档位于 Skill 资源目录的 `references/components/`。

## 通用接口

- 一个 `dsh-carry-ui` 代码块内使用 HTML，可包含一个或多个独立的业务组件。业务组件作为代码块的直接子元素。
- 文本组件支持普通文本和 HTML 内容。各组件的专属结构按需组合，各用法示例可按实际内容调整。
- 一个组件的普通内容无需 slot；slot 指定内容角色并启用对应呈现。

| 属性             | 位置     | 类型 / 取值                    |
| ---------------- | -------- | ------------------------------ |
| heading          | 根元素   | 可选字符串                     |
| slot             | 内容元素 | 各组件 API 中的角色名，可省略  |
| href             | a        | HTTP(S) 地址，不含用户名或密码 |
| scope            | th       | row、col、rowgroup、colgroup   |
| colspan、rowspan | th、td   | 1–100 的正整数                 |

- 内容支持文本及以下标签：p、h3、h4、h5、section、div、dl、dt、dd、ul、ol、li、strong、b、em、i、code、pre、kbd、samp、span、small、a、br、hr、blockquote、figure、figcaption、table、caption、thead、tbody、tfoot、tr、th、td、details、summary。
- dl 使用 dt/dd 属性对（也可用 div 分组），ul、ol 使用 li，table 使用标准表格结构。
- 使用标准标签闭合及文本转义。组件只接受文档所列属性。SVG 属性与元素见下方 SVG 组件文档。
- 文本组件提供非空内容或 heading。

通用内容角色：`lead` 突出主要结论，`details` 分隔详细说明，`conditions` 标记条件，`boundary` 标记限制或范围。

## 业务组件

| 组件                                           | 用途                       |
| ---------------------------------------------- | -------------------------- |
| [dsh-carry-answer](components/answer.md)       | 核心判断与理由、条件       |
| [dsh-carry-overview](components/overview.md)   | 复杂事项的主要方面及结论   |
| [dsh-carry-profile](components/profile.md)     | 对象的身份、简介与属性     |
| [dsh-carry-explain](components/explain.md)     | 概念、机制和关系           |
| [dsh-carry-compare](components/compare.md)     | 多个方案的共同维度比较     |
| [dsh-carry-result](components/result.md)       | 多项检查或工作的实际结果   |
| [dsh-carry-diagnosis](components/diagnosis.md) | 问题原因、影响、处理与验证 |
| [dsh-carry-notice](components/notice.md)       | 重要前提、限制或风险       |
| [dsh-carry-steps](components/steps.md)         | 有明确顺序的行动或过程     |
| [dsh-carry-evidence](components/evidence.md)   | 主张、依据、反证与范围     |
| [dsh-carry-svg](components/svg.md)             | 静态图形                   |

## 基础呈现元素

基础呈现元素可放在任意文本业务组件内，和普通 HTML 一起使用。

| 元素                                           | 用途                                 |
| ---------------------------------------------- | ------------------------------------ |
| [dsh-carry-tag](components/tag.md)             | 短标签、分类、独立名称和简短状态     |
| [dsh-carry-item](components/item.md)           | 标题、说明、属性及相关内容组成的条目 |
| [details / summary](components/collapsible.md) | 可展开的补充内容                     |
