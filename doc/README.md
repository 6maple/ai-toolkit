# Documentation

`doc/` 保存跨项目基线、ai-toolkit 项目规则和组件文档索引。组件自己的文档放在 `code/<capability>/doc/`。

## 项目共同背景、目的与研究

[项目 Base](base/README.md) 是 Brain、Carry 及相关实现共同背景、目的、长期设计思想与认识论纪律的正式入口。按该入口恢复共同认识，再按当前任务查阅有关模型研究、组件设计与真实代码。

[模型能力、局限与实际失误](research/model-capabilities-and-limitations.md) · [Carry Cognition 提示词设计账本](research/carry-cognition-prompt-design.md) · [高水平通用认知详细研究](../code/brain/doc/v7/02-generalist-cognition-research.md)

各组件的版本与实际实现状态由其自身文档和代码说明。项目协作入口为 [AGENTS.md](../AGENTS.md)。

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
| [DSH Carry 使用场景](../code/dsh-plugin-carry/doc/base/README.md) | DSH 特有的立项背景、使用场景与原始讨论入口。 |

新增通用规则时，先判断它在其他项目是否仍自然成立：跨领域认知原则进入 `ai-think/core.md`，软件领域的跨阶段稳定原则进入 `ai-think/software-core.md`，阶段顺序和 Gate 进入 `ai-think/software-workflow.md`；只有 ai-toolkit 自身约定进入 `design-rule.md`。具体组件的产品规范保留在 `code/<capability>/doc/`。
