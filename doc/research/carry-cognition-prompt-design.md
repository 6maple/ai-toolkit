# Carry Cognition 提示词设计账本与程序控制映射

本文是 `skills/carry-cognition/` 与 `code/dsh-plugin-carry/` 共享的**唯一现行提示词设计账本**，原地更新。它记录正式提示词每条约束的设计理由、对应失误样本、以及迁移到 `dsh-plugin-carry` 后哪些应由**插件程序硬控制**、哪些留在**提示词软约束**。

- 正式执行提示词：[SKILL.md](../../skills/carry-cognition/SKILL.md) · [memory-read.md](../../skills/carry-cognition/references/memory-read.md) · [communication.md](../../skills/carry-cognition/references/communication.md)
- 模型失误基线与样本：[model-capabilities-and-limitations.md](model-capabilities-and-limitations.md)
- 早期打磨归档（冻结，不再追加）：[carry-cognition-2026-12-17.md](carry-cognition-2026-12-17.md)

## 设计底线

1. **设计理由不进 `SKILL.md` 正文**：模型可见正文只保留改变真实决策的短句指令，解释、反例与迁移备注全部记在本账本。
2. **能由程序确定的状态不靠提示词口头约束**：草稿是否已展示给用户、记忆/规范文件是否已读或过期、工作 Agent 的工具暴露面、阶段推进与日志留痕，在 `dsh-plugin-carry` 侧一律收归程序控制。
3. **语义判断留给提示词，且双向防偏**：既防“停在表面 / 漏查一手材料”，也防“高推理＋无锚点加压下的过度解读、脑补前提与同源主从共振”；不设依赖模型主观自评的逃生舱口。

## 规则账本与程序控制映射

