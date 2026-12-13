# 参考资料

> 职责：集中记录 dsh-carry-ui 设计所依据的上游接口、现有插件实现和本地工程规范来源。

## 1. DSH 上游接口

以下链接固定到本机目标 DSH Desktop 对应的官方 tag：`dsh-v0.2.2-rc.5`。

- [Chat Fence 说明（中文）](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-chat/README.zh.md)
  - 说明 `conversation.chat.markdown.fence` HOC Slot 的用途、语言分发、props 和 streaming fallback。
- [Fence Slot 类型定义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-chat/src/client/contract/slots.ts)
  - 定义 Slot 为 session-scoped HOC，owner 类型为 `MarkdownDelegateFenceInfo`。
- [ChatView Fence 分发](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-chat/src/client/chat/ChatView.tsx)
  - 通过 `entryKey: fence.lang` 和默认 `children` 分发每个 Fence。
- [MarkdownDelegateFenceInfo](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-primitives/src/markdown/MarkdownDelegate.tsx)
  - 定义 `lang`、`code`、`streaming`、`meta`。
- [Fence Layer 注册实现](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-chat/src/client/fence/register.ts)
  - 展示通过 `ctx.slots.inject` 和 `ctx.slots.register` 注册语言对应的 Fence Layer。
- [Slots 子系统说明（中文）](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/subsystems/slots.zh.md)
  - 说明 Slot 的声明、生命周期、HOC 和 session scope。

## 2. AI Toolkit 现有插件参考

本地工程：

`D:\Workspace\ai-projects\ai-toolkit\code\dsh-plugin-carry\`

重点参考：

- `package.json`：DSH client inject 声明和包结构。
- `src/client/index.mjs`：现有 Fence Slot 注册方式。
- `tsdown.config.mjs`：客户端 ModuleLoader bundle。
- `README.md`：插件运行环境和版本要求。
- `AGENTS.md`：插件工程局部约定。

现有插件只作为 DSH 插件工程和构建方式参考，不直接复用其业务实现。

## 3. AI Novel Workbench 工程参考

本地工程：

`D:\Workspace\ai-projects\ai-novel-workbench\`

重点参考：

- `AICODING.md`：工程调查、设计、编码、测试和交付规范。
- `ARCH.md`：模块职责和架构边界。
- `DESIGN.md`：shadcn/ui、Tailwind、主题、组件组合和视觉验收。
- `TESTING.md`：自动化测试和 UI 验收方式。
- `package.json`、`pnpm-workspace.yaml`：工具链和包管理。
- `apps/desktop/components.json`：shadcn 配置。
- `apps/desktop/vite.config.ts`、`apps/desktop/src/renderer/styles/index.css`：Tailwind 和样式构建。
- `apps/desktop/src/renderer/style-system/README.md`：整体样式系统模型。

参考其工程规范和 UI 体系，不复制 Electron 页面结构。

## 4. 版本适用性说明

AI Toolkit 本地的 DSH 源码副本位于：

`D:\Workspace\github\deepseek-harness\`

该副本停留在 2026-08-21 的 `0.1.1-rc.2` 快照，早于本设计引用的上游版本。它不包含当前上游的 `ui-chat` Fence Slot 结构，因此不作为当前 Fence 接口的依据。

目标 Desktop runtime 与 Fence Slot 契约已按 `dsh-v0.2.2-rc.5` 核对；Desktop 实机插件加载和视觉验收仍待进行。

## 5. Client Plugin、Slot 生命周期与主题运行时

以下资料同样固定到 `dsh-v0.2.2-rc.5`，用于复核客户端包加载、Cordis 服务和主题状态：

- [Client Modules 说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/modules/README.zh.md)：说明 Host 扫描 dsh.client manifest、客户端包需要 ./client 导出、平台模块与 external。
- [Client Modules Host registry](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/modules/src/index.ts)：核对 dsh.client package discovery 和 exports['./client'] 解析。
- [DSH package manifest types](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/util/package-manifest/src/types.ts)：区分 package-level dsh.client.inject 与 Cordis service inject。
- [Shared browser platform modules](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/web/src/platform.ts)：确认 React/ReactDOM 与 Cordis/Slot runtime 的共享模块表。
- [Official client bundle wrapper](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/tsdown.client.ts)：确认 window.__ModuleLoader__.load({ id, factory }) closure-factory。
- [ui-renderer Client entry](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-renderer/src/client/index.ts)：确认 renderer 创建 SlotRegistry 并向 Cordis Context 提供 slots 服务。
- [ui-renderer SlotRegistry](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-renderer/src/client/registry.ts)：确认 slots.inject 的声明等待、caller ctx.effect 生命周期和 disposer。
- [Session standard props](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-session/src/client/index.ts)：确认 session-scoped Slot 的 sessionId 类型。
- [ui-layout Client entry](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-layout/src/client/index.ts)：确认 ThemePresenter 随 ui-layout 安装，并监听 theme/change。
- [ThemePresenter](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-layout/src/client/theme-presenter.ts)：确认 resolved active.colorScheme 被映射到 body[data-ds-dark-theme]，active.tokens 写入 body.style。
- [DSH semantic theme tokens](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-theme/src/styles/design-platform.css)：核对 Shadow CSS 映射使用的 --dsw-alias-* token 名称。

- [DSH package manifest types](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/util/package-manifest/src/types.ts)：定义 `dsh.bundle.patch`、顶层 `description` / `icon` 和本地化 metadata 类型。
- [Plugin display metadata cookbook](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/cookbook/adding-a-package.md#plugin-display-metadata)：定义 `locale/en.json`、`locale/zh.json`、`meta.title` / `meta.description` 与 `./locale/*.json` exports。
- [CLI plugin management](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/reference/README.md#plugin-management)：说明 `dsh plugin` 转发 pnpm 命令，并在成功后依据 `dsh.bundle.patch` 自动对账 Bundle 列表。
- [Desktop bundled CLI](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/desktop/README.md#bundled-command-runtime)：说明 Desktop profile 的 CLI 安装、移除和退出/重启要求。
- [Plugin Manager bundle metadata](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-plugin-manager/README.md)：说明没有 bundle patch 的依赖不会作为 plugin 展示，以及显示 metadata 的 fallback 规则。

这些接口和主题资料只证明目标 tag 的设计契约；当前插件是否能在用户 Desktop 中成功发现、加载和呈现仍需实机验收。