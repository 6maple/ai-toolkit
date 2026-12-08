# Claude Code 宿主委派细则

1. **创建子代理并发出第 1 轮（C1）**：
   - 调用 `Agent` 工具并设置 `subagent_type: "fork"`，在本次调用中直接发出 C1，等待本轮完成（后台运行时等待完成通知），记下该子代理的 `agent_id`。
   - 若当前环境禁用了 fork（如 `CLAUDE_CODE_FORK_SUBAGENT=0` 或 `Agent(fork)` 被拒），回退创建普通代理时避开不返回可续跑 `agent_id` 的 `Explore`/`Plan`，在 C1 显式补送前文已生效的关键决定与文件出处，并告知用户当前未处于原生 fork 模式。
2. **同代理续发第 2–4 轮与用户答复**：
   - 全部通过 `SendMessage` 发往同一个 `agent_id` 并等待本轮完成，不重新调用 `Agent`。
   - 发第 3、4 轮时附注：使用普通 Subagent 做独立只读检视，不传 `subagent_type: "fork"`。
