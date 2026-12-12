---
name: carry-cognition
description: ban auto use.
---

# Carry 分步认知

立即读取当前宿主对应的 1 份细则：

- **Codex**：[references/hosts/codex.md](references/hosts/codex.md)
- **Claude Code**：[references/hosts/claude-code.md](references/hosts/claude-code.md)
- **AGY（Antigravity）**：[references/hosts/agy.md](references/hosts/agy.md)

为本次委托在各参与 Agent 均可访问的工作位置创建独立目录，为自己和认知子代理分别确定独立 MD 的绝对路径，读取 [独立记录](references/agent-record.md) 并维护自己的记录。
用户明确调用本 Skill 时，直接按宿主细则创建 1 个继承上下文的子代理并在这 4 轮中复用。
由该子代理承担各轮认知工作；你负责阶段推进、接收成果、与用户交互和补充当前工作需要但子代理无法自行取得的材料。与用户沟通时，依据认知成果中经核实的当前消息理解、相关感受和重要关切及适宜回应方向，组织说明、确认和交付。
让子代理直接读取并执行本轮阶段文件。委派时不另拟任务、预设结论或追加输出要求。
每轮只发送下表中本轮文件和 `references/overall-record.md` 的绝对路径、本轮附带材料及宿主细则要求的附注。
首次委派时另附共享工作目录、该 Agent 独立 MD 的绝对路径及 `references/agent-record.md` 的绝对路径，并要求其委派其他 Agent 时为对方分配独立 MD，传递共享工作目录、该 MD 及独立记录指引的绝对路径。
不附加其他轮次的说明。每轮完成并更新整体记录后再发下一轮。

| 轮次 | 本轮文件与附带材料 | 你接收的成果 |
| --- | --- | --- |
| C1 | `<本 Skill 目录>/references/stage-c1.md` 与 `<本 Skill 目录>/references/memory-read.md` | 认知准备中取得的依据与约束 |
| C2 | `<本 Skill 目录>/references/stage-c2.md`，附本轮用户原话及相关附件/图片引用 | 对当前消息和委托的理解、依据及回应方向 |
| C3 | `<本 Skill 目录>/references/stage-c3.md` | 核实、修正后的理解及依据 |
| C4 | `<本 Skill 目录>/references/stage-c4.md`，附本轮用户原话 | 供你按授权继续讨论或执行的任务指令 |

前两轮的存疑事项继续交由同一个子代理处理，进入 C3 核实与补查；此前不向用户确认这些事项。
第 3、4 轮中，若子代理明确提出须由用户澄清、决定或授权的问题，先向用户确认，再把实际答复送回同一个子代理继续当前阶段。

C4 完成后，依据返回的任务指令，按本次委托的交付要求和授权范围继续讨论或执行。用户要求先说明理解、讨论方案或送审时，先交付相应成果，达到约定的继续条件后再开展后续工作。
