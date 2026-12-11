# brain 文档入口

brain 文档现在区分四层：

~~~text
项目 doc/base/
    Brain、Carry 及相关实现共同根设计

v7/
    v7 研究与设计记录：
    evidence → interpretation → derivation → current architecture → to validate

v1..v6/
    历史版本已经形成的 Requirements / Contract / Design / implementation truth

archive/
    更早的历史原始材料与演进 evidence
~~~

## 版本状态

[三阶段深度思考流程](three-phase-workflow.md)：已验证模块的定稿位置、职责、模型入口、确定性检查和正式宿主接入边界。

| 目录 | 状态 | 用途 |
|---|---|---|
| [项目 Base](../../../doc/base/README.md) | **共同根设计** | 共同背景、目标、长期设计思想和认识论纪律。 |
| [v7/](v7/) | **版本研究记录** | 记录 v7 当时的研究与架构设计；现行工作与部署状态按最新决定、工作记录和代码核实。 |
| [v6/](v6/) | **Implemented / Verified** | v7 研究开始时的生产基线；现行部署以实际代码及运行证据为准。 |
| [v5/](v5/) | **Frozen predecessor / Implemented baseline** | v6 的 multi-project 前代基线。 |
| [v4/design-draft.md](v4/design-draft.md) | **Implemented in source / Manual acceptance pending** | 历史 model-facing cognition interface 调整记录。 |
| [v3/](v3/) | **Frozen full specification baseline** | 历史完整规格与实现基线。 |
| [v2/](v2/) | **Frozen predecessor** | v3 前代规格。 |
| [v1/](v1/) | **Frozen / Implemented baseline** | 早期实现基线。 |
| [archive/](archive/) | **Historical evidence** | 原始讨论、历史设计依据、旧 memory model 与被否方案。 |

## 重新设计 Brain 时怎样读

先按 [项目 Base](../../../doc/base/README.md) 取得共同根设计与模型研究。Brain 历史接口专项决定见 [base/README.md](base/README.md)。

涉及 v7 设计时，按需进入：

~~~text
v7/README.md
→ v7/03-problem-representation-and-control.md
→ v7/04-model-harness-brain-boundary.md
→ v7/05-design-derivation.md
→ v7/06-current-architecture.md
~~~

需要核对具体论文、旧阶段长篇推导或迁移前 Base 工作稿时，再读 v7/research/。

需要确认“用户当时到底说过什么、历史上为什么形成某设计”时，再读 archive/。

这个顺序有意避免：

~~~text
当前实现 / 当前推导
→ 被模型误当成原始目的
~~~

## v7 当时的研究阶段

以下是 v7 文档形成时的研究与审核状态；具体当前实施状态按实际代码、工作记录及用户最新决定核对。

尚未获得：

- 最终 model-facing Prompt approval；
- production Brain / Harness / Tool / renderer / code 修改授权。

当前 Gate：

~~~text
完成 Base / v7 整理
→ 收敛 LLM failure → compensation architecture
→ 形成按 owner 分开的完整中文 Prompt
→ 用户审核完整实际文字
→ 用户明确批准
→ 才进入 production 实现
~~~

## 文档 authority

不同目录不能互相偷换 authority：

- Base 中的用户根目标和长期设计思想，不因 v7 当前方案变化而变化。
- v7 research 中的 search result、论文、benchmark 和项目 observation 是 evidence，不自动等于 Architecture truth。
- v7 的 interpretation / design 是当前可修正 baseline，不反向伪装成用户最初就确认的意图。
- 历史 version 只拥有对应版本的 contract / implementation truth。
- archive 说明历史事实和演进，不直接覆盖当前 contract。
- 当前 production reality 必须从真实 code / runtime / verification 取得，不根据文档标题猜测。

## 上位方法

- [项目 Base](../../../doc/base/README.md)：共同跨版本根设计。
- [v7/](v7/)：v7 研究与架构设计记录，按具体问题查阅。
- [../design-rule.md](../../../doc/design-rule.md)：复杂软件工作的设计 / 验证方法。
- [../ai-mds/agent-dev-rules.md](../../../doc/ai-mds/agent-dev-rules.md)：Agent 项目的 Prompt / Context / Tool / State 分工与真实 Replay / Eval 方法。