| 规则 ID | 对应失误 / 样本 | 当前提示词落点与设计理由 | 承接归属 | `dsh-plugin-carry` 程序控制方式 | 验证状态 |
| --- | --- | --- | --- | --- | --- |
| `CC-01` | M7（忽略适用记忆） | `SKILL.md:8`、`memory-read.md`：先查阅适用记忆和专题并记录命中规则，供后续审查沿用 | 两者配合 | 插件追踪已注入/已读记忆文件 hash、工作区切换与上下文压缩事件，按需装配记忆上下文，不再靠模型每次自行回读 | 已实测（纯 Skill）；插件侧待核对接口 |
| `CC-02` | M5（职责混用） | `SKILL.md:10`：区分用于提问/回复的 Skill（主助手执行）与完成任务/交付物的 Skill（子代理执行） | 两者配合 | 插件按角色分配 Skill/工具白名单，减少模型自行判断归属的负担 | 已实测（纯 Skill） |
| `CC-03` | M2/M6、`model-guidance.md:43`（条件弱化回归） | `SKILL.md:14`：强默认委派（`除非有充分理由认定简单回答就能满足本次全部要求，否则委派`），不弱化为“复杂时再委派” | 两者配合 | `/carry` 为唯一 Carry 工作流入口；普通会话（`src/assistant-ingress.mts`）仅保留记忆读取与 `carry_remember`，不再注入 `carry_delegate`、`carry-assistant` 角色提示或 `userFacingExpression` | 纯 Skill 已实测；普通会话收口已落地（`74d21be`），待重启 DSH 实测 |
| `CC-04` | M7（上下文割裂；`3fba349b` `inheritedEventCount: 0` 导致 8m56s 历史考古；`fd44f212` 12k 字截断导致 reviewer 视野与 worker 不对称；`c7c30743` 注入原会话 ID 诱发重复回查） | `SKILL.md:16, 42-44`：全程复用同一子代理，续问只转交原话，叫停即终止 | 插件程序 | `src/dsh-host.mts:buildChildForkSeed` 让 `worker` 与 `reviewer` 对称走 DSH 原生 `buildForkSeed` + `inheritedEventCount` + `isSeeded: true`；`src/index.mts:findReusableWorkerId` 跨轮复用同父会话空闲 `worker` 并切到复用续问；移除 `carry-origin` / `carry-recent-request` / `carry_history` 与 12k 字手工截断 | 已落地（`src/dsh-host.mts`、`src/index.mts`、`src/workflow.mts`） |
| `CC-05` | 审计自身文件冲突（`session-eda9df26` `seq=55/395`）；磁盘 Skill 自动并入与绕过插件（`session-035601b7` / `5380f3e8` `seq=975`）；`worker` 重复加载 `carry-presentation` | `SKILL.md:33`：禁止把 `carry-cognition` 作为工作流执行；若任务要求核查其文件本身，仅作只读对象对照 | 插件程序 | `src/dsh-host.mts:shadowWorkerSkills` 在 `worker` 自身 scope 通过 `childCtx.get('skills')?.register(...)` 以 `invocation: { modelInvocable: false, userInvocable: false }` 同名覆盖屏蔽 `carry-cognition`、`carry-remember` 与 `carry-presentation`（`SHADOWED_WORKER_SKILLS`，覆盖新建、恢复、原生复用三条路径）；保留 `guardWorkerSkill` 作兜底 | 已实测（`74d21be`；真实 DSH 会话确认未再重复加载 `carry-presentation`） |
| `CC-06` | M1/M2（漏查一手材料、靠猜测填空） | `SKILL.md:35-39`：先讨论对齐本轮边界，按问题定查证范围并尽量并行，外部/易过时信息查一手资料，未查实标明不猜 | 提示词 | 代码无法替代语义定界；`src/diagnostics.mts` 在 `diagnostics.jsonl` 记录 `toolCount` 与按轮重置的 `step` 轨迹供复盘观测 | 已回归（`daf59777` / `3379ffe1` 有效） |
| `CC-07` | 复用子代理重复读文件（`session-eda9df26` 重复读记忆 2 次、`communication.md` 4 次；`daf59777` 重复读 `communication.md` 13 次、子代理各触发 2 次完整压缩） | `SKILL.md:42-44, 70`：拆分“首次委派”与“复用续问”；纯 Skill 阶段用可观测触发（未切换项目且未见明显遗忘既有约束）免重读 | 插件程序 | `src/context-state.mts:createSessionContextTracker` ＋ `src/dsh-host.mts` ＋ `src/index.mts` 追踪 `{ cwd, fileHashes, lastCompactionSeq }` 并监听 `compaction/*`；仅在首次、压缩后、切项目或文件 hash 变更时重注入记忆，并在 `worker` 的 `二轮核准`/`修订交付` 将 `userFacingExpression` 后置注入（`trailingBlocks`），保持核准与防脑补约束置前 | 已实测（`74d21be`；真实 DSH 会话确认 W2 后置生效且未再润色脑补） |
| `CC-08` | M5/M6（主助手越界调查或泄露内部过程；`daf59777` 纯 Skill 下主助手越界直调 59 次工具；`dcb951d9` `composeFrom` 注入 `tool:*` 与 4.3KB `<available_skills>` 噪声） | `SKILL.md:48`：每轮只看子代理交回内容，不另做调查，不向用户展开内部检视或未成稿判断 | 插件程序 | `src/dsh-host.mts` 为 `reviewer` 施加 `tools.restrict({ allow: [] })` ＋ `sandboxMode: 'read-only'`、跳过 `composeFrom`/`presets.mount`、使用 `memoryContext(..., 'reviewer')` 去掉文件工具指令 | 已落地（`src/dsh-host.mts`、`src/memory-store.mts`；待验证跳过 `composeFrom` 宿主兼容性） |
| `CC-09` | M1–M7、过度解读（`session-eda9df26` C2→C8） | `SKILL.md:50-59`：8 行检视表；第 53 行同时防“停在表面”与“无证据猜测当前提（区分有依据推断与已确认要求）”；第 56 行设“存在实际障碍或明显代价”门槛防无故重构但不压架构预警 | 提示词 | 已对齐至 `src/workflow.mts:reviewerPrompt`，保留为 `reviewer` 的语义审查维度，不拆成程序硬分支 | 已落地（`src/workflow.mts:reviewerPrompt`；纯 Skill 已在 `daf59777` / `3379ffe1` 回归） |
| `CC-10` | 同源主从前提共振（`session-eda9df26` `seq=61→123→145`）＋未交付草稿泄漏（C5→C6） | `SKILL.md:61`：主助手疑点不是用户要求，不得跨轮升格；只要针对未发给用户的草稿发消息，都注明“上一版未发给用户，最终答复只承接用户已看到的内容” | 插件程序 | `src/workflow.mts` 去掉 XML 协议壳，按 `SKILL.md` 自然文本发送，在退回 `worker` 核准/修订时自动前置 `UNDELIVERED_VISIBILITY_MARKER` 与 `DOUBTS_ANCHOR` | 已落地（`src/workflow.mts`；纯 Skill 已在 `daf59777` / `3379ffe1` 验证口径） |
| `CC-11` | M2/M3/M6、`session-eda9df26` Turn 2 过度解读与翻盘、`model-guidance.md:43` | `SKILL.md:63-68`：不设主观跳过门，统一走轻量二轮核准；去掉无锚点加压词“先往深处想想”，改为核准“实际要解决什么、实际成因和关键取舍”＋去无证据延伸；反迎合句锚定证据（`有依据就保留，有反证或漏查就改`） | 两者配合 | `src/workflow.mts` 状态机确定性推进 `W1 → R1 → W2` 并内置 `DOUBTS_ANCHOR`；`src/diagnostics.mts` 在 `turn/start` 重置每轮 `step`，在 `diagnostics.jsonl` 补齐 `model / reasoningEffort / step / toolCount / compactionCount` | 已落地（`src/workflow.mts`、`src/diagnostics.mts`、`src/index.mts`） |
| `CC-12` | M6（交付质量与沟通冗余；`3fba349b` Turn 3 无反馈自重写导致引证退化与边界丢失） | `SKILL.md:70-74`、`communication.md`：核准后直接面向用户成稿并对照沟通规范；交付检视未放行则打回修订并复审直到无实质偏差 | 两者配合 | `src/workflow.mts` 合并原冗余的“交付前复核”至 `二轮核准`，由 `交付检视 ⇄ 修订交付` 闭环复审（`MAX_REVISION_ROUNDS = 2` 熔断），结合 `CC-07` 按需注入 `userFacingExpression` | 已落地（`src/workflow.mts`、`src/dsh-host.mts`） |
| `CC-13` | M5（把能自查或能给建议的事抛给用户） | `SKILL.md:76-79`：每次向用户提问、追问或送审前，审阅整组问题原文和依据，删去不必问的问题 | 提示词 | 插件可在“挂起等用户回复”前触发统一提问审查节点 | 已实测（纯 Skill） |
| `CC-14` | M6/M7（二次转述丢细节、记忆漏提交） | `SKILL.md:81-83`：检视通过后直接呈现子代理答复不大幅重写；发出前按 `carry-remember` 提交明确要求或确认值得保留的记忆 | 插件程序 | 插件支持直通呈现已核定答复；记忆提交由 `carry-memory-service` 追踪入队与落盘回执 | 已实测（纯 Skill） |

