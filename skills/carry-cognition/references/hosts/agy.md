# AGY（Antigravity）宿主委派细则

1. **创建子代理并发出第 1 轮（C1）**：
   - 调用 `invoke_subagent`，设置 `TypeName: "self"`、`Role: "Carry Cognition Subagent"`、`Model: "inherit"`、`Workspace: "inherit"`。
   - 在本次 `Prompt` 中直接发出 C1，并附父会话历史补偿入口（`self` 默认不复制父对话历史）：
     - 父会话日志：`<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`（遇 `truncated_fields` 按行号查同目录 `transcript_full.jsonl`）；
     - 本轮之前已生效的关键决定与关键文件路径索引，供按需核查前文原始出处。
   - 发出后结束当前轮次，等待子代理回报并记下返回的 `conversationId`。
2. **同代理续发第 2–4 轮与用户答复**：
   - 全部通过 `send_message` 发往同一个 `conversationId`，每次发出后结束当前轮次等待回报。
   - 发第 3、4 轮时附注：`invoke_subagent` 默认非 fork，使用 `TypeName: "self"` 做独立只读检视（`research` 无网络权限）。
3. **可选清理**：
   - C4 完成后，可按需用 `manage_subagents` 清理空闲子代理。
