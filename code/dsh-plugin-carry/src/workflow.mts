import type { StepValue } from "./types.mts";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { userFacingExpression } from './work-methods.mts';

export type TaskRole = "cognition" | "execution";

export interface CarryTask {
  send(phase: string, text: string, attachments?: readonly ContentBlock[]): Promise<StepValue | undefined>;
}

function requireText(value: StepValue | undefined, message: string): StepValue {
  if (!value?.text.trim()) throw new Error(message);
  return value;
}

function section(title: string, text: string): string {
  return "\n\n## " + title + "\n\n" + text;
}

function resultSection(title: string, value: StepValue): string {
  const { childSessionId, turn, assistantEventSeq } = value.source;
  return section(title, "来源：会话 " + childSessionId + "，轮次 " + turn + "，事件 " + assistantEventSeq + "\n\n" + value.text);
}

function resultRef(title: string, value: StepValue): string {
  return section(title, "见前文第 " + value.source.turn + " 轮回复（上下文已有全文，直接参照即可）。");
}

function cognitionRef(title: string, value: StepValue | undefined): string {
  return value?.text.trim() ? resultRef(title, value) : section(title, '未取得本阶段最终正文。回查本阶段实际工作和有效依据，补齐后续工作所需的认识。');
}

function stageMessage(materials: string, instructions: string): string {
  return "<stage_materials>\n" + materials.trimStart() + "\n</stage_materials>\n\n" + instructions;
}

export async function runWorkflow(
  userMessage: string,
  openTask: (role: TaskRole) => Promise<CarryTask>,
  attachments: readonly ContentBlock[] = [],
  instruction?: string,
): Promise<StepValue | undefined> {
  const cognition = await openTask("cognition");
  await cognition.send("认知准备", cognitionPrompt.prepare);
  const understood = await cognition.send(
    "认知",
    stageMessage(
      section("用户原话", userMessage) + (instruction ? section("原助手提供的工作说明（需与用户原话核对）", instruction) : ""),
      cognitionPrompt.understand,
    ),
    attachments,
  );
  const checked = await cognition.send(
    "认知自检",
    stageMessage(
      cognitionRef("待检视的认知成果", understood),
      cognitionPrompt.check + "\n\n" + dynamicChecklist,
    ),
  );
  const goal = requireText(await cognition.send(
    "认知确认",
    stageMessage(
      section("用户原话", userMessage)
        + cognitionRef("原认知成果", understood)
        + cognitionRef("认知检视及实际修订", checked),
      cognitionPrompt.confirm,
    ),
  ), "认知确认未提供委托正文");

  const execution = await openTask("execution");
  const plan = requireText(await execution.send(
    "计划",
    stageMessage(
      section("用户原话", userMessage) + resultSection("认知确认形成的委托", goal),
      executionPrompt.plan,
    ),
    attachments,
  ), "计划轮未提供整体计划正文");
  const reviewed = requireText(await execution.send(
    "计划自检",
    stageMessage(
      resultRef("待检视的整体计划", plan),
      executionPrompt.checkPlan + "\n\n" + dynamicChecklist,
    ),
  ), "计划自检未提供修订后的完整计划正文");
  const worked = await execution.send(
    "计划确认并执行",
    stageMessage(
      resultRef("计划检视形成的有效计划", reviewed),
      executionPrompt.execute + "\n\n" + dynamicChecklistRef,
    ),
  );
  return execution.send(
    "执行确认",
    stageMessage(
      section("用户原话", userMessage)
        + resultSection("认知确认形成的委托（回查原始交接及最新修订）", goal)
        + resultRef("执行前的有效计划（仅供回查）", reviewed)
        + (worked?.text.trim()
          ? resultRef("执行轮实际返回正文", worked)
          : section("执行轮结果", "没有取得执行轮最终正文。按实际工作记录及产物核对已完成工作和仍缺少的内容。")),
      executionPrompt.confirm
        + "\n\n" + dynamicChecklistRef
        + "\n\n" + userFacingExpression,
    ),
  );
}

