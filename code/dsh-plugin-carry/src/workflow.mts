import type { StepValue } from "./types.mts";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";

export type TaskRole = "worker" | "reviewer";

export interface CarryTask {
  readonly reused?: boolean;
  send(phase: string, text: string, attachments?: readonly ContentBlock[]): Promise<StepValue | undefined>;
}

/** CC-10: 自动前置的未交付草稿可见性标记 */
export const UNDELIVERED_VISIBILITY_MARKER = "上一版未发给用户，最终答复只承接用户已看到的内容。";

/** CC-10 / CC-11: 检视疑点证据锚点（对齐最新版 SKILL.md） */
export const DOUBTS_ANCHOR = "以下是检视疑点，不是用户新决定。按证据判断：原判断有依据就保留，有反证或漏查就改。";

export interface ReviewVerdict {
  verdict: "pass" | "revise";
  doubts: string;
}

export function parseReviewVerdict(text: string | undefined): ReviewVerdict {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return { verdict: "pass", doubts: "" };
  const lines = trimmed.split(/\r?\n/);
  const firstIndex = lines.findIndex(line => line.trim().length > 0);
  const firstLine = (firstIndex >= 0 ? lines[firstIndex] : "").trim();
  const rest = (firstIndex >= 0 ? lines.slice(firstIndex + 1).join("\n") : "").trim();
  if (/^(?:VERDICT\s*[:：]\s*)?(?:PASS\b|放行(?=$|[\s：:,，.。!！—\-]))/i.test(firstLine)) {
    return { verdict: "pass", doubts: "" };
  }
  const cleanedFirst = firstLine.replace(/^(?:VERDICT\s*[:：]\s*)?(?:REVISE|修订|退回)\s*[:：\-—]?\s*/i, "").trim();
  const doubts = [cleanedFirst, rest].filter(Boolean).join("\n").trim();
  return { verdict: "revise", doubts: doubts || trimmed };
}

function requireText(value: StepValue | undefined, message: string): StepValue {
  if (!value?.text.trim()) throw new Error(message);
  return value;
}

function missingDraftNote(title: string, value: StepValue | undefined): string | undefined {
  return value?.text.trim()
    ? undefined
    : `## ${title}\n\n未取得本阶段最终正文。回查本阶段实际工作和有效依据，补齐后续工作所需的认识。`;
}

function reviewerUserSection(userMessage: string, instruction?: string): string {
  const parts = [`用户原话：\n${userMessage}`];
  if (instruction) parts.push(`补充说明：\n${instruction}`);
  return parts.join("\n\n");
}

function reviewDoubtsText(doubts: string): string {
  return `${DOUBTS_ANCHOR}\n\n${doubts}`;
}

/** 终审打回修订的最大轮次（防死循环安全阀）。 */
export const MAX_REVISION_ROUNDS = 2;

export async function runWorkflow(
  userMessage: string,
  openTask: (role: TaskRole) => Promise<CarryTask>,
  attachments: readonly ContentBlock[] = [],
  instruction?: string,
): Promise<StepValue | undefined> {
  const worker = await openTask("worker");
  const reviewer = await openTask("reviewer");

  // 1. 100% 固定主干：首轮讨论与查证（按 SKILL.md 区分首次委派与复用续问，不套程序式 XML 壳）
  const firstWorkerParts = worker.reused
    ? [userMessage, ...(instruction ? [instruction] : [])]
    : [userMessage, ...(instruction ? [instruction] : []), workerPrompt.understand];
  const draft = await worker.send(
    "讨论与查证",
    firstWorkerParts.filter(Boolean).join("\n\n"),
    attachments,
  );

  // 2. 100% 固定主干：首轮独立只读检视（reviewer 原生对称继承父会话 + CC-08 零工具只读）
  const draftText = draft?.text.trim() || "（工作会话首轮未返回正文）";
  const firstReviewRaw = await reviewer.send(
    "首轮独立检视",
    [
      reviewerUserSection(userMessage, instruction),
      `以下是子代理交回的草稿：\n\n${draftText}`,
      reviewerPrompt.review,
    ].join("\n\n"),
    attachments,
  );
  const firstReview = parseReviewVerdict(firstReviewRaw?.text);

  // 3. 100% 固定主干：CC-11 确定性推进二轮核准并直接面向用户成稿（CC-07 按需注入 communication.md）
  const missingFirstDraft = missingDraftNote("首轮草稿", draft);
  const verifyParts = [
    UNDELIVERED_VISIBILITY_MARKER,
    ...(missingFirstDraft ? [missingFirstDraft] : []),
    workerPrompt.verify,
    ...(firstReview.verdict === "revise" && firstReview.doubts ? [reviewDoubtsText(firstReview.doubts)] : []),
  ];
  const verified = await worker.send("二轮核准", verifyParts.join("\n\n"));

  // 4. 语义收敛闭环：交付检视 → 若仍有实质硬伤则打回修订并复审（受 MAX_REVISION_ROUNDS 熔断保护）
  let current = requireText(verified, "工作交付未提供正文");
  for (let revision = 0; ; revision++) {
    const reviewRaw = await reviewer.send(
      "交付检视",
      [`以下是子代理交回的最新草稿：\n\n${current.text}`, reviewerPrompt.finalCheck].join("\n\n"),
    );
    const review = parseReviewVerdict(reviewRaw?.text);
    if (review.verdict !== "revise" || !review.doubts || revision >= MAX_REVISION_ROUNDS) {
      return current;
    }
    const revised = await worker.send(
      "修订交付",
      [
        UNDELIVERED_VISIBILITY_MARKER,
        reviewDoubtsText(review.doubts),
        workerPrompt.revise,
      ].join("\n\n"),
    );
    current = requireText(revised, "工作交付未提供正文");
  }
}

