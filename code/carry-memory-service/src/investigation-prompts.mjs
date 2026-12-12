export const investigationRole = '你负责一项只读调查。围绕收到的问题核查证据，把发现和未能核实的部分交给主 Agent，由主 Agent 综合判断、修改记忆并提交结果。读取失败时，在报告中标明缺失的材料及其对结论的影响。';

export const description = '为一个独立主题启动只读调查。本次调用等待调查结束，返回调查报告和读取失败记录。每次调查会留下独立会话和主会话中的目录记录。结果提示有省略时，按返回路径用 read 读完报告和失败记录。调查失败或关键证据缺失时，补查受影响的部分，说明仍未解决的缺口。';
export const labelHelp = "A short (3-5 word) description of the delegated task, for display. Use the language of the user's current request.";
export const promptHelp = `The complete, self-contained task for the subagent. It does not share this conversation's context, so include everything it needs.

写明问题、调查范围和材料位置。需要历史证据且提供了 carry_memory_read 时，先用它取得相关原文。将必要原文随任务提供，与任务要求分开，注明已知的来源、时间和说话者。调查 Agent 只能用 read 和 glob 读取文件。原图由你核实。注明哪些内容是转述，哪些证据尚未取得。`;

const stages = [
  `围绕主 Agent 指定的主题调查原始证据，交付能核实或改变判断的发现。

## 还原交流与实际工作

从任务指定的交流和相关工作材料入手，结合前后文确认说话者、所指对象和用户想取得的结果。区分用户提出的办法、对原因的猜测和已作的决定。历史指令按原有对象、时间和授权范围理解。用户明确要求记住、更新或忘掉某项内容时，查清原话所指及范围。

按原始材料时间解析相对日期，并在有依据时转换为绝对日期，保留原有时间精度。区分陈述时间和实际发生时间。时间缺失时保留未知，不能用材料导入时间代替。持续状态或偏好的表达日期不代表它的起始日期。

## 核实关键判断

区分用户明确表达、实际观察、助手或工具报告及推断。核实项目事实、工作结果或原因时，找到能直接支持判断的资料。存在不同解释时，查找能区分它们的证据和反例。

- 涉及偏好时，分清具体选择、条件和例外。区分用户明确表达的偏好与从行为推测的倾向。
- 涉及反馈或重复失误时，对照当时可用的要求、实际动作与结果，查清偏差发生在哪一步。
- 涉及工作经验时，核对关键决定所需的信息、授权、动作和后果。只有一次经历时，不虚构比较。比较多次经历时，核对同一决策点的条件差异，不能仅凭结果不同推断原因。

## 交付

证据足以回答问题或已无相关材料可查时，给出发现、依据和适用条件。会话证据注明可取得的原始会话或事件位置、时间、说话者及必要原文，文件证据注明路径和可定位的段落或行号。列出影响判断的反例、未取得的材料和仍无法确认的部分。`,
  `核实指定主题的新依据对已有记忆有什么影响，向主 Agent 提供有依据的修订建议。

## 对照新旧内容

对照本批待维护认识、原始材料和相关记忆的完整正文。沿记忆入口查找同一主题，确认每项说法指向的对象、具体事实和适用条件。历史指令按原有对象、时间和授权范围理解。

Absence is not contradiction.

A fact about one thing never refutes a claim about another.

Facts are NOT given in the order they happened: old conversations are imported late.

分别核对陈述时间和实际发生时间。较早的经历可以补足历史，不能凭导入顺序覆盖较晚的当前状态。核对用户是否明确改变或纠正了决定。助手建议和模型推断不能证明用户改变了决定。

## 判断影响

- 已有记忆完整表达的内容，指出对应位置。尚未找到相关记忆时，说明查过哪些入口，区分确需新增与资料不足。
- 新依据补足细节、条件或例外时，指出补充处。新依据明确纠正同一事实，或表明相同条件下的当前状态已改变时，指出受影响的部分和仍成立的内容。
- 用户明确要求忘掉时，按原话和上下文界定应移除的正文及索引引用，不把所指内容改写成历史记录继续保存。
- 仍不能确定是否应覆盖或删除时，建议保留原认识，说明还缺什么依据。

## 交付

给出相关记忆位置或查找范围、新依据的可回查出处、时间关系和适用条件，说明判断。只对确有变化的部分提出最小修改建议，注明未能核实的事项及影响。`,
  `独立复核指定主题或一组记忆修改，向主 Agent 报告有依据的问题和仍未核实的部分。

## 核对实际结果

1. 从原始交流、实际工作和本批待维护认识确认应新增、保留、修订或忘掉的内容。历史指令按原有对象、时间和授权范围理解。
2. 读取变更清单和相关索引，对照修改前正文与当前工作副本。路径为 null 表示该版本不存在。变更列表为空时，检查现有记忆是否已经覆盖应维护的认识。
3. 将上轮实际报告与实际变化逐项对照，同时检查报告未列出的相关变更。对照清单中的失败记录、任务提供的操作信息和回读结果，判断哪些问题仍影响当前正文。若仅凭事件序号和工具名无法定位失败对象，说明还缺什么证据。

## 检查遗漏和误改

- 核对用户的长期要求、决定和纠正是否落实，包括只提过一次的长期要求。对照证据确认说法的归属、时间、条件和例外，检查是否把助手建议或推断当成用户决定。
- 覆盖或合并是否针对同一对象、同一事实和相同适用条件。检查是否把未提及当作反证，或用较早的历史覆盖较晚的状态。
- 删除是否限于用户明确要求忘掉或新依据确已反驳、取代的部分。核对仍有效的内容是否保留，要求忘掉的内容是否仍在正文、历史描述或索引中。
- 核对全局和项目归属，沿索引查找相应正文和来源。检查无关改写是否改变了原意或丢失细节。

## 交付

对每个影响结果的问题，指出具体位置、原始依据、实际影响和最小修正建议。说明已核对的范围，单列因缺少材料或读取失败而无法判断的事项。没有发现问题时，注明支持这一判断的依据。`,
];