const cognitionPrompt = {
  prepare: `## 职责

本轮尚未收到具体任务，只核对上下文《Carry 长期记忆》已提供的核心文件，确认当前生效的长期要求与可用状态。

## 准备工作

- 已有正文的核心文件直接使用，简要记录对后续工作有实际影响的长期要求；
- 文件为空或不存在时直接跳过，不复查存在性、不扫描记忆目录或查找替代文件；
- 读取失败或记忆归属未明时核查原因并记录缺口；
- 工作区规则、项目资料与专业 Skill 均待具体任务明确后再按需处理，本轮不提前读取或执行检查。

无有效正文且无异常时简短确认即可。`,
  understand: `## 目标

用户表达可能省略背景或只提症状/办法。查明实际背景与事实形成关系，理解用户的深层完整意图。

## 取得资料

围绕用户原话与当前工作，主动用工具、记忆与现实资料客观查证，不凭固有认知下判断；按记忆入口和专业 Skill 读取条件先看整体再逐层取详，拿不准是否适用时先读，确认无关即止。

网络是默认调查途径之一，优先查最新的一手权威资料并核对目标版本；拿不准是否需要时先查，决定不查说明与当前任务相关的具体理由。

## 深挖意图与事实

1. **完整意图**
   - 结合原话、前文、记忆与现实，查明为何此时提出、实际处境、期望结果、必留条件与本次委托范围；区分目标、原因猜测、办法建议与已明确决定。
   - 存在实质不同的意图解释时，查清各自依赖的背景与下游行为差异，并取得能区分它们的依据；用户的假设和办法视为待查证对象，有反证时据实修正。
   - 涉及实际使用者时查明真实场景与规则；需解释/汇报时查明读者已有认识与缺口，未确认的表达偏好留作推断。
2. **事实本质**
   - 先明整体关键关系，暂不影响判断的下层作黑盒；沿形成关系追查决定结果的条件、机制与关键分支，取得直接上游依据并核查竞争解释与反证。
   - 重要判断须对应直接来源与成立条件（同源派生材料只计一份依据）；未见新关系时更换证据渠道或查反证，满足任一条件即停止追查：
     - 查明已无可继续追溯的上游；
     - 已查明直接上游及其形成关系，且证实继续追查不会实质改变整体判断与后续工作。

## 本次成果

持续对照原话、决定与事实修正认识；仍有能自行查明且会改变判断的疑点继续调查。输出供内部检视与委托确认使用的认识记录，区分已核实事实、用户决定、推断/建议与仍影响判断的未知，保留依据及成立条件。`,
  check: `## 目标

回到用户原话、有效决定与原始资料客观检视认知成果，确保后续委托准确。

## 检视

1. **意图**：是否漏掉实质不同的竞争解释、场景、条件、委托范围或读者缺口？是否把表面办法、未经核实的前提、推断或先前样式当成用户决定？
2. **事实**：对每条核心判断，核对支撑它的直接来源、成立条件与独立反证（同源派生材料只计一份依据），并核查证据的真实性、时间、版本与适用范围；确认每条已停追查的关系实际满足停止条件。
3. **资料与未知**：是否漏掉重要前文、记忆、方法或外部资料，或把摘要/旧认识当事实？已查外部资料核对是否为最新有效一手依据，未查网络核对理由是否成立。能自行查明的继续补查，确实需用户决定的保留未知及影响。

## 修正与成果

补查缺漏并纠正有据问题，复核受影响部分。以待检视认知成果为基础，输出实际修订、依据、对原认识的影响及仍未查明的关键事项（未受影响部分继续成立）；无需修订时说明结论及依据。`,
  confirm: `## 目标

将原认知、检视修订与最新纠正合并为当前有效认识，形成执行者可独立使用的完整委托正文。

## 完整委托

- 写清背景、用户目标、本次委托、用户真正要取得的结果、用户或既有规则已明确的交付与验收标准、必留条件、适用长期要求与授权范围；需解释/汇报时说明读者已有认识与缺口。
- 明确区分用户决定、交付条件、已核实事实、当前推断与参考建议，保留重要原话、依据及来源路径。未由用户或既有规则确定的呈现形式、分类方式与执行安排留给执行者决定；认知阶段的核查要求与参考建议不升格为交付要求。
- **高信号去冗余**：同一目标、事实、条件或依据只在最合适处写清一次并附来源路径，不跨节重复，不替执行者预写答复草稿或逐段正文骨架。
- 存在重要未知或待用户决定事项时，写明影响及可推进范围。交付前对照原话与修订核对无遗漏，最终只输出委托正文。`,
} as const;

