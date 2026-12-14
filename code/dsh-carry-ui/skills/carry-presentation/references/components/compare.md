# `dsh-carry-compare`

多个候选方案在共同维度上的比较。

## 用法

```dsh-carry-ui
<dsh-carry-compare heading="知识库方案">
  <table slot="criteria">
    <thead>
      <tr><th>候选</th><th>收益</th><th>代价</th></tr>
    </thead>
    <tbody>
      <tr>
        <th scope="row">静态文档站</th>
        <td>版本库维护</td>
        <td>编辑门槛高</td>
      </tr>
      <tr>
        <th scope="row">托管知识库</th>
        <td>浏览器编辑</td>
        <td>订阅费用待确认</td>
      </tr>
    </tbody>
  </table>
</dsh-carry-compare>
```

## API

| 结构 / 属性                            | 说明                                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| table                                  | 比较矩阵；候选可在行或列。                                                         |
| tr data-recommended="true"             | 候选在行时，在 tbody 的候选行设置，首格为 th scope="row"；突出该候选，可标记多行。 |
| 直属 section slot="options"            | 候选列表，内部 section 以 h4 命名，p 为简述。                                      |
| 直属 section slot="criteria"           | 共同维度，h4 为维度名称，dl 的 dt 为候选名称，dd 为对应值；可重复。                |
| p slot="lead"                          | 比较前提或判断。                                                                   |
| p slot="boundary" 或 slot="conditions" | 比较范围或条件。                                                                   |

options 与 criteria 配合时，dt 使用与候选 h4 相同的名称；当每个维度完整、唯一地对应全部候选名称时，候选名称获得一致的配色。未知值写明未知。

## 候选与共同维度

使用 `options` 介绍候选，使用一个或多个 `criteria` 比较共同维度。

```dsh-carry-ui
<dsh-carry-compare heading="知识库编辑方式">
  <section slot="options">
    <section>
      <h4>静态文档站</h4>
      <p>通过版本库维护。</p>
    </section>
    <section>
      <h4>托管知识库</h4>
      <p>由服务商托管。</p>
    </section>
  </section>
  <section slot="criteria">
    <h4>编辑方式</h4>
    <dl>
      <dt>静态文档站</dt>
      <dd>编辑 Markdown</dd>
      <dt>托管知识库</dt>
      <dd>浏览器编辑</dd>
    </dl>
  </section>
  <section slot="criteria">
    <h4>维护责任</h4>
    <dl>
      <dt>静态文档站</dt>
      <dd>维护发布任务</dd>
      <dt>托管知识库</dt>
      <dd>服务商维护平台</dd>
    </dl>
  </section>
</dsh-carry-compare>
```

[组件库与通用接口](../carry-ui.md)