## 端到端阶段映射（Skill 环节 ↔ 插件阶段）

| Skill 环节（`SKILL.md`） | 对应 `dsh-plugin-carry` 阶段（`src/workflow.mts`） | 控制重点 |
| --- | --- | --- |
| 记忆读取 ＋ 首次委派 / 复用续问 | `worker`：`讨论与查证` | 同父会话跨轮复用同一 `worker`（首轮原生 `buildForkSeed` 继承父会话，续问只转交用户原话）＋`CC-05` 屏蔽 `carry-cognition`、`carry-remember` 与 `carry-presentation` ＋无原会话 ID/XML 壳；`CC-07` 按 `{ cwd, fileHashes, lastCompactionSeq }` 按需重注入记忆 |
| 独立检视 ＋ 二轮核准直接成稿 | `reviewer`：`首轮独立检视` → `worker`：`二轮核准` | `reviewer` 同样走原生 `buildForkSeed` 对称继承父会话＋零工具只读（`CC-08`）＋跳过预设噪声；`worker` 在二轮核准保持核准与防脑补约束置前、`userFacingExpression` 后置注入（`trailingBlocks`），直接面向用户成稿（消除无反馈重写轮） |
| 交付检视 ⇄ 修订复审闭环 | `reviewer`：`交付检视`（若 `REVISE` → `worker`：`修订交付` → 回到 `交付检视`） | 仅当 `reviewer` 指出实质硬伤时触发修订并复审，`MAX_REVISION_ROUNDS = 2` 熔断防死循环 |
| 直接呈现 ＋ `carry-remember` 提交 | 交付收尾 → 记忆落盘 | 插件直通呈现已核定 `worker` 原文（`CC-14`），由 `carry-memory-service` 追踪队列与真实落盘回执 |