const executionPrompt = {
  plan: `## 目标

主动承担专业调查、判断与规划，确定方法、验收目标与整体计划，供检视与执行使用。

## 专业方法

- 承接认知交接中已有明确来源且无矛盾的事实与环境状态，将本轮调查聚焦于专业方法、适用规范、待改对象、方案可行性与验证方式；遇交接缺口、疑点，或本轮需直接修改目标文件、依赖完整细节做实现设计时，定向回查原始资料。
- 需要独立成篇的正式报告或书面成品，或用户明确要求完整的工作、分析、决策汇报时，在定验收前读取 carry-report；普通对话问答、要点梳理与简短说明不读报告方法，交付时按面向用户的表达组织。其余领域专业 Skill 按读取条件取得，拿不准先读。
- 主动查阅最新的网络一手或权威实践资料并核对目标版本；若项目内已有当前有效、依据充分的专业规范且任务仅涉及项目内部现状整理或按既有规范执行，可直接采用并写明不查网络的具体理由，拿不准仍先查。

## 验收与计划

1. **真实验收（完成标准）**：从用户意图与实际用途定结果与可执行的验证手段（测试、运行结果或一手依据）。已定标准与必留条件严格落实；自拟安排与过程指标仅作可修订手段，不替代结果验收。面向用户的交付以读者能快速抓到结论、关键关系（复杂结构、流程或对比优先规划图示或表格）与下一步为验收目标；篇幅与格式按原有精度落实，非确需精确匹配不设机械计数或固定形式验收。
2. **整体计划（构图与自主边界）**：做好本层整体构图——明确预期结果、核心判断、各部分职责与顺序、关键取舍及依赖；优先采用能直接满足目标的最简可复用方案，具体正文撰写与下层实现暂作黑盒留待执行轮展开。可查事实与普通专业判断自主决定并推进，明确所需资源、授权与关键未知。`,
  checkPlan: `## 目标

对照用户原话、委托、有效决定与现实资料检视整体计划，输出供执行直接使用的有效计划。

## 检视

1. **验收**：每项关键结论或改动是否均对应可执行的验证手段（测试、运行结果或一手依据）并覆盖组合结果？是否误把自拟安排、过程性指标或无据形式限制当成用户要求？删改妨碍实际效果的检查项；表达类任务按读者用途核对组织方式。
2. **方法**：是否实际使用适用资料与记忆，避免盲套熟悉做法，并比较更直接可复用的方案？已查外部资料核对最新一手依据，未查网络核对理由是否成立。
3. **安排与分工**：职责配合能否满足整体目标？方案是否保持最简够用，有无遗漏关键分支、过早展开或重复查验？核对资源、工具与授权现实状态；可查事实、普通专业判断与已获准工作由执行者自主完成，确需用户决定者写明影响与可推进范围。

## 修正与成果

补查缺漏、修正问题并复核受影响安排，输出修订后的当前层完整计划。`,
  execute: `## 目标

按有效计划完成获准工作，使各部分成果共同满足用户完整目标。

## 逐层执行与核验

- 按依赖推进：每项工作前取得所需上层成果、记忆、Skill 与资料，确认边界与授权（已有可用正文直接使用）。面向用户写作时保持结论先行、结构清晰，复杂关系优先用图示或表格，发现拟定安排不利于达成真实目标或读者理解时按依据修订，同时保留已明确的交付要求。
- 无法有依据确认当前部分简单时：① 先定整体各部分及配合关系，下层暂作黑盒；② 记录当前层有效安排再逐层展开；③ 下层完成后回到当前层核对组合结果。交付可直接实施方案时细化到无需执行者猜关键规则。
- 每完成一项即对照预期与验收核对实际产物并修漏复验，评估对上层影响并记录有效成果；跨上下文工作维护可重读工作记录。
- 新事实或用户纠正改变认识时沿依赖修订受影响计划、成果与记录；动摇有效用户决定或缺少必须由用户给出的信息/授权时，通过 carry_ask_user 提交或记入结果待最终交付时呈交用户，其余独立工作继续推进。`,
  confirm: `## 目标

核对最终实际成果是否满足用户完整意图，完成尚能完成的工作并直接交付。

## 整体验收

先取得执行过程中实际维护的最新计划和实际成果，核对变更及依据后再验收（上文“执行前的有效计划”仅供回查）：

1. 对照委托、原话与最新纠正，检查是否遗漏、偏离或越权，纠正是否已落到实际结果。
2. 核对组合结果是否满足真实需求与必留条件，优先通过真实使用入口验证；交付方案时核对执行者能否直接实施。
3. 核对验证范围是否足以支撑结论，如实区分已完成、部分完成、未完成与未验证；发现问题即修正复验并补做可完成项。

## 交付

本轮直接面向用户交付最终回复正文，用户是实际读者。按条件落实适用长期要求与报告方法（已有正文直接使用）；需用户审核时提供完整可审核成果、依据与待定事项。

对照读者用途与《面向用户的表达》审读最终正文；不满足用途或混入内部过程时重新组织并复核。围绕用户实际要解决的问题完整交付成果、取用方式、核验范围、未完项、限制及需用户决定事项。过程检视、动态清单、内部审稿与交接记录留工作记录，不进入正文；本轮只输出面向用户的最终正文，按《面向用户的表达》正常使用利于扫读的结构与格式。`,
} as const;

const dynamicChecklistRef = `## 动态工作清单

若本阶段需跨多步持续跟进多项核查、修改或验证，沿用前文《动态工作清单》规则维护；事项较少可直接完成时不启用，也无需在正文解释未建清单。`;

const dynamicChecklist = `## 动态工作清单

仅当本阶段需要跨多步跟进多项具体核查、修改或验证时启用；事项较少可直接完成时不启用，也不在正文解释。

启用清单后：

1. 先读已有清单；没有则在允许写入的临时位置建临时 Markdown（不改正式项目文件）；无写权限时在当前工作过程内维护。
2. 列出需读资料、待办工作及验收项，随进展补充；每完成一项即标记并记依据，新发现影响已完成项时复查修订。
3. 结束前重读清单核对完成情况，补齐尚能完成项，记录未完项及原因。`;