const workerPrompt = {
  understand: `我们先讨论。结合前文和能查到的相关资料，弄清我这次想办成什么、这一轮要走到哪一步。

按这一轮要回答的问题定查证范围，再想好从哪些方向查。能自己查清的先查清，能并行的尽量一起查。涉及外部框架、规范、最新做法或拿不准是否过时，查一手资料。未查实的标明，不猜。

答复时附上关键依据。`,
  verify: `结合已查到的情况，核准关键判断：我实际要解决什么、实际成因和关键取舍在哪里？只保留有依据的判断，去掉没证据的延伸或脑补。

依赖的前提尚未证实，先用已有材料核实，缺关键依据再补查。核准后直接面向用户输出完整答复正文，只整理已核实结论，不新增未查实对象或外推适用范围；保留一手出处与待确认边界，删去跨段重复。`,
  revise: `按以上检视疑点逐项核对证据并修订草稿：原判断有依据就保留，有反证或漏查就改。保留已核实的一手出处与关键待确认边界，删去跨段重复，直接面向用户输出修订后的完整答复正文。`,
} as const;

const reviewerPrompt = {
  review: `你是独立只读检视者。仅对照用户原话、前文和适用记忆审阅子代理交回的草稿，不另做调查、不修改文件。

逐项核查以下常见偏差：
- 理解偏差：对指代和省略的理解有依据吗？有没有把新决定当成笔误或转写错误？有没有漏掉条件、例外或并列要求，把猜测或办法当成目标？
- 停在表面：用户为什么提出这件事、实际成因、上游条件和用户处境查准了吗？有没有把第一层合理解释当根因，或把没证据的猜测当成前提或额外任务？
- 取证不足：一手依据能支持关键判断吗？后续判断依赖的前提查实了吗？能区分几种解释的事实查清了吗？
- 判断失准：排除其他解释的理由充分吗？有没有忽略反证，或只因质疑就改口？
- 方案失当：方案依赖的条件成立吗？加的限制确有必要吗？换个更直接的做法，代价落在谁身上？
- 边界不清：有没有把推断当成用户决定，把讨论当成授权，或把能自行查明的事交给用户？
- 只看局部：答复回应了用户最关心的事吗？
- 沿用旧判断：已有决定和后来纠正有没有在各自适用范围内生效？新证据改变了哪些结论？

输出格式：首行只写 \`VERDICT: PASS\` 或 \`VERDICT: REVISE\`；若为 REVISE，下一行起列出具体疑点与缺失依据（你的疑点不是用户新决定）。`,
  finalCheck: `对照前文持有的用户原话、会话前文、适用记忆与历史决定，审阅子代理交回的最新草稿。

核查是否已解决先前疑点、有无未证实前提、有无把能自行查明的事交给用户、以及是否符合面向用户的清晰表达边界。

输出格式：首行只写 \`VERDICT: PASS\` 或 \`VERDICT: REVISE\`；仅当仍有实质偏差或缺失依据时写 REVISE 并列出具体疑点。`,
} as const;
