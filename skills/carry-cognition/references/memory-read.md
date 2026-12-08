# Carry 长期记忆读取

除非能明确推断出本次不需要查记忆，否则应主动从记忆中找可能有用的内容。

## 本机记忆路径约定

Carry 长期记忆根目录优先取环境变量 `CARRY_BRAIN_ROOT`，未设置时默认 `~/.carry-brain/`（可优先运行 `carry-memory paths` 获取当前工作区精确路径）：

- **全局核心记忆**：`<记忆根目录>/global/USER.md`（专题位于 `global/topics/`）
- **项目核心记忆**：`<记忆根目录>/projects/<workspace-id>/MEMORY.md`（专题位于 `projects/<workspace-id>/topics/`），其中 `<workspace-id>` 是当前工作区规范绝对路径（`realpath`，Windows 盘符统一为大写）的 UTF-8 SHA-256 十六进制摘要。
- 若当前仓库内存在项目级工作记忆索引（如 `.brain-working/memory/MEMORY.md`），按仓库规范一并作为项目输入依据读取。

文件不存在或为空时直接记录“暂无该记忆入口”并继续工作，不报错、不编造内容。

## 时效核对与修改边界

- 要把旧记录当作当前事实使用时，先查任务所指对象的实际情况；查到的内容与记忆不一致时，核对依据是否适用于本次任务，再按核实结果答复或行动；无法确认现状时按当时的记录说明。
- 用户明确要求记住、更新或遗忘长期记忆时，立即在当前工作中按用户最新有效要求执行。
- 长期记忆的提交按 `carry-remember` Skill 处理。