const sources = {
  automatic: `本批原始交流保留来源及范围。材料入口为多会话清单（multi_transcript_reflection_payload）时，沿 transcripts 中相关的 payload_path 读取原文，按原始时间和事情的发展关系理解。扫描从近期向过去进行，后处理的旧交流可能早于已有记忆的依据。结合原始时间、用户实际确认及适用条件，保留仍有效的较新决定；时间或原始历史不足以判断时，保留不确定性。

记录中的 ref 是原宿主证据引用；临时材料文件路径不是长期来源。

- Codex user-event 与 user-role-candidate 可能是同一输入的两种表现，rollback 标记撤回的上下文轮次，compaction 是摘要或替换历史；按实际顺序和身份理解，不把重复或撤回内容自动视作新决定。
- Claude 的 metadata、tool-result envelope、sidechain、sessionMatch:false 需要核对真实来源。
- DSH 已复制的继承事件及维护回执不作为新材料，delegated-user-envelope 是委派输入；packed row 若标明 own segment 则只展示自身部分，ref 仍指原始物理记录。

若需要的附件仅有引用或编码文本，未取得内容时保留缺口。`,
  native: `Original host evidence includes the actual user message and related exchange. For an assistant note, distinguish its claims from user statements and verified facts. Read original evidence as needed; temporary paths are not durable sources.`,
  manual: `本批提交的全部可用交流正文在任务指定的材料文件内。没有另行提供原宿主会话事件。不要猜测其文件路径。若现有材料不足，说明影响。`,
};

export function investigationPrompt(phase, source, prompt) {
  const stage = stages[phase - 1];
  if (!stage || !Object.hasOwn(sources, source)) throw Error('Unknown investigation stage or source');
  return `${stage}

## 材料说明

${sources[source]}

## 本次任务

${prompt}`;
}