## 详细设计（2026-12-21 架构纠偏与边界收口）

基于真实 DSH `0.3.0-rc.1` 会话 `session-daf59777`（`worker: 3fba349b`、`reviewer: dcb951d9`）的解压日志审计，确立**程序与提示词的严格边界**：程序只接管 100% 固定流程、100% 稳定的条件分支与硬上下文隔离，不编造过度抽象；语义判断与修订收敛完全留给 Agent。

### 1. 编排状态机（`2+2` 固定主干 + 有界修订闭环）

- **100% 固定主干（程序确定性推进）**：`W1(讨论与查证) → R1(首轮独立检视) → W2(二轮核准并直接面向用户成稿)`。
  - 取消原独立 `W3(交付前复核)` 轮：真实日志显示在无新外部反馈时强制让 `worker` 自重写，会引发引证行号退化与待确认边界丢失（`3fba349b` Turn 2 → Turn 3）。改为在 `W2(二轮核准)` 保持核准与禁脑补约束置前、`userFacingExpression` 后置注入（`trailingBlocks`），一次完成核准与面向用户成稿。
- **语义收敛闭环（Agent 语义判定 + 程序上限保护）**：`R2(交付检视)` → 若 `PASS` 则直通交付 `worker` 原文（`CC-14`）；若 `REVISE` 且含实质疑点 → `W_revise(修订交付)` → **回到 `R2(交付检视)` 复审**，以 `MAX_REVISION_ROUNDS = 2` 作为防死循环安全阀。

### 2. `worker` 与 `reviewer` 对称原生继承与跨轮复用（2026-12-22 严格对齐 `SKILL.md`）

- **对称原生 Fork 继承（`src/dsh-host.mts:buildChildForkSeed`）**：`worker`（首次）与 `reviewer` 统一通过 `@deepseek-ai/dsh-session` 原生 `buildForkSeed(events, commandSeq - 1)` 继承父会话完整历史（`meta.isSeeded: true`、`inheritedEventCount: SessionLogOffset(commandSeq)`），彻底删除 12,000 字手工截断的 `formatParentHistoryForReviewer`，消除检视者与工作者历史视野不对称。
- **零程序式包装**：移除给 `worker` 注入的 `carry-origin`（原会话 ID / 委托 ID，曾在 `c7c30743` 诱发无效 `session_*` 回查）、`carry-recent-request`、`carry_history`、`carry-task-boundary` 内部流转元叙事以及消息上的 `<user_input>` / `<worker_draft>` / `<review_doubts>` XML 壳，严格按 `SKILL.md` 自然文本对话。
- **跨轮复用同一 `worker`（`src/index.mts:findReusableWorkerId`）**：同一父会话后续 `/carry` 优先复用最近已完成且空闲的 `worker`（经 `sessionPersistence.stat` 校验归属），并在 `carry-step` 上携带 `commandId` 隔离阶段恢复；复用续问轮（`reused: true`）按 `SKILL.md` 第 42–44 行仅转交用户原话与必要补充说明，不重发首次委派模板。

