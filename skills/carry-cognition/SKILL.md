---
name: carry-cognition
description: ban auto use.
---

# Carry 分步认知

立即读取当前宿主对应的 1 份细则：

- **Codex**：[references/hosts/codex.md](references/hosts/codex.md)
- **Claude Code**：[references/hosts/claude-code.md](references/hosts/claude-code.md)
- **AGY（Antigravity）**：[references/hosts/agy.md](references/hosts/agy.md)

按宿主细则创建 1 个继承上下文的子代理并在这 4 轮中复用。
每轮只发送对应文件的绝对路径、下列附带材料及宿主细则要求的附注，供子代理直接读取并执行。每轮完成后再发下一轮：

1. **C1**：`<本 Skill 目录>/references/stage-c1.md` 与 `<本 Skill 目录>/references/memory-read.md`
2. **C2**：`<本 Skill 目录>/references/stage-c2.md`，附本轮用户原话及相关附件/图片引用
3. **C3**：`<本 Skill 目录>/references/stage-c3.md`
4. **C4**：`<本 Skill 目录>/references/stage-c4.md`，附本轮用户原话

前两轮的存疑事项继续交由同一个子代理处理。
第 3、4 轮中，若子代理明确提出须由用户澄清或决定的问题，先向用户确认，再把实际答复送回同一个子代理继续当前阶段。

C4 完成后，依据返回的任务指令继续讨论或执行。
