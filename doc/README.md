# Documentation

`doc/` 保存跨项目基线、ai-toolkit 项目规则和组件文档索引。组件自己的文档放在 `code/<capability>/doc/`。

## Brain 的初始背景与当前设计入口

Brain 文档现在明确区分“跨版本根锚点”和“当前版本研究 / 设计”。

### 跨版本根锚点

[code/brain/doc/base/](../code/brain/doc/base/) 只保存：

- Brain 最初为什么出现、真正希望改善什么；
- “做对做准”与“自主省事”的用户目标；
- 用户明确确认的长期设计思想；
- 分清 fact / evidence / inference / hypothesis、避免把合理解释当现实等认识论纪律。

Base 不保存当前版本的 LLM benchmark、Architecture、Prompt 或 implementation 方案。

### 当前 v7

[code/brain/doc/v7/](../code/brain/doc/v7/) 保存当前正在形成的：

~~~text
LLM / cognition / Harness evidence
→ current interpretation
→ design derivation
→ current architecture
→ open / to validate
~~~

当前 v7 正在重做 Brain 的 cognition bootstrap、routing、project continuity 与 maintenance，并显式以 LLM 的 hallucination、unreliable metacognition、attention / trigger failure、premature convergence 等能力边界为输入。

v7 仍处于 **research / architecture design**，尚未批准最终 model-facing Prompt，也尚未授权基于该 Prompt 修改 production。

### 阅读

重新理解 Brain 时：

~~~text
code/brain/doc/base/
→ code/brain/doc/v7/
→ 按需要查看 code/brain/doc/archive/ 历史原始 evidence
→ 对照对应历史版本或当前 production reality
~~~

详细版本状态与阅读顺序见 [code/brain/doc/README.md](../code/brain/doc/README.md)。


## Cross-project baseline

| 文档 | 职责 |
|---|---|
| [ai-think/core.md](ai-think/core.md) | 跨项目认知与判断基线：如何理解 evidence、恢复意图和因果、判断责任/后果、控制复杂度并形成最小充分行动。 |
| [ai-think/software-core.md](ai-think/software-core.md) | 软件领域中跨阶段稳定的 truth ownership、research-backed / project-native Design、Test 和验证原则。 |
| [ai-think/software-workflow.md](ai-think/software-workflow.md) | 软件任务的唯一执行入口，以及从 Requirements 到 Acceptance 的阶段顺序、Alignment Gate、产出和回退关系。 |
| [ai-think/cognitive-model.md](ai-think/cognitive-model.md) | 长篇认知案例与历史校准材料；用于理解这些原则怎样从真实讨论中形成。 |

## Cross-project specialization

| 文档 | 职责 |
|---|---|
| [ai-mds/](ai-mds/) | AI / Agent 类型项目适用的跨项目专项规则；只在对应问题具有 Agent 特性时叠加到 `core.md` / `software-core.md` / `software-workflow.md`。 |

## Project-level

| 文档 | 职责 |
|---|---|
| [AGENTS.md](../AGENTS.md) | 项目协作与修改流程：改动依据、执行、验证与规范持续维护；[CLAUDE.md](../CLAUDE.md) 引用同一正文。 |
| [design-rule.md](design-rule.md) | 仅记录 ai-toolkit 自身采用的文档组织、capability 迭代、测试、实现和仓库规则。 |

## 安装与开发

- [开发指南](development.md)：组件开发、验证和 Copilot 开工入口。

- [仓库 README](../README.zh-CN.md)：当前组件与接入方式。
- [Brain 安装管理 CLI](../code/brain-cli/README.md)：宿主插件安装、更新和记忆迁移。
- [Brain CLI + skill](../code/brain-skill-toolkit-cli/README.md) 与[项目接入引导](../code/brain-skill-toolkit-cli/INSTALL.md)：准备本机命令并为目标项目安装 skill。

## Capabilities

| 目录 | 内容 |
|---|---|
| [code/brain/doc/](../code/brain/doc/) | brain 版本化 Requirements / Contract / Acceptance / Design 与历史 evidence。 |
| [Brain Codex 插件设计](../code/brain-codex-plugin/doc/codex-plugin.md) | Codex 宿主接入的需求、契约和设计依据。 |
| [Brain Skill CLI 设计草稿](../code/brain-skill-toolkit-cli/doc/brain-skill-toolkit-design-draft.md) | CLI 和 Skill 的设计草稿及历史审核要点。 |
| [dsh-plugin-copilot Base](../code/dsh-plugin-copilot/doc/base/README.md) | Copilot 的立项背景、目的与原始讨论入口。 |

新增通用规则时，先判断它在其他项目是否仍自然成立：跨领域认知原则进入 `ai-think/core.md`，软件领域的跨阶段稳定原则进入 `ai-think/software-core.md`，阶段顺序和 Gate 进入 `ai-think/software-workflow.md`；只有 ai-toolkit 自身约定进入 `design-rule.md`。具体组件的产品规范保留在 `code/<capability>/doc/`。
