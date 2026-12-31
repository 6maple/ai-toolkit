---
name: ja
description: ban auto use.
---

# ja

先读 `~/.ja/memory/INDEX.md`，按其中索引读取适用的全局记忆、当前项目记忆与按需专题。非 grill 场景下，延续本工作区已有事项或查历史决策背景时，查看 `.ja/notes/INDEX.md`。

再按用户输入处理：

| 场景 | 动作 |
| --- | --- |
| `/ja grill ...`，或目标、范围、关键取舍未定的新需求与设计（用户未排除 `grill`） | 直接运行 `ja grill`（无参数，只读）查看索引，按返回指引推进；带 `<目录名>` 的子命令会写入 `.ja/notes/` |
| 执行记忆整理（如 `/ja 整理记忆`；不含仅查阅或讨论） | 用户发起即授权整理 `~/.ja/memory/`；直接运行 `ja memory tidy`。若提示有未消化笔记，先运行 `ja memory digest` 并以 `submit digest` 收口（失败即停并上报），再重跑 `ja memory tidy` 并以 `submit tidy` 收口。仅提炼进草稿时运行 `ja memory digest` |
| 其余请求，或用户明确不用 `grill` | 结合上述记忆直接处理，不运行 `ja` |

`ja` 不改写既有笔记或记忆正文（仅维护索引、状态与收口提交）；仅使用上述入口及返回指引中的子命令，直接运行并完整读取输出。
