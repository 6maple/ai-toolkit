export function isFinalSuccessfulToolCall(
  toolCalls: readonly {name: string}[],
  toolResults: readonly {toolName: string; isError: boolean}[],
  toolName: string,
) {
  const matches = toolCalls.filter(call => call.name === toolName);
  const lastCall = toolCalls.at(-1);
  const lastResult = toolResults.at(-1);
  return matches.length === 1 &&
    toolCalls.length === toolResults.length &&
    lastCall?.name === toolName &&
    lastResult?.toolName === toolName &&
    !lastResult.isError;
}