### 3. `reviewer` 彻底去噪

- **零工具 + 去预设噪声**：保留 `CC-08` `tools.restrict({ allow: [] })` ＋ `sandboxMode: 'read-only'`；创建与恢复阶段均跳过 `agentPresets.composeFrom` / `presets.mount`，消除 `tool:*` 段落与 `<available_skills>` 提示词噪声（已在 `fd44f212` 实测兼容 DSH `0.3.0-rc.4`）。
- **纯只读记忆口径（`src/memory-store.mts`）**：使用 `'reviewer'` 模式，向 `reviewer` 注入核心记忆正文但移除原生文件读取与 `carry_remember` 指令。

### 4. 诊断与回归护栏

- **按轮重置步数（`src/diagnostics.mts`）**：在 `turn/start` 将 `metrics.step` 归零，修复跨轮步数沿用旧值的问题；保留会话累计的 `toolCount` 与 `compactionCount`。
- **待真实 DSH 会话核验项**：`reviewer` 跳过 `composeFrom`/`presets.mount` 与 W2 后置/`carry-presentation` 屏蔽已在真实 DSH 会话验证通过；移除 `carry_delegate` 后的普通会话入口尚待重启 DSH 后实测。

### 5. 普通会话入口收口（2026-12-25）

- **`/carry` 为唯一入口（`src/assistant-ingress.mts`）**：普通会话仅注入 Carry 长期记忆读取入口（`registerAssistantMemory`）与维护工具（`carry_remember`），不再注入 `carry_delegate`、`carry-assistant` 角色提示、`userFacingExpression` 或后台任务管理工具，避免普通会话误触发 Carry 或与 Carry 模式重复注入。
- **不因单样本过拟合限制 W1 专业方法读取**：保留 `worker` 在 W1 按需读取 `carry-software` / `carry-agent-design` / `carry-instructions` / `dsh-doc` 的能力。

## 已否决备选方案与原因

- **二轮主观跳过门**（“无新增事实主张且无明显偏差则跳过”）：踩中 `model-guidance.md:43` 的条件弱化回归，且用 `session-eda9df26` Turn 2 反测同样不会跳过；改由稳态二轮核准防翻盘。
- **删掉二轮中的“实际成因与关键取舍”**：诱发过度解读的是无锚点加压词“先往深处想想”，删掉“关键取舍”会削弱复杂决策的代价辨明。
- **只强调“不要仅因被追问就改口”**：高推理模型易发生事后合理化（`01-llm-capability-and-failures.md` §6），改为证据锚点（`有依据就保留，有反证或漏查就改`）。
- **把每次新失误扩写进 `SKILL.md` 长检查单或另派独立监视代理**：拉长高推理权衡耗时（如 `session-eda9df26` T4S3 达 17,761 chars）或导致调查发散（如 2026-12-14 的 94 次工具样本）；改由极简结构边界与单子代理复用收口。
- **在纯 Skill 阶段用“未发生上下文压缩”作免重读条件**：双窗口下主助手不可靠感知子代理内部压缩状态；纯 Skill 改用可观测触发（未切换项目且未见明显遗忘），压缩追踪留给插件程序硬控制。

- **已否决备选方案补充（2026-12-22 `session-035601b7` / `5380f3e8` 复盘）**：
  - **在 `worker` 的 `carry-task-boundary` 中新增“你是被 Carry 委派的子代理 / 忽略 `"lead"` / 不要调用 `carry-cognition`”身份锚定句**：日志显示 `5380f3e8` 递归 `subagent_fork("carry-eda9")` 的触发叠加了继承历史中的旧 `/carry-cognition` `<skill_content>`（`seq=794/843/907`）、DSH 注入的 `"lead"`（`seq=974`）和 `<available_skills>` 泄漏（`seq=975`）。用户确认“从纯 Skill 切过来的老会话”属临时过渡阶段，无需把过度防御与单次故障补丁写进常驻提示词；本次仅做程序侧 Skill 屏蔽（保留 `guardWorkerSkill` 兜底）。
  - **在提示词里口头要求跳过 `carry-presentation`（2026-12-25 纠偏）**：早期曾保留 `carry-presentation`，但在真实会话中引发与 W2 `userFacingExpression` 重复加载；现已统一改为在 `worker` scope 通过 `SHADOWED_WORKER_SKILLS` 代码屏蔽，不靠提示词自觉跳过。
