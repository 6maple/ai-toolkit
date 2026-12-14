# `dsh-carry-svg`

呈现自定义静态矢量图形。

## 用法

```dsh-carry-ui
<dsh-carry-svg heading="地点关系">
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90">
    <rect x="5" y="5" width="150" height="80" rx="5" fill="var(--carry-soft)" stroke="currentColor"/>
    <text x="80" y="49" text-anchor="middle" font-size="14" fill="currentColor">城镇</text>
  </svg>
  <figcaption>虚构的空间示意。</figcaption>
</dsh-carry-svg>
```

## API

| 结构 / 属性          | 说明                                   |
| -------------------- | -------------------------------------- |
| 一个直属 svg（必需） | viewBox 为四个有限数字，宽、高为正数。 |
| figcaption           | 图形说明。                             |

支持元素：svg、g、path、rect、circle、ellipse、line、polyline、polygon、text、tspan、title、desc、defs、linearGradient、radialGradient、stop、clipPath、mask、marker、pattern。

支持属性：viewBox、width、height、x、y、x1、y1、x2、y2、cx、cy、r、rx、ry、d、points、dx、dy、rotate、transform、opacity、fill、fill-opacity、fill-rule、stroke、stroke-width、stroke-opacity、stroke-linecap、stroke-linejoin、stroke-dasharray、stroke-dashoffset、stroke-miterlimit、clip-rule、clip-path、mask、marker-start、marker-mid、marker-end、vector-effect、text-anchor、dominant-baseline、alignment-baseline、font-size、font-weight、font-style、font-family、letter-spacing、textLength、lengthAdjust、id、offset、stop-color、stop-opacity、gradientUnits、gradientTransform、spreadMethod、fx、fy、fr、clipPathUnits、maskUnits、maskContentUnits、markerWidth、markerHeight、markerUnits、refX、refY、orient、patternUnits、patternContentUnits、patternTransform、preserveAspectRatio。根 svg 的 width、height 由渲染器处理。viewBox 定义内部坐标和宽高比，图形占满组件内容区宽度并等比缩放。

局部引用使用 url(#id)，id 在同一 SVG 中唯一且存在；fill、stroke、clip-path、mask、marker-start、marker-mid、marker-end 支持局部引用。不使用外部资源、脚本、样式或事件属性。颜色支持 currentColor、none、普通色值及以下主题变量：var(--carry-ink)、var(--carry-muted)、var(--carry-paper)、var(--carry-soft)、var(--carry-line)、var(--carry-blue)、var(--carry-bluebg)、var(--carry-teal)、var(--carry-tealbg)、var(--carry-violet)、var(--carry-violetbg)、var(--carry-cyan)、var(--carry-cyanbg)、var(--carry-rose)、var(--carry-rosebg)、var(--carry-slate)、var(--carry-slatebg)、var(--carry-green)、var(--carry-greenbg)、var(--carry-amber)、var(--carry-amberbg)、var(--carry-red)、var(--carry-redbg)。

[组件库与通用接口](../carry-ui.md)
