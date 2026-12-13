# 当前架构 · V6

原始决定见 background-and-goals.md：统一 dsh-carry-ui 围栏内 HTML，浏览器原生 HTML Parser、Custom Elements、Shadow DOM，不建立通用 JSON UI 协议。V5 恢复该决定。当前目录为十种文本业务组件及静态 SVG。旧 Probe、事件回传与图表不在本期。

## Host

src/index.mts 使用 systemPrompt.section 注册 carry-ui-presentation（order 90，interpolate false）。src/model-instructions.mts 按真实信息类型提供组件用途、原生 HTML 结构、固定语义值与十一份完整示例。根对话自动获得指引，委派子会话返回空文本。

## Client

Assistant 回复 dsh-carry-ui Fence -> conversation.chat.markdown.fence HOC -> 惰性 template 的原生 HTML Parser -> 白名单节点与属性重建/组件语义检查 -> React NativeContent 挂载已验证的 DOM -> 浏览器升级 dsh-carry-answer 等十一种注册的真实 Custom Elements -> 每个元素独立 Shadow DOM -> React 主题外壳与原生 HTML 内容呈现。

business-fence.ts 只通过原生 HTML parser 解析，不用自定义 HTML/AST parser；不会将输入 HTML 直接插入 live DOM。只允许注册根组件、有限普通语义标签、语义属性、合法 HTTP(S) 链接及静态 SVG。脚本、事件、任意 class/style、外部资源、不明元素或不合法的关键语义值会回退原始围栏。围栏未完成也保留源代码。静态 SVG 继续通过 static-svg.ts 白名单，局部 ID 重写隔离。宿主原有普通 Markdown 不变。

business-element.tsx 为十一种真实元素注册不同构造器（共用基础类），管理 React Root 生命周期和共享独立深浅主题。html-presentation.ts 将经过校验的 Light DOM 内容原生克隆至 Shadow DOM，保持粗体、代码、列表、链接等语义；slot 属性标识 lead、summary、details 等内容角色，由组件组织样式，当前没有使用浏览器的 slot 投影（避免宿主样式影响深层内容）。状态汇总、语义图标、列表标记由组件生成。business.css 是统一视觉规范：正文15px，标题、关键事实和辅助信息分层，Overview 纵向 dt/dd 和 section slot=summary 分组，状态数字与标签分层；短内容按内容宽度，长内容有宽度上限。同一围栏只显示一个主题入口，全页面共享主题；连续 Notice 组等宽。内部标记由插件添加，模型无需填写。

legacy-html.ts 与 model.ts 仅用于兼容旧 JSON/标签包裹的 JSON；旧数据先验证再转成安全 HTML，进入相同 HTML 渲染链路。此前的 JSON BusinessView 已删除。历史 Notice 多项拆成独立 Notice 元素，信息保持完整。

## 验证

DSH 0.3.0-rc.1 类型、React 19.3.1。新旧输入、十一种实际组件、同围栏多组件、正式提示词示例、恶意 HTML/SVG、主题、生命周期及历史会话回放通过集成测试。V6 Chrome 真浏览器检查 136 个呈现实例全部通过，深浅截图及报告已生成；DSH 最终视觉与真实模型组织质量待用户验收。
