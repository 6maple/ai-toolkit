# Codex 宿主委派细则

1. **创建子代理并发出第 1 轮（C1）**：
   - 调用 `spawn_agent` 创建 1 个继承父会话完整上下文的子代理，并在本次调用中直接发出 C1：
     - 参数含 `fork_turns`（Multi-Agent V2）：传 `fork_turns: "all"`，不传 `agent_type`、`model`、`reasoning_effort` 等覆写项。
     - 参数含 `fork_context`（Multi-Agent V1）：传 `fork_context: true`，不指定会裁剪工具或阻断继承的角色。
   - 等待本轮完成（工具列表含 `wait_agent` 时调用 `wait_agent`，否则等待完成通知），记下返回的子代理标识。
2. **同代理续发第 2–4 轮与用户答复**：
   - 全部发往同一个子代理并等待本轮完成：
     - Multi-Agent V2：调用 `followup_task`（触发新一轮执行，不用仅入队不触发轮次的 `send_message`）。
     - Multi-Agent V1：调用 `send_input`。
   - 发第 3、4 轮时附注：创建独立非 fork 检视子代理，Multi-Agent V2 显式传 `fork_turns: "none"`，Multi-Agent V1 传 `fork_context: false`。若嵌套深度受限或没有 `spawn_agent`，则自行核查。
3. **可选清理**：
   - C4 完成后，若当前工具包含 `close_agent`，可调用其释放并发线程槽位。