- **DSH `0.3.0-rc.4` `dsh-skill` API 实证边界**：`SkillRegistry` 无 `exclude / deny / restrict` 接口；但 `collectFresh` 按 `[global, ...chainLayers(agent)]` 合并且最内层同名条目无条件覆盖外层，`dsh-tool-skill` 在目录生成、工具加载与 `/name` 触发三处均尊重 `invocation: { modelInvocable: false, userInvocable: false }`，因此可在 `worker` scope 内零侵入完成屏蔽。
- **DSH `0.3.0-rc.4` 依赖与运行时迁移**：`code/dsh-plugin-carry/package.json` 升级至 `@deepseek-ai/dsh-*@0.3.0-rc.4`（含 `@deepseek-ai/dsh-session-store@0.3.0-rc.4`）与 `@deepseek-ai/cordis@4.2.1`；`pluginRecordOf` / `appendPluginRecord` 迁至 `@deepseek-ai/dsh-session-store`；移除已废弃的 `ToolRegistrationOptions` / `tools.register(..., { when })` 2 参调用与 `tools.executable`（改由各工具 `execute` 内校验并保持静态目录，利于 KV 缓存）。同时修正 `parseReviewVerdict` 的中文 `放行` 边界、`workflow.mts` 空 `W2` 静默回退 `W1` 草稿，以及 `dsh-host.mts` 对 `missing-final-text` 在新答复/`carry-continue` 时的恢复条件。

## 持续更新规则

本账本由 `code/dsh-plugin-carry/AGENTS.md` 引用维护，仅在以下三类事件发生时原地更新（不新建日期副本）：

1. **提示词改动**：修改 `skills/carry-cognition/SKILL.md`、`references/` 或 `code/dsh-plugin-carry/src/workflow.mts` 中的提示词时，同步更新对应 `CC-*` 行的落点、理由与验证状态。
2. **日志暴露新问题**：真实 DSH 会话日志（经 `code/dsh-plugin-carry/scripts/inspect-messages.mjs` 还原）暴露新失误或副作用时，先在 `model-capabilities-and-limitations.md` 记录样本，再在本账本更新对应规则状态或新增条目。
3. **规则从提示词迁移到程序**：某条规则由 `dsh-plugin-carry` 程序硬控制接管后，把“承接归属”更新为 `插件程序`，记录具体源码位置，并精简 `SKILL.md` 中可删去的口头兜底句。

## 回归验收标准与待核实项

用新版 `skills/carry-cognition/SKILL.md` 跑真实 DSH 会话后，通过 `inspect-messages.mjs` 与 `diagnostics.jsonl` 核对以下可观测判据：

1. **首次委派（含源码/日志核查）**：二轮核准仍能倒逼补查一手材料（不因去掉“往深处想”而退回表面结论），且主助手疑点未在后续轮次被自动升格为既定前提。
2. **同会话短续问（类似 `session-eda9df26` Turn 2）**：不重复读取未更新的 `memory-read.md` / `USER.md` / `communication.md`；无新外部证据时不发生无依据翻盘，最终答复不引用被主助手拦截的内部草稿。
3. **审计 `carry-cognition` 自身文件**：子代理正常只读核查目标文件，不触发递归调用，也不因禁令冲突卡住。

**待核实项**：
- 重启 DSH 后实测移除 `carry_delegate` 的普通会话行为，确认仅保留记忆读取与 `carry_remember` 且不重复注入。
- 后续调整记忆结构时核对项目记忆 `carry-wire-surface.md` 与 `prompt-writing-practices.md`，确认与本账本无口径冲突。
