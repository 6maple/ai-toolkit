# dsh-plugin-carry

Carry 在 DSH 原助手中接受委托，程序组织认知与执行 Agent 的八个阶段，利用真实会话记录承接成果、等待答复、继续和交付。普通对话由原助手处理。支持锁定的 DSH Desktop 0.2.2-rc.5；其他版本需实际验证。

## 使用

启用 Carry 后，原助手沿用 DSH 当前原生 Agent 预设，插件追加 Carry 角色提示、记忆上下文和按需工具。无需设置专用预设。主动替换完整系统提示或过滤 Carry 工具的特殊预设可能限制这些能力；按实际装配核对。旧试用配置 `assistantPresets` 不再决定启用范围。

在原助手中自然表达委托、纠正、需要保存的长期记忆或普通问题。原助手根据实际用户消息和任务状态使用相应动作。输入框选择 Carry 模式后直接发送，模式记忆在当前会话，原生输入机制保留草稿和附件；切回普通模式继续原助手对话。也可以直接输入 `/carry <委托>`，附上 DSH 接收的图片和文件，或只提交附件。实际原话、附件引用和任务身份保存到原会话，刷新确认后返回受理回执。

右侧工作台默认按 DSH rc5 最小宽度 300px 显示委托、任务阶段及待答复问题，用户可拖宽。点击任务跳转主区域原生会话，侧栏保留任务列表；工作会话的输入区提供返回助手入口。模型正文与工具过程由原生会话显示；程序在继续时复用已打开且符合当前委托身份的空闲工作 Agent。完成后原助手收到真实交付。可以从工作台停止当前运行（保留成果）、继续、取消不再处理的委托、查看记忆维护状态；有问题时在原助手实际回答。会话顶部的「Carry 会话历史」可回看普通交流和 Carry 交付；「清空显示」仅改变本机显示偏好。

重新打开原会话后，未结束的委托可能显示已中断，可从工作台继续，复用已可靠确认的阶段成果，未确认阶段依原要求和实际已有成果继续。既有旧流程记录保留原引擎处理，旧子会话地址仍可回查。

~~~text
原助手 → 认知 Agent：准备 → 认知 → 检视 → 确认
       → 执行 Agent：计划 → 检视 → 执行 → 整体验收
实际交付 → 原助手
~~~

Carry 复用 DSH Agent、持久会话、原生专业子 Agent、工具和权限能力。阶段提示在 [src/workflow.mts](src/workflow.mts)，程序按实际阶段输入和回执推进。[DSH Agent 生命周期](https://deepseek-harness.github.io/deepseek-harness/en/reference/agent-lifecycle) · [DSH 子代理](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/subagent)

## 内置方法

工作 Agent 按实际任务通过 DSH 原生 Skill 加载报告写作、软件工作、Agent 设计和提示词写法等专业方法；普通用户答复和最终交付使用产品基础表达引导。原生 Skill 加载能力不可用时，提供相应方法文件入口供原生文件工具读取。方法随产品交付，独立长期记忆维护根据真实工作积累用户及项目认识。空记忆库也可以正常开始工作。

## 独立记忆

默认 `~/.carry-brain/`（可用 `memoryRoot` 指定）。全局 USER.md、项目 MEMORY.md 提供核心认识及专题入口，模型用普通原生文件工具按需读取。项目绑定使用真实工作区。旧 Brain 存储保留原样，不依赖旧桥接运行。

全局维护服务串行处理定时增量、手动补跑和明确长期记忆请求。独立维护 Agent 分三轮形成认识、维护实际文件、检视并提交；失败范围保留，重试以真实来源及当前文件为依据。无新增材料时不调用模型。明确请求不等于已保存，须看实际完成结果。

独立维护默认使用 DSH 当前默认原生预设和模型。可选 `memoryMaintenancePreset` 指定已有原生预设，`memoryMaintenanceProvider` 与 `memoryMaintenanceModel` 需成对指定才覆盖默认模型。默认 `memoryMaintenancePermissionPreset: auto`，实际原生权限预设须可用。维护须获得普通文件工具及适用原生能力。实际交流或委托使原助手成为维护来源；仅打开旧会话不登记，已经登记的来源按既有进度继续。 `memoryMaintenanceAutomatic` 默认 true，测试时可关闭，`memoryMaintenanceIntervalMs` 默认86400000，`memoryMaintenanceMaxChars` 默认150000。输入 `/carry-memory-status` 查看来源、队列、配置及近期结果，`/carry-memory` 手动补跑。

## 诊断与桌面验收

默认诊断日志为 `DSH_HOME/storages/dsh-plugin-carry/diagnostics.jsonl`（DSH_HOME 未设置时使用 `~/.dsh`）。可配置 `diagnosticsFile`。每次插件加载有独立 run ID，日志记录启动配置、代理身份、委托持久确认、阶段、会话事件位置、工具名及失败、维护请求、来源和范围、完成与错误。DSH 原生会话日志保存完整消息和工具正文，通过 sessionId、eventSeq 等关联。诊断错误消息与路径可能包含工作资料，外发前检查敏感信息。

Windows 实时查看：

~~~powershell
Get-Content "$env:USERPROFILE/.dsh/storages/dsh-plugin-carry/diagnostics.jsonl" -Tail 80 -Wait
~~~

首次验证在 DSH Desktop 使用普通原生助手会话，确认普通问答正常，再给一件小而真实的委托，查看工作台、最终交付和后续纠正。从空记忆开始，在实际交流或工作中产生长期要求或可复用经验。启用自动维护并核对队列、实际写入及后续任务使用；再验证一次明确长期记忆请求。旧 Brain 记忆迁移安排在 Carry 验收通过后。若失败，记录实际原话、出现时间、会话或任务 ID、可见错误；根据诊断及原生会话日志定位问题。实际 Desktop 渲染、自动审批、模型遵循与维护质量由真实验收确认。

## 安装和工程验证

需要 Node.js 24 或更新版本（node:sqlite），DSH 0.2.2-rc.5。组件目录执行：

~~~powershell
pnpm install --frozen-lockfile
pnpm build:client
pnpm typecheck
pnpm test
~~~

浏览器源码在 [src/client](src/client)，tsdown 构建为 lib/client.js。界面插件随 DSH 加载。服务端由 lib/index.js 直接导出 src/index.mts。旧流程记录由 `stateFile` 指定，默认 DSH_HOME/storages/dsh-plugin-carry/runs.sqlite。

Desktop 使用内置的 dsh.cmd 链接安装，目标 profile 为 desktop：

~~~powershell
& '<Desktop 安装目录>/resources/runtime/cli/bin/dsh.cmd' plugin --profile desktop add 'link:D:/Workspace/ai-projects/ai-toolkit/code/dsh-plugin-carry'
~~~

在 desktop 的 cordis.patch.yml 中配置 HMR：

~~~yaml
- id: hmr
  config:
    base: 'file:///D:/Workspace/ai-projects/ai-toolkit/code/dsh-plugin-carry/'
    root: ['.']
~~~

链接安装直接使用源文件；源码重载会中止运行中的委托，新增配置或预设后完整重启 Desktop。修改浏览器源码后重建 lib/client.js。 [DSH 插件安装](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish) · [DSH HMR](https://deepseek-harness.github.io/deepseek-harness/en/develop/cordis-tutorial/06-composition-and-hmr) · [立项目的](doc/base/README.md)。
